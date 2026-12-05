// Fixed-seed mixed ledger sequence; 50 business operations, one fictional family, two currencies.
// Money logic reviewed by ChatGPT only, not an independent human review.
// Invariant references at 690c763:
// I1 payment/allocation: 0022_billing_slice1.sql:28-52; 0037_credit_notes.sql:124-129;
//    validation.ts:37-45; 0038_credit_settlement.sql:340-355 (original allocations retained after reversal).
// I2 invoice effective debt/status: 0038_credit_settlement.sql:188-190,274-281,333-339;
//    sealed reversals excluded, confirmed debt reductions and credit applications included.
//    Linked credit refunds consume family credit, NOT invoice settlement (refunds.ts:122-125).
// I3 journal: 0030_ledger_core.sql:28-46,127-133; current replacement 0033_ledger_period_actions.sql:55-62.
// I4 minor units: CLAUDE.md:172; 0022_billing_slice1.sql:8-12,31-32,45-48;
//    0037_credit_notes.sql:3-25; validation.ts:22,37-45; no negative zero at JS boundary.
// I5 family credit: 0038_credit_settlement.sql:169-181,191-198,235-260,306-313;
//    credit-notes.ts:83-89. Origins are confirmed notes or sealed to_credit reversals;
//    each consumption links a real application/refund, no cross-currency netting.
// I6 reconciliation: ledger-reconciliation.ts RECONCILIATION_VIEWS, 0060_payment_allocation_audit_reconciliation.sql:5-17.
// Rejected operations must have the intended ApiError code/message and leave all
// observed financial, audit, event, task and job rows unchanged. Unexpected errors
// fail; a guard rejection is not a blanket excuse for a missing positive control.
import { beforeAll,it } from 'vitest';
import { env,expect,resetFamilies,stmt,rows,snapshot,jan,active,invoice,ctx,admin,owner,issues,refundGate } from './support/accounting-review-2';
import { createCard } from './support/families-harness';
import { record } from '../src/modules/billing/service';
import { reversePayment } from '../src/modules/billing/payment-reversals';
import { createCreditNote,confirmCreditNote,readFamilyCredit } from '../src/modules/billing/credit-notes';
import { applyCredit,readInvoiceCredit } from '../src/modules/billing/credit-applications';
import { createRefundApproval,recordRefund } from '../src/modules/billing/refunds';
type Currency='USD'|'EGP';
type Row=Record<string,unknown>;
const seed=0x6d2b79f5,at=jan.toISOString(),timeout=300000;
const currencies=['USD','EGP'] as const;
const clock=()=>ctx(admin,env.DB,jan),approveClock=()=>ctx(owner,env.DB,jan);
const table=async<T>(name:string)=>(await stmt('SELECT * FROM '+name+' ORDER BY id').all<T>()).results;
const sum=(values:number[])=>values.reduce((s,n)=>s+n,0);
const opposite=(cur:Currency):Currency=>cur==='USD'?'EGP':'USD';
const stable=()=>Promise.all([snapshot(),...['invoice_draft_lines','payment_reversals','payment_allocation_reversals','payment_reversal_receipts','credit_applications','families','children','subscriptions','teachers','jobs','tasks'].map(rows)]);
const validCurrency=(v:unknown,where:string)=>expect(currencies,where).toContain(v);
function money(v:unknown,where:string,allowNegative=false,allowZero=true):asserts v is number{
  expect(typeof v,where).toBe('number');expect(Number.isSafeInteger(v),where).toBe(true);
  expect(Object.is(v,-0),where+' negative zero').toBe(false);
  if(!allowNegative)expect(v as number,where).toBeGreaterThanOrEqual(0);
  if(!allowZero)expect(v,where).not.toBe(0);
}
type Invoice={id:string;family_id:string;currency:Currency;total:number;subtotal:number;discount_total:number;status:string;deleted_at:string|null};
type Payment={id:string;family_id:string;currency:Currency;amount:number;kind:string;deleted_at:string|null};
type Allocation={id:string;payment_id:string;invoice_id:string;currency:Currency;amount:number;deleted_at:string|null};
type Reversal={id:string;payment_id:string;currency:Currency;amount:number;mode:string};
type Note={id:string;invoice_id:string;currency:Currency;amount:number};
type NoteHistory={id:string;note_id:string;status:string;debt_reduction:number;credit_amount:number};
type Application={id:string;invoice_id:string;origin_id:string;currency:Currency;amount:number};
type Refund={id:string;payment_id:string;currency:Currency;amount:number;credit_lot_id:string|null;allocations_json:string};
type Credit={id:string;source_type:string;source_id:string;origin_id:string|null;currency:Currency;amount:number};
type Journal={id:string;source_type:string;source_id:string;currency:Currency;status:string};
type Line={id:string;entry_id:string;currency:Currency;account_id:string;debit:number;credit:number};
type Lane={cur:Currency;ids:string[];outstanding:number[];credit:number;steps:Step[]};
type Step={name:string;run:()=>Promise<unknown>;reject?:{code:string;message?:string;reasonCode?:string};replay?:boolean};
const find=<T extends {id:string}>(items:T[],id:string,label:string):T=>{const x=items.find(x=>x.id===id);if(!x)throw Error(label+' missing '+id);return x;};
let family:string;
beforeAll(async()=>{await resetFamilies();await active('invoice','payment','credit_note','payment_reversal','credit_application','refund');await refundGate();family=(await createCard('+12025550197')).family.id;},timeout);

async function invariants(lanes:Lane[],label:string){
  const [invoices,payments,allocations,reversals,seals,inverses,notes,history,apps,refunds,credits,journals,lines]=await Promise.all([
    table<Invoice>('invoices'),table<Payment>('payments'),table<Allocation>('payment_allocations'),table<Reversal>('payment_reversals'),table<{id:string}>('payment_reversal_receipts'),
    table<{id:string;reversal_id:string;allocation_id:string;currency:Currency;amount:number}>('payment_allocation_reversals'),
    table<Note>('credit_notes'),table<NoteHistory>('credit_note_history'),table<Application>('credit_applications'),table<Refund>('refunds'),table<Credit>('credit_ledger'),table<Journal>('journal_entries'),table<Line>('journal_lines')
  ]);
  const where=(id:string)=>label+' '+id;
  const sealed=new Set(seals.map(s=>s.id)),reversed=new Set(reversals.filter(r=>sealed.has(r.id)).map(r=>r.payment_id));
  expect(seals.length,label+' all reversals sealed').toBe(reversals.length);
  for(const p of payments){
    validCurrency(p.currency,where(p.id));money(p.amount,where(p.id),false,false);expect(p.kind).toBe('payment');expect(p.family_id).toBe(family);expect(p.deleted_at).toBeNull();
    const allocated=sum(allocations.filter(a=>a.payment_id===p.id&&a.deleted_at===null).map(a=>a.amount));
    money(allocated,where(p.id));expect(allocated,where(p.id)+' payment cap').toBeLessThanOrEqual(p.amount);expect(allocated,where(p.id)+' accepted receipt exact sum').toBe(p.amount);
    expect(sum(refunds.filter(r=>r.payment_id===p.id).map(r=>r.amount)),where(p.id)+' refund cap').toBeLessThanOrEqual(p.amount);
  }
  for(const a of allocations){
    const p=find(payments,a.payment_id,'payment'),i=find(invoices,a.invoice_id,'invoice');
    money(a.amount,where(a.id),false,false);expect(a.currency,where(a.id)).toBe(p.currency);expect(a.currency).toBe(i.currency);expect(p.family_id).toBe(i.family_id);expect(a.deleted_at).toBeNull();
  }
  for(const r of reversals){
    const p=find(payments,r.payment_id,'reversal payment'),a=allocations.filter(a=>a.payment_id===p.id),x=inverses.filter(x=>x.reversal_id===r.id);
    money(r.amount,where(r.id),false,false);expect(r.currency).toBe(p.currency);expect(r.amount).toBe(p.amount);expect(x.length).toBe(a.length);expect(sum(x.map(x=>x.amount))).toBe(r.amount);
    for(const y of x){const original=find(a,y.allocation_id,'reversal allocation');money(y.amount,where(y.id),false,false);expect(y.amount).toBe(original.amount);expect(y.currency).toBe(original.currency);}
  }
  for(const n of notes){const i=find(invoices,n.invoice_id,'credit note invoice');money(n.amount,where(n.id),false,false);expect(n.currency).toBe(i.currency);}
  for(const h of history){const n=find(notes,h.note_id,'note history');money(h.debt_reduction,where(h.id));money(h.credit_amount,where(h.id));expect(h.debt_reduction+h.credit_amount).toBe(h.status==='confirmed'?n.amount:0);}
  for(const a of apps){const i=find(invoices,a.invoice_id,'credit application invoice');money(a.amount,where(a.id),false,false);expect(a.currency).toBe(i.currency);}
  for(const i of invoices){
    validCurrency(i.currency,where(i.id));money(i.total,where(i.id),false,false);money(i.subtotal,where(i.id),false,false);money(i.discount_total,where(i.id));expect(i.total).toBe(i.subtotal-i.discount_total);expect(i.deleted_at).toBeNull();
    const cash=sum(allocations.filter(a=>a.invoice_id===i.id&&a.deleted_at===null&&!reversed.has(a.payment_id)).map(a=>a.amount));
    const debt=sum(history.filter(h=>h.status==='confirmed'&&notes.some(n=>n.id===h.note_id&&n.invoice_id===i.id)).map(h=>h.debt_reduction));
    const applied=sum(apps.filter(a=>a.invoice_id===i.id).map(a=>a.amount)),remaining=i.total-cash-debt-applied;
    money(remaining,where(i.id)+' remaining');expect(i.status,where(i.id)+' derived status').toBe(remaining===0?'paid':remaining===i.total?'open':'partial');
    const lane=lanes.find(l=>l.cur===i.currency);if(!lane)throw Error('unknown invoice currency');
    const index=lane.ids.indexOf(i.id);expect(index,where(i.id)+' known invoice').toBeGreaterThanOrEqual(0);
    expect(remaining,where(i.id)+' scenario oracle').toBe(lane.outstanding[index]);
    expect(await readInvoiceCredit(clock(),i.id),where(i.id)+' public balance').toMatchObject({invoice_id:i.id,currency:i.currency,settled:i.total-remaining,outstanding:remaining});
  }
  expect(invoices.length,label+' all invoices tracked').toBe(sum(lanes.map(l=>l.ids.length)));
  for(const r of refunds){
    money(r.amount,where(r.id),false,false);const p=find(payments,r.payment_id,'refund payment');expect(r.currency).toBe(p.currency);expect(r.credit_lot_id).not.toBeNull();
    const xs=JSON.parse(r.allocations_json) as {allocation_id:string;amount:number}[];
    expect(sum(xs.map(x=>x.amount))).toBe(r.amount);
    for(const x of xs){money(x.amount,where(r.id),false,false);const a=find(allocations,x.allocation_id,'refund allocation');expect(a.payment_id).toBe(p.id);expect(a.currency).toBe(r.currency);expect(x.amount).toBeLessThanOrEqual(a.amount);}
  }
  // Independently match every credit source and consumption to its business fact.
  for(const c of credits){
    validCurrency(c.currency,where(c.id));money(c.amount,where(c.id),true,false);
    if(c.origin_id===null){
      expect(c.amount).toBeGreaterThan(0);
      if(c.source_type==='credit_note'){
        const n=find(notes,c.source_id,'credit source note'),h=history.find(h=>h.note_id===n.id&&h.status==='confirmed');
        expect(h,where(c.id)+' confirmed note').toBeDefined();expect(c.amount).toBe(h!.credit_amount);expect(c.currency).toBe(n.currency);
      }else{
        expect(c.source_type).toBe('payment_reversal');const r=find(reversals,c.source_id,'credit source reversal');
        expect(sealed.has(r.id)).toBe(true);expect(r.mode).toBe('to_credit');expect(c.amount).toBe(r.amount);expect(c.currency).toBe(r.currency);
      }
    }else{
      const origin=find(credits,c.origin_id,'credit origin');expect(origin.origin_id).toBeNull();expect(origin.currency).toBe(c.currency);expect(c.amount).toBeLessThan(0);
      if(c.source_type==='credit_application'){const a=find(apps,c.source_id,'consumption application');expect(a.origin_id).toBe(origin.id);expect(a.currency).toBe(c.currency);expect(c.amount).toBe(-a.amount);}
      else{expect(c.source_type).toBe('refund');const r=find(refunds,c.source_id,'consumption refund');expect(r.credit_lot_id).toBe(origin.id);expect(r.currency).toBe(c.currency);expect(c.amount).toBe(-r.amount);}
    }
  }
  for(const a of apps)expect(credits.filter(c=>c.source_type==='credit_application'&&c.source_id===a.id)).toHaveLength(1);
  for(const r of refunds)expect(credits.filter(c=>c.source_type==='refund'&&c.source_id===r.id)).toHaveLength(1);
  for(const r of reversals)expect(credits.filter(c=>c.source_type==='payment_reversal'&&c.source_id===r.id)).toHaveLength(r.mode==='to_credit'?1:0);
  for(const h of history.filter(h=>h.status==='confirmed'))expect(credits.filter(c=>c.source_type==='credit_note'&&c.source_id===h.note_id)).toHaveLength(h.credit_amount>0?1:0);
  for(const j of journals){
    validCurrency(j.currency,where(j.id));expect(j.status,where(j.id)+' no orphan draft').toBe('posted');
    const js=lines.filter(l=>l.entry_id===j.id);expect(js.length).toBeGreaterThanOrEqual(2);expect(js.length).toBeLessThanOrEqual(20);
    for(const l of js){expect(l.currency).toBe(j.currency);money(l.debit,where(l.id));money(l.credit,where(l.id));expect((l.debit>0)!==(l.credit>0)).toBe(true);}
    // Never offset USD debit against EGP credit, even for an invalid mixed journal.
    for(const cur of currencies){const cs=js.filter(l=>l.currency===cur);expect(sum(cs.map(l=>l.debit)),where(j.id)+' '+cur+' balanced').toBe(sum(cs.map(l=>l.credit)));}
    expect(sum(js.map(l=>l.debit))).toBeGreaterThan(0);
  }
  for(const l of lines)find(journals,l.entry_id,'journal line parent');
  // Additional stored minor-unit columns (including draft/line snapshots and approval).
  const columns:Record<string,string[]>={invoice_lines:['amount','discount_amount'],invoice_drafts:['subtotal','invoice_discount','discount_total','total'],invoice_draft_lines:['amount','line_discount','invoice_discount'],refund_approvals:['amount']};
  for(const [name,keys] of Object.entries(columns))for(const r of await table<Row>(name))for(const k of keys)money(r[k],label+' '+name+' '+String(r.id)+' '+k);
  for(const lane of lanes){
    const origins=credits.filter(c=>c.currency===lane.cur&&c.origin_id===null),lots=origins.map(o=>({id:o.id,source_type:o.source_type,source_id:o.source_id,currency:o.currency,original_amount:o.amount,balance:o.amount+sum(credits.filter(c=>c.origin_id===o.id).map(c=>c.amount))}));
    for(const lot of lots){money(lot.balance,where(lot.id));expect(lot.balance).toBeLessThanOrEqual(lot.original_amount);}
    const balance=sum(lots.map(l=>l.balance));money(balance,label+' '+lane.cur);expect(balance).toBeLessThanOrEqual(sum(origins.map(o=>o.amount)));expect(balance,label+' '+lane.cur+' scenario credit oracle').toBe(lane.credit);
    const api=await readFamilyCredit(clock(),{family_id:family,currency:lane.cur});
    expect(api.family_id).toBe(family);expect(api.currency).toBe(lane.cur);expect(api.balance).toBe(balance);expect(api.lots).toEqual(lots.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0));
    const liability=lines.filter(l=>l.currency===lane.cur&&l.account_id==='la_family_credit');
    expect(sum(liability.map(l=>l.credit-l.debit)),label+' '+lane.cur+' family credit liability').toBe(balance);
  }
  expect(await issues(),label+' reconciliation').toEqual([]);
}

// actor split for D8 (creator != confirmer), proposed by engineer and ChatGPT; owners have NOT seen it
it('R3-10 seeded 50-operation ledger sequence preserves monetary invariants after every operation',async()=>{
  let rng=seed>>>0,key=0;
  const draw=(n:number)=>{rng^=rng<<13;rng^=rng>>>17;rng^=rng<<5;return (rng>>>0)%n;};
  const uuid=()=> '00000000-0000-4000-8000-'+(++key).toString(16).padStart(12,'0');
  const lanes:Lane[]=currencies.map((cur,laneIndex)=>{
    const lane:Lane={cur,ids:[],outstanding:[],credit:0,steps:[]},steps=lane.steps;
    // Amounts and interleaving depend only on seed, not DB-generated IDs or wall time.
    const credit=300+draw(50),applied=100+draw(30),refund=50+draw(30),part=100+draw(100),c=200+draw(100),d=100+draw(100),used=100+draw(50),cash=100+draw(100);
    const pay=(allocations:{invoice_id:string;amount:number}[],currency:Currency=cur)=>record(clock(),{family_id:family,currency,amount:sum(allocations.map(a=>a.amount)),paid_at:at,idempotency_key:uuid(),allocations});
    const payOne=(i:number,amount:number,currency:Currency=cur)=>pay([{invoice_id:lane.ids[i]!,amount}],currency);
    const spend=(origin_id:string,i:number,amount:number)=>applyCredit(clock(),{origin_id,invoice_id:lane.ids[i]!,amount,currency:cur,idempotency_key:uuid()});
    const add=(name:string,run:Step['run'])=>steps.push({name,run});
    const deny=(name:string,code:string,message:string,run:Step['run'])=>steps.push({name,run,reject:{code,message}});
    // سبب منظم بدل النص: رسائل المرتجع بقت عربية وفيها اسم المنفّذ (5 ديسمبر)
    const denyReason=(name:string,code:string,reasonCode:string,run:Step['run'])=>steps.push({name,run,reject:{code,reasonCode}});
    const replay=(name:string,run:Step['run'])=>steps.push({name,run,replay:true});
    let paidId='',allocationId='',noteId='',lot='',approvalId='',refundKey='',multiId='',reversalLot='',cashId='';
    let reversalInput:{payment_id:string;currency:Currency;mode:'to_credit';reason_code:string;reversal_reason:string;idempotency_key:string};
    let reversalResult:Awaited<ReturnType<typeof reversePayment>>;
    for(let i=0;i<4;i++)add('invoice '+(i+1),async()=>{
      const m=laneIndex*4+i+1,period=(n:number)=>'2026-'+String(n).padStart(2,'0')+'-01';
      const result=await invoice(family,cur,true,period(m),period(m+1));lane.ids.push(result.id);lane.outstanding.push(1000);
    });
    add('pay invoice 1',async()=>{paidId=(await payOne(0,1000)).payment_id;lane.outstanding[0]=0;
      const a=await stmt('SELECT id FROM payment_allocations WHERE payment_id=?1 AND invoice_id=?2',paidId,lane.ids[0]!).first<{id:string}>();if(!a)throw Error('missing paid allocation');allocationId=a.id;});
    add('draft credit note',async()=>{noteId=(await createCreditNote(clock(),{invoice_id:lane.ids[0],amount:credit,currency:cur,reason_code:'correction',idempotency_key:uuid()})).credit_note_id;});
    add('confirm surplus note',async()=>{const r=await confirmCreditNote(approveClock(),noteId);expect(r).toMatchObject({debt_reduction:0,credit_amount:credit});lane.credit+=credit;
      const x=await stmt("SELECT id FROM credit_ledger WHERE source_type='credit_note' AND source_id=?1 AND origin_id IS NULL",noteId).first<{id:string}>();if(!x)throw Error('missing confirmed credit origin');lot=x.id;});
    add('apply note credit',async()=>{await spend(lot,1,applied);lane.credit-=applied;lane.outstanding[1]=lane.outstanding[1]!-applied;});
    add('approve linked refund',async()=>{refundKey=uuid();approvalId=(await createRefundApproval(approveClock(),{payment_id:paidId,amount:refund,currency:cur,reason_code:'service_cancelled',allocations:[{allocation_id:allocationId,amount:refund}],idempotency_key:refundKey,requester_user_id:'u_admin',credit_lot_id:lot})).approval_id;});
    denyReason('approver cannot execute own refund','conflict','refund_approval_unavailable',()=>recordRefund(approveClock(),{approval_id:approvalId,idempotency_key:refundKey}));
    add('execute linked refund',async()=>{await recordRefund(clock(),{approval_id:approvalId,idempotency_key:refundKey});lane.credit-=refund;});
    add('partial cash after credit',async()=>{await payOne(1,part);lane.outstanding[1]=lane.outstanding[1]!-part;});
    deny('overpay by one minor unit','conflict','invoice cannot accept allocation',()=>payOne(1,lane.outstanding[1]!+1));
    add('settle invoice 2',async()=>{await payOne(1,lane.outstanding[1]!);lane.outstanding[1]=0;});
    add('one payment two allocations',async()=>{multiId=(await pay([{invoice_id:lane.ids[2]!,amount:c},{invoice_id:lane.ids[3]!,amount:d}])).payment_id;lane.outstanding[2]=lane.outstanding[2]!-c;lane.outstanding[3]=lane.outstanding[3]!-d;});
    add('reverse multi-allocation to credit',async()=>{reversalInput={payment_id:multiId,currency:cur,mode:'to_credit',reason_code:'correction',reversal_reason:'تصحيح قيد مسجل',idempotency_key:uuid()};reversalResult=await reversePayment(approveClock(),reversalInput);if(!reversalResult.credit_lot_id)throw Error('missing reversal credit');reversalLot=reversalResult.credit_lot_id;lane.credit+=c+d;lane.outstanding[2]=lane.outstanding[2]!+c;lane.outstanding[3]=lane.outstanding[3]!+d;});
    replay('exact reversal replay',async()=>{expect(await reversePayment(approveClock(),reversalInput)).toEqual(reversalResult);});
    add('apply reversal credit',async()=>{await spend(reversalLot,2,used);lane.credit-=used;lane.outstanding[2]=lane.outstanding[2]!-used;});
    deny('overspend specific credit origin','conflict','credit lot balance exceeded',()=>spend(reversalLot,3,c+d-used+1));
    add('cash before correction',async()=>{cashId=(await payOne(3,cash)).payment_id;lane.outstanding[3]=lane.outstanding[3]!-cash;});
    add('cash correction reversal',async()=>{const r=await reversePayment(approveClock(),{payment_id:cashId,currency:cur,mode:'cash_correction',reason_code:'correction',reversal_reason:'تصحيح قيد مسجل',idempotency_key:uuid()});expect(r.credit_lot_id).toBeNull();lane.outstanding[3]=lane.outstanding[3]!+cash;});
    deny('cross-currency allocation','conflict','invoice cannot accept allocation',()=>payOne(3,1,opposite(cur)));
    deny(cur==='USD'?'negative zero payment':'fractional minor unit payment','validation','amount must be a positive integer in minor units',()=>record(clock(),{family_id:family,currency:cur,amount:cur==='USD'?-0:1.5,paid_at:at,idempotency_key:uuid(),allocations:[{invoice_id:lane.ids[3],amount:cur==='USD'?-0:1.5}]}));
    add('settle invoice 4',async()=>{await payOne(3,lane.outstanding[3]!);lane.outstanding[3]=0;});
    add('settle invoice 3',async()=>{await payOne(2,lane.outstanding[2]!);lane.outstanding[2]=0;});
    expect(steps).toHaveLength(25);return lane;
  });
  const positions=[0,0],trace:{step:number;currency:Currency;operation:string;outcome:'committed'|'rejected'|'replayed'}[]=[];
  await invariants(lanes,'initial');
  for(let k=1;k<=50;k++){
    const available=lanes.map((l,i)=>({l,i})).filter(x=>positions[x.i]!<x.l.steps.length),{l,i}=available[draw(available.length)]!,step=l.steps[positions[i]!]!;
    positions[i]=positions[i]!+1;
    const label='seed '+seed+' step '+k+' '+l.cur+' '+step.name;
    try{
      if(step.reject){const before=await stable();await expect(step.run(),label).rejects.toMatchObject(step.reject);expect(await stable(),label+' rejected state').toEqual(before);}
      else if(step.replay){const before=await stable();await step.run();expect(await stable(),label+' replay state').toEqual(before);}
      else await step.run();
      trace.push({step:k,currency:l.cur,operation:step.name,outcome:step.reject?'rejected':step.replay?'replayed':'committed'});
      await invariants(lanes,label);
    }catch(e){console.error(label,JSON.stringify(trace));throw e;}
  }
  expect(positions).toEqual([25,25]);expect(trace).toHaveLength(50);
  for(const cur of currencies){const t=trace.filter(x=>x.currency===cur);expect(t.filter(x=>x.outcome==='committed')).toHaveLength(19);expect(t.filter(x=>x.outcome==='rejected')).toHaveLength(5);expect(t.filter(x=>x.outcome==='replayed')).toHaveLength(1);}
  expect(lanes.map(l=>l.outstanding)).toEqual([[0,0,0,0],[0,0,0,0]]);
  console.info('R3-10 deterministic ledger trace',JSON.stringify({seed,trace}));
},timeout);
