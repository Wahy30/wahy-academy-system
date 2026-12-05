// Phase D1 fictional fixtures; unconfirmed, reviewed by ChatGPT only.
import { env } from 'cloudflare:test';
import { afterEach,beforeEach,describe,expect,it } from 'vitest';
import type { Principal } from '../src/contracts/api';
import { authorize } from '../src/worker/rbac';
import { TxImpl } from '../src/worker/tx';
import { def } from '../src/modules/billing/module';
import { module as chatterModule } from '../src/modules/chatter/module';
import { record,type Ctx } from '../src/modules/billing/service';
import { createInvoiceDraft,DISCOUNT_CAP_KEY,OWNER_DISCOUNT_CAP_KEY } from '../src/modules/billing/invoice-drafts';
import { confirmInvoiceDraft,voidConfirmedInvoice,returnInvoiceToDraft,readConfirmedInvoicePayments } from '../src/modules/billing/invoice-lifecycle';
import { setFinancialSourceActive } from '../src/modules/billing/ledger-catalog';
import { REFUND_CREDIT_BLOCK, REVERSAL_CREDIT_BLOCK } from '../src/modules/billing/credit-block';
import { reconcileLedger,backfillLedgerSource,postMissingJournal } from '../src/modules/billing/ledger-reconciliation';
import { issueInvoice } from '../src/modules/billing/invoice-issuance';
import { postJournal } from '../src/modules/billing/ledger-posting';
import { amount as correctionAmount,enabledSource,openDay } from '../src/modules/billing/correction-common';
import { changePeriodLock } from '../src/modules/billing/ledger-periods';
import { ulid } from '../src/shared/ulid';
import { createCreditNote,confirmCreditNote,cancelCreditNote,readFamilyCredit,readCreditNote,CREDIT_REASON_KEY } from '../src/modules/billing/credit-notes';
import { reversePayment,readPaymentReversal } from '../src/modules/billing/payment-reversals';
import { applyCredit,readCreditOrigin,readInvoiceCredit } from '../src/modules/billing/credit-applications';
import { cancelRefundApproval,createRefundApproval,recordRefund,REFUND_ENABLE_KEY } from '../src/modules/billing/refunds';
import { runDaily } from '../src/worker/cron';
import { module as billingModule } from '../src/modules/billing/module';
import { buildRuntime } from '../src/worker/registry';
import { createCard,resetFamilies } from './support/families-harness';
import { historicalDuplicateFixture } from './support/accounting-historical-journal-fixture';

const at='2026-01-15T12:00:00.000Z',now=new Date(at);
const owner:Principal={kind:'user',userId:'u_owner',role:'owner'},admin:Principal={kind:'user',userId:'u_admin',role:'admin'},sales:Principal={kind:'user',userId:'u_sales',role:'sales'};
function ctx(p:Principal=owner,db=env.DB,clock=now):Ctx{return {db,now:clock,auth:authorize(p,'billing.recordPayment')!,tx:new TxImpl({db,module:def,actor:p.kind==='user'?`user:${p.userId}`:`service:${p.tokenId}`,now:()=>clock})};}
const run=(sql:string,...params:unknown[])=>env.DB.prepare(sql).bind(...params).run();
const rows=async(table:string)=>(await env.DB.prepare('SELECT * FROM '+table+' ORDER BY id').all()).results;
const snapshot=()=>Promise.all(['payment_reversals','payment_allocation_reversals','payment_reversal_receipts','credit_applications','refunds','refund_approvals','credit_notes','credit_note_history','credit_ledger','invoice_drafts','invoice_draft_lines','invoice_draft_history','invoices','invoice_lines','invoice_issuances','payments','payment_allocations','journal_entries','journal_lines','period_lock_actions','audit_log','events'].map(rows));
async function rejected(f:()=>Promise<unknown>,code='conflict'){const before=await snapshot();await expect(f()).rejects.toMatchObject({code});expect(await snapshot()).toEqual(before);}
const deleteOrder=['refund_approval_cancellations','refunds','refund_approvals','credit_applications','payment_reversal_receipts','payment_allocation_reversals','payment_reversals','credit_ledger','credit_note_history','credit_notes','journal_lines','journal_entries','period_lock_actions','period_locks','invoice_draft_history','invoice_draft_lines','invoice_drafts','invoice_issuances','payment_allocations','invoice_lines','payments','invoices'];
const guards=['billing_refund_cancel_no_update','billing_refund_cancel_no_delete','billing_refunds_no_delete','billing_refund_approvals_no_delete','billing_credit_applications_no_delete','billing_payment_reversal_receipts_no_delete','billing_payment_allocation_reversals_no_delete','billing_payment_reversals_no_delete','billing_credit_ledger_no_delete','billing_credit_note_history_no_delete','billing_credit_notes_no_delete','ledger_journal_lines_no_delete','ledger_journal_entries_no_delete','ledger_period_actions_no_delete','ledger_period_locks_no_delete','billing_draft_history_no_delete','billing_draft_lines_no_delete','billing_draft_no_delete','billing_issuance_no_delete'];
async function cleanup(){
  const db=env.DB,defs=await Promise.all(guards.map(n=>db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?1").bind(n).first<{sql:string}>()));
  if(defs.some(d=>!d?.sql))throw Error('missing test cleanup guard');
  await db.batch([...guards.map(n=>db.prepare('DROP TRIGGER '+n)),...deleteOrder.map(t=>db.prepare('DELETE FROM '+t)),...defs.map(d=>db.prepare(d!.sql)),db.prepare("UPDATE financial_source_types SET active=0,updated_at='2026-01-01T00:00:00.000Z' WHERE code IN ('invoice','payment','journal_reversal','credit_note','payment_reversal','credit_application','refund')"),db.prepare('DELETE FROM settings WHERE key IN (?1,?2,?3,?4)').bind(DISCOUNT_CAP_KEY,OWNER_DISCOUNT_CAP_KEY,CREDIT_REASON_KEY,REFUND_ENABLE_KEY)]);
}
beforeEach(async()=>{await cleanup();await resetFamilies();});afterEach(cleanup);
async function enable(type='invoice'){
  const s=await env.DB.prepare('SELECT updated_at FROM financial_source_types WHERE code=?1').bind(type).first<{updated_at:string}>();
  await setFinancialSourceActive(ctx(),{source_type:type,active:true,expected_updated_at:s!.updated_at});
}
async function cap(value:unknown,key=DISCOUNT_CAP_KEY){
  await run('INSERT INTO settings(id,key,value_json,created_at,updated_at) VALUES(?1,?2,?3,?4,?4)',ulid(),key,JSON.stringify(value),at);
}
async function fixture(currency:'USD'|'EGP'='USD',phone='+12125550180'){
  const f=(await createCard(phone)).family.id,t=ulid(),child=ulid(),sub=ulid();
  await run("INSERT INTO teachers(id,name,gender,max_weekly_minutes,created_at,updated_at) VALUES(?1,'Fake Teacher','male',600,?2,?2)",t,at);
  await run("INSERT INTO children(id,family_id,name,created_at,updated_at) VALUES(?1,?2,'Fake Child',?3,?3)",child,f,at);
  await run("INSERT INTO subscriptions(id,child_id,family_id,teacher_id,package_id,agreed_amount,currency,start_date,schedule_tz,created_at,updated_at) VALUES(?1,?2,?3,?4,'pkg_m30_w2',1000,?5,'2026-01-01','Africa/Cairo',?6,?6)",sub,child,f,t,currency,at);
  return {f,body:{family_id:f,period_start:'2026-01-01',period_end:'2026-02-01',due_date:'2026-01-05',currency,discount:{mode:'bps',value:500},lines:[{subscription_id:sub,currency,amount:1001,discount:{mode:'amount',value:100}}]}};
}
const draft=async(body:unknown)=>(await createInvoiceDraft(ctx(admin),body)).draft_id;
const confirm=(id:string,p:Principal=admin,db=env.DB)=>confirmInvoiceDraft(ctx(p,db),{draft_id:id});
const correction=(id:string)=>({draft_id:id,reason_code:'correction'});
const issues=async()=>(await reconcileLedger(ctx(),{limit:100,after:null})).issues;
const close=()=>changePeriodLock(ctx(),{period:'2026-01',action:'close',expected_version:0,expected_locked:false});
async function pay(f:string,i:string,amount:number,currency='USD',duplicate_ack=false){
  return record(ctx(admin),{family_id:f,amount,currency,paid_at:at,idempotency_key:crypto.randomUUID(),allocations:[{invoice_id:i,amount}],...(duplicate_ack?{duplicate_ack:true}:{})});
}
const noteInput=(id:string,amount:number,currency='USD')=>({invoice_id:id,amount,currency,reason_code:'correction',idempotency_key:crypto.randomUUID()});
const note=async(id:string,a:number)=>(await createCreditNote(ctx(admin),noteInput(id,a))).credit_note_id;
const balance=(family_id:string,currency='USD')=>readFamilyCredit(ctx(),{family_id,currency});
async function postedPayment(f:string,id:string,a:number,duplicate_ack=false){
  const p=await pay(f,id,a,'USD',duplicate_ack);await backfillLedgerSource(ctx(),{source_type:'payment',source_id:p.payment_id});return p;
}
async function confirmed(currency:'USD'|'EGP'='USD',paymentActive=true){
  const f=await fixture(currency),d=await draft(f.body);await enable();await enable('credit_note');if(paymentActive)await enable('payment');const i=await confirm(d);return {...f,d,i:i.invoice_id};
}
describe('Phase D1 credit notes',()=>{
  // actor split for D8 (creator != confirmer), proposed by engineer and ChatGPT; owners have NOT seen it
  it('reduces unpaid debt without creating cash or family credit and later payment can settle only residual',async()=>{
    const f=await confirmed(),id=await note(f.i,200),before=await rows('payments'),r=await confirmCreditNote(ctx(owner),id);
    expect(r).toMatchObject({credit_note_id:id,debt_reduction:200,credit_amount:0});
    expect(await balance(f.f)).toMatchObject({balance:0,lots:[]});expect(await rows('payments')).toEqual(before);
    expect((await rows('invoices')).find(i=>i.id===f.i)).toMatchObject({total:856,status:'partial'});
    await rejected(()=>pay(f.f,f.i,657));
    await postedPayment(f.f,f.i,656);
    expect((await rows('invoices')).find(i=>i.id===f.i)).toMatchObject({status:'paid'});
    expect(await issues()).toEqual([]);expect(await close()).toMatchObject({locked:true});
  });
  // actor split for D8 (creator != confirmer), proposed by engineer and ChatGPT; owners have NOT seen it
  it('splits a partly paid invoice into debt reduction and spendable credit, preserves original facts',async()=>{
    const f=await confirmed();await postedPayment(f.f,f.i,600);
    const id=await note(f.i,400),payments=await rows('payments'),allocations=await rows('payment_allocations'),r=await confirmCreditNote(ctx(owner),id);
    expect(r).toMatchObject({credit_note_id:id,debt_reduction:256,credit_amount:144});
    expect(await balance(f.f)).toMatchObject({balance:144,lots:[{source_type:'credit_note',source_id:id,original_amount:144,balance:144}]});
    expect(await balance(f.f,'EGP')).toMatchObject({balance:0});
    expect(await rows('payments')).toEqual(payments);expect(await rows('payment_allocations')).toEqual(allocations);
    const lines=(await rows('journal_lines')).filter(l=>l.entry_id===r.journal_id);
    expect(lines).toHaveLength(3);expect(lines).toEqual(expect.arrayContaining([expect.objectContaining({account_id:'la_returns',debit:400,credit:0}),expect.objectContaining({account_id:'la_receivable',debit:0,credit:256}),expect.objectContaining({account_id:'la_family_credit',debit:0,credit:144})]));
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    const stable=await snapshot();expect(await confirmCreditNote(ctx(owner),id)).toEqual(r);expect(await snapshot()).toEqual(stable);
    expect(await confirmCreditNote(ctx(admin),id)).toEqual(r);expect(await snapshot()).toEqual(stable);
    await rejected(()=>voidConfirmedInvoice(ctx(),correction(f.d)));
    await expect(run('UPDATE credit_note_history SET credit_amount=0 WHERE note_id=?1',id)).rejects.toThrow(/billing_credit_immutable/);
    await expect(run('DELETE FROM credit_ledger WHERE source_id=?1',id)).rejects.toThrow(/billing_credit_immutable/);
    expect(await issues()).toEqual([]);
  });
  it('validates explicit amount, currency, actor and configurable reasons; cancelled note never posts',async()=>{
    const f=await confirmed(),v=noteInput(f.i,100);
    for(const input of [{...v,amount:0},{...v,amount:1.5},{...v,amount:857},{...v,currency:'EGP'},{...v,reason_code:'unknown'}]){
      const before=await snapshot();await expect(createCreditNote(ctx(admin),input)).rejects.toThrow();expect(await snapshot()).toEqual(before);
    }
    await rejected(()=>createCreditNote(ctx(sales),v),'forbidden');
    const r=await createCreditNote(ctx(admin),v),stable=await snapshot();expect(await createCreditNote(ctx(admin),v)).toEqual(r);expect(await snapshot()).toEqual(stable);
    await rejected(()=>createCreditNote(ctx(admin),{...v,amount:101}));
    await cancelCreditNote(ctx(),r.credit_note_id);expect(await readCreditNote(ctx(),r.credit_note_id)).toMatchObject({status:'cancelled'});await rejected(()=>confirmCreditNote(ctx(),r.credit_note_id));
    await cap(['custom_reason'],CREDIT_REASON_KEY);await rejected(()=>createCreditNote(ctx(admin),noteInput(f.i,100)),'validation');
    const n=await createCreditNote(ctx(admin),{...noteInput(f.i,100),reason_code:'custom_reason'});
    expect(await readCreditNote(ctx(),n.credit_note_id)).toMatchObject({reason_code:'custom_reason'});
  });
  // actor split for D8 (creator != confirmer), proposed by engineer and ChatGPT; owners have NOT seen it
  it('competing notes cannot exceed remaining creditable amount; same-note concurrent confirm replays',async()=>{
    const f=await confirmed(),a=await note(f.i,600),b=await note(f.i,300),real=env.DB,proxy=Object.create(real) as D1Database;proxy.prepare=real.prepare.bind(real);
    let settled:Awaited<ReturnType<typeof snapshot>>|undefined;
    proxy.batch=async stmts=>{await confirmCreditNote(ctx(),a);settled=await snapshot();return real.batch(stmts);};
    await expect(confirmCreditNote(ctx(owner,proxy),b)).rejects.toMatchObject({code:'conflict'});expect(settled).toBeDefined();expect(await snapshot()).toEqual(settled);
    const c=await note(f.i,256);let winner:Awaited<ReturnType<typeof confirmCreditNote>>|undefined;
    proxy.batch=async stmts=>{winner=await confirmCreditNote(ctx(),c);settled=await snapshot();return real.batch(stmts);};
    const r=await confirmCreditNote(ctx(owner,proxy),c);expect(winner).toBeDefined();expect(r).toEqual(winner);expect(await snapshot()).toEqual(settled);
    expect(await issues()).toEqual([]);expect(await balance(f.f)).toMatchObject({balance:0});await rejected(()=>confirmCreditNote(ctx(),b));
  });
  it('fails atomically for disabled source, closed posting day and late journal failure',async()=>{
    const f=await confirmed(),id=await note(f.i,100);
    const s=await env.DB.prepare("SELECT updated_at FROM financial_source_types WHERE code='credit_note'").first<{updated_at:string}>();
    await setFinancialSourceActive(ctx(),{source_type:'credit_note',active:false,expected_updated_at:s!.updated_at});await rejected(()=>confirmCreditNote(ctx(),id));await enable('credit_note');
    await close();await rejected(()=>confirmCreditNote(ctx(),id));await changePeriodLock(ctx(),{period:'2026-01',action:'reopen',expected_version:1,expected_locked:true});
    const before=await snapshot();
    await run("CREATE TRIGGER test_phase_d_fail BEFORE INSERT ON credit_note_history WHEN NEW.status='confirmed' BEGIN SELECT RAISE(ABORT,'test phase D rollback'); END");
    try{await expect(confirmCreditNote(ctx(),id)).rejects.toThrow(/test phase D rollback/);expect(await snapshot()).toEqual(before);}finally{await run('DROP TRIGGER test_phase_d_fail');}
    await confirmCreditNote(ctx(),id);expect(await issues()).toEqual([]);
  });
});

const reversalInput=(payment_id:string,mode='to_credit')=>({payment_id,currency:'USD',mode,reason_code:'correction',reversal_reason:'تصحيح قيد مسجل',idempotency_key:crypto.randomUUID()});
const applicationInput=(origin_id:string,invoice_id:string,amount:number)=>({origin_id,invoice_id,amount,currency:'USD',idempotency_key:crypto.randomUUID()});
async function secondInvoice(f:Awaited<ReturnType<typeof confirmed>>){
  const d=await draft({...f.body,period_start:'2026-02-01',period_end:'2026-03-01',due_date:'2026-02-05'});
  return {d,i:(await confirm(d)).invoice_id};
}
async function surplus(){
  const f=await confirmed(),p=await postedPayment(f.f,f.i,856),id=await note(f.i,300);
  await confirmCreditNote(ctx(),id);const l=(await balance(f.f)).lots[0]!;
  return {...f,p,noteId:id,lot:l.id};
}
const refundInput=(p:string,allocation:string,amount:number,credit_lot_id:string)=>({payment_id:p,amount,currency:'USD',reason_code:'service_cancelled',allocations:[{allocation_id:allocation,amount}],idempotency_key:crypto.randomUUID(),requester_user_id:'u_admin',credit_lot_id});
describe('Phase D2 settlement and credit consumption',()=>{
  it('applies a specific credit origin to another invoice, then accepts only its residual cash payment',async()=>{
    const f=await surplus(),target=await secondInvoice(f);await enable('credit_application');
    const input=applicationInput(f.lot,target.i,200),r=await applyCredit(ctx(admin),input);
    expect(await balance(f.f)).toMatchObject({balance:100});
    expect(await readCreditOrigin(ctx(),f.lot)).toMatchObject({lot:{source_type:'credit_note',source_id:f.noteId,balance:100},entries:expect.arrayContaining([expect.objectContaining({source_type:'credit_application',source_id:r.credit_application_id,origin_id:f.lot,amount:-200})])});
    expect(await readInvoiceCredit(ctx(),target.i)).toMatchObject({outstanding:656,applications:[{id:r.credit_application_id,origin_id:f.lot,amount:200}]});
    const stable=await snapshot();expect(await applyCredit(ctx(admin),input)).toEqual(r);expect(await snapshot()).toEqual(stable);
    await rejected(()=>applyCredit(ctx(admin),{...input,amount:201}));
    await rejected(()=>applyCredit(ctx(),applicationInput(f.lot,target.i,101)));
    // T-3 (QA 4 Dec 2026): اختلاف العملة رفض تحقق بيسمّي الخانة، مش تعارض حالة.
    await rejected(()=>applyCredit(ctx(),{...applicationInput(f.lot,target.i,1),currency:'EGP'}),'validation');
    await rejected(()=>pay(f.f,target.i,657));await postedPayment(f.f,target.i,656);
    expect(await readInvoiceCredit(ctx(),target.i)).toMatchObject({outstanding:0});
    await rejected(()=>voidConfirmedInvoice(ctx(),correction(target.d)));expect(await issues()).toEqual([]);
  });
  it('Dot 39 item 2: credit-only invoice (no cash payment at all) cannot be voided, with the credit-specific reason',async()=>{
    const f=await surplus(),target=await secondInvoice(f);await enable('credit_application');await enable('journal_reversal');
    await applyCredit(ctx(admin),applicationInput(f.lot,target.i,200));
    expect((await rows('payment_allocations')).filter(x=>x.invoice_id===target.i)).toEqual([]);
    const before=await snapshot();
    await rejectedMessage(()=>voidConfirmedInvoice(ctx(),correction(target.d)),'invoice has credit applied or a credit note');
    expect(await snapshot()).toEqual(before);expect(await issues()).toEqual([]);
  });
  it('Dot 39 item 3: credit applied after the void check but before the write blocks the void (no cancellation)',async()=>{
    const f=await surplus(),target=await secondInvoice(f);await enable('credit_application');await enable('journal_reversal');
    const real=env.DB,proxy=Object.create(real) as D1Database;proxy.prepare=real.prepare.bind(real);
    let raced=false;
    proxy.batch=async stmts=>{
      raced=true;
      await applyCredit(ctx(admin),applicationInput(f.lot,target.i,200));
      return real.batch(stmts);
    };
    await expect(voidConfirmedInvoice(ctx(undefined,proxy),correction(target.d))).rejects.toMatchObject({code:'conflict'});
    expect(raced).toBe(true);
    expect((await rows('invoices')).find(x=>x.id===target.i)!.status).not.toBe('void');
    expect(await readInvoiceCredit(ctx(),target.i)).toMatchObject({applications:[{amount:200}]});
    expect(await issues()).toEqual([]);
  });
  it('QA-I26: a payment recorded while the payment source was off has no journal, so its reversal is refused and nothing is written',async()=>{
    const f=await confirmed('USD',false);await enable('payment_reversal');await enable('journal_reversal');
    const p=await record(ctx(admin),{family_id:f.f,amount:300,currency:'USD',paid_at:at,idempotency_key:crypto.randomUUID(),allocations:[{invoice_id:f.i,amount:300}]});
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE source_type='payment' AND source_id=?1").bind(p.payment_id).first<{n:number}>()).toEqual({n:0});
    const before=await snapshot();
    await expect(reversePayment(ctx(owner),reversalInput(p.payment_id,'cash_correction'))).rejects.toThrow();
    expect(await snapshot()).toEqual(before);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE source_type='payment_reversal'").first<{n:number}>()).toEqual({n:0});
  });
  it('QA-I26: month-close check flags a payment reversal whose payment was never posted',async()=>{
    const f=await confirmed();await enable('payment_reversal');await enable('journal_reversal');
    const q=await postedPayment(f.f,f.i,200);await reversePayment(ctx(owner),reversalInput(q.payment_id,'cash_correction'));
    const st=await env.DB.prepare("SELECT updated_at FROM financial_source_types WHERE code='payment'").first<{updated_at:string}>();
    await setFinancialSourceActive(ctx(),{source_type:'payment',active:false,expected_updated_at:st!.updated_at});
    const p=await record(ctx(admin),{family_id:f.f,amount:300,currency:'USD',paid_at:at,idempotency_key:crypto.randomUUID(),allocations:[{invoice_id:f.i,amount:300}]});
    expect((await issues()).filter(i=>i.source_type==='payment_reversal')).toEqual([]);
    // The DB triggers refuse a forged reversal row, so run the view's own SQL against stand-in reversal rows: one on the posted payment, one on the unposted payment.
    const def=(await env.DB.prepare("SELECT sql FROM sqlite_master WHERE name='ledger_payment_reversal_original_issues'").first<{sql:string}>())!.sql.replace(/^CREATE VIEW \w+ AS\s*/,'');
    expect(def).toContain('FROM payment_reversals r');
    const probe=def.replace('FROM payment_reversals r',"FROM (SELECT 'good' AS id,?1 AS payment_id UNION ALL SELECT 'bad',?2) r");
    expect((await env.DB.prepare(probe).bind(q.payment_id,p.payment_id).all()).results).toEqual([{source_type:'payment_reversal',source_id:'bad',issue:'orphan'}]);
    expect(await env.DB.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='ledger_period_payment_reversal_original'").first()).toBeTruthy();
  });
  it('QA-I28: owner posts the missing journal of a payment recorded while the source was off; audited, replay-safe, then it can be reversed',async()=>{
    const f=await confirmed('USD',false);await enable('payment_reversal');await enable('journal_reversal');
    const p=await record(ctx(admin),{family_id:f.f,amount:100,currency:'USD',paid_at:at,idempotency_key:crypto.randomUUID(),allocations:[{invoice_id:f.i,amount:100}]});
    const input={source_type:'payment',source_id:p.payment_id,reason:'الدفعة اتسجلت والمصدر مقفول'};
    await expect(postMissingJournal(ctx(owner),input)).rejects.toMatchObject({code:'conflict'});// source still off
    await enable('payment');
    expect((await issues()).some(i=>i.source_id===p.payment_id&&i.issue==='missing')).toBe(true);
    await expect(postMissingJournal(ctx(sales),input)).rejects.toMatchObject({code:'forbidden'});
    await expect(postMissingJournal(ctx(owner),{...input,reason:''})).rejects.toMatchObject({code:'validation'});
    const r=await postMissingJournal(ctx(admin),input);expect(r).toBeTruthy();
    expect((await issues()).filter(i=>i.source_id===p.payment_id)).toEqual([]);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE source_type='payment' AND source_id=?1 AND status='posted'").bind(p.payment_id).first<{n:number}>()).toEqual({n:1});
    const audit=(await env.DB.prepare("SELECT after_json FROM audit_log WHERE entity='ledger_backfill' AND entity_id=?1").bind(p.payment_id).all<{after_json:string}>()).results;
    expect(audit).toHaveLength(1);expect(audit[0]!.after_json).toContain('الدفعة اتسجلت');
    const before=await snapshot();await postMissingJournal(ctx(owner),input);expect(await snapshot()).toEqual(before);
    expect(await reversePayment(ctx(owner),reversalInput(p.payment_id,'cash_correction'))).toMatchObject({payment_reversal_id:expect.any(String)});
  });
  it('t21: a pending refund approval reserves its lot against credit applications, cancelled or executed approvals release it',async()=>{
    const f=await surplus(),target=await secondInvoice(f);await enable('refund');await enable('credit_application');await cap(true,REFUND_ENABLE_KEY);
    const a=(await rows('payment_allocations')).find(x=>x.payment_id===f.p.payment_id)!;
    const v=refundInput(f.p.payment_id,String(a.id),250,f.lot),approval=await createRefundApproval(ctx(owner),v);
    await rejectedMessage(()=>applyCredit(ctx(admin),applicationInput(f.lot,target.i,51)),'credit lot balance exceeded');
    const in50=applicationInput(f.lot,target.i,50),ok=await applyCredit(ctx(admin),in50);expect(ok.credit_application_id).toBeTruthy();
    await cancelRefundApproval(ctx(owner),{approval_id:approval.approval_id,reason:'released'});
    const v2=refundInput(f.p.payment_id,String(a.id),200,f.lot),approval2=await createRefundApproval(ctx(owner),v2);
    await rejectedMessage(()=>applyCredit(ctx(admin),applicationInput(f.lot,target.i,51)),'credit lot balance exceeded');
    await recordRefund(ctx(admin),{approval_id:approval2.approval_id,idempotency_key:v2.idempotency_key});
    const stable=await snapshot();expect(await applyCredit(ctx(admin),in50)).toEqual(ok);expect(await snapshot()).toEqual(stable);
    expect(await balance(f.f)).toMatchObject({balance:50});
  });
  it('unallocates a multi-invoice payment to reusable credit without changing original receipts',async()=>{
    const f=await confirmed(),target=await secondInvoice(f);await enable('payment_reversal');await enable('journal_reversal');await enable('credit_application');
    const p=await record(ctx(admin),{family_id:f.f,amount:1000,currency:'USD',paid_at:at,idempotency_key:crypto.randomUUID(),allocations:[{invoice_id:f.i,amount:600},{invoice_id:target.i,amount:400}]});
    await backfillLedgerSource(ctx(),{source_type:'payment',source_id:p.payment_id});
    const payments=await rows('payments'),allocations=await rows('payment_allocations'),v=reversalInput(p.payment_id),r=await reversePayment(ctx(owner),v);
    expect(r.credit_lot_id).toBeTruthy();expect(await rows('payments')).toEqual(payments);expect(await rows('payment_allocations')).toEqual(allocations);
    expect(await readPaymentReversal(ctx(),r.payment_reversal_id)).toMatchObject({payment_id:p.payment_id,mode:'to_credit',amount:1000,allocations:expect.arrayContaining([expect.objectContaining({amount:600}),expect.objectContaining({amount:400})])});
    expect(await readInvoiceCredit(ctx(),f.i)).toMatchObject({outstanding:856});expect(await readInvoiceCredit(ctx(),target.i)).toMatchObject({outstanding:856});
    expect(await readConfirmedInvoicePayments(ctx(),f.i)).toMatchObject({invoice:{status:'open'},payments:[{payment_id:p.payment_id,allocated_amount:600,effective_allocated_amount:0,reversal_id:r.payment_reversal_id,reversal_mode:'to_credit'}]});
    expect(await balance(f.f)).toMatchObject({balance:1000});
    const before=await snapshot();expect(await reversePayment(ctx(owner),v)).toEqual(r);expect(await snapshot()).toEqual(before);
    await rejected(()=>reversePayment(ctx(owner),{...v,mode:'cash_correction'}));
    const returned=await returnInvoiceToDraft(ctx(),correction(f.d));expect(returned.draft_id).toBeTruthy();
    const replacement=await confirm(returned.draft_id!);
    await applyCredit(ctx(admin),applicationInput(r.credit_lot_id!,replacement.invoice_id,856));
    expect(await balance(f.f)).toMatchObject({balance:144});expect(await readInvoiceCredit(ctx(),replacement.invoice_id)).toMatchObject({outstanding:0});
    expect(await issues()).toEqual([]);expect(await close()).toMatchObject({locked:true});
  });
  it('cash recording correction creates no spendable credit, permits unpaid void, and respects original lock',async()=>{
    const f=await confirmed(),p=await postedPayment(f.f,f.i,856);await enable('payment_reversal');await enable('journal_reversal');
    const v=reversalInput(p.payment_id,'cash_correction');await close();
    await rejected(()=>reversePayment(ctx(owner),v));await changePeriodLock(ctx(),{period:'2026-01',action:'reopen',expected_version:1,expected_locked:true});
    const r=await reversePayment(ctx(owner),v);
    expect(r.credit_lot_id).toBeNull();expect(await balance(f.f)).toMatchObject({balance:0});
    const lines=(await rows('journal_lines')).filter(l=>l.entry_id===r.journal_id);
    expect(lines).toEqual(expect.arrayContaining([expect.objectContaining({account_id:'la_receivable',debit:856,credit:0}),expect.objectContaining({account_id:'la_cash',debit:0,credit:856})]));
    await voidConfirmedInvoice(ctx(),correction(f.d));expect(await issues()).toEqual([]);
  });
  it('two credit applications racing for the same origin cannot consume it twice',async()=>{
    const f=await surplus(),target=await secondInvoice(f);await enable('credit_application');
    const v=applicationInput(f.lot,target.i,200),real=env.DB,proxy=Object.create(real) as D1Database;proxy.prepare=real.prepare.bind(real);
    let settled:Awaited<ReturnType<typeof snapshot>>|undefined;
    proxy.batch=async stmts=>{await applyCredit(ctx(admin),applicationInput(f.lot,target.i,200));settled=await snapshot();return real.batch(stmts);};
    await expect(applyCredit(ctx(admin,proxy),v)).rejects.toMatchObject({code:'conflict'});
    expect(settled).toBeDefined();expect(await snapshot()).toEqual(settled);expect(await balance(f.f)).toMatchObject({balance:100});
  });
  it('الرصيد الناقص بيرجع insufficient_balance (وفصل سبب الرصيد التالف عن الناقص في الكود)',async()=>{
    const f=await surplus();await enable('refund');await cap(true,REFUND_ENABLE_KEY);
    const a=(await rows('payment_allocations')).find(x=>x.payment_id===f.p.payment_id)!;
    const v=refundInput(f.p.payment_id,String(a.id),100000,f.lot);
    await rejectedReason(()=>createRefundApproval(ctx(owner),v),'refund credit unavailable','insufficient_balance'); // المسار السليم: المبلغ أكبر من المتاح
    // فرع «الرصيد التالف» (مش رقم صحيح) دفاعي: مفيش مسار تطبيقي بيكتب رصيد كسري (credit_balance_lots عرض من credit_ledger)،
    // فمفيش fixture بيوصله؛ اللي بيتأكد هنا هو إن الرصيد الناقص بس بيرجع insufficient_balance.
  });
  it('linked two-person refund consumes the same origin as applications, never recognizes returns twice',async()=>{
    const f=await surplus(),target=await secondInvoice(f);await enable('refund');await enable('credit_application');await cap(true,REFUND_ENABLE_KEY);
    const a=(await rows('payment_allocations')).find(x=>x.payment_id===f.p.payment_id)!;
    const v=refundInput(f.p.payment_id,String(a.id),200,f.lot),{credit_lot_id:_,...unlinked}=v;
    await rejected(()=>createRefundApproval(ctx(),unlinked));
    // الرفض زي ما هو (نفس الكود ونفس المنع)؛ اللي اتغيّر نص السبب بس: قرار 4:56 ص بقى عربي وبيقول المسار البديل.
    await expect(createRefundApproval(ctx(),unlinked)).rejects.toMatchObject({code:'conflict',message:REFUND_CREDIT_BLOCK}); // QA-I15
    const approved=await createRefundApproval(ctx(owner),v);
    // t21: applications respect the pending reservation too — only 100 of the 300 lot is free.
    await rejectedMessage(()=>applyCredit(ctx(admin),applicationInput(f.lot,target.i,101)),'credit lot balance exceeded');
    await applyCredit(ctx(admin),applicationInput(f.lot,target.i,100));
    // QA-I32: the pending 200 approval reserves the lot, so a 150 approval exceeds the free 100.
    await rejectedMessage(()=>createRefundApproval(ctx(owner),refundInput(f.p.payment_id,String(a.id),150,f.lot)),'refund credit unavailable');
    const execute={approval_id:approved.approval_id,idempotency_key:v.idempotency_key};
    await rejected(()=>recordRefund(ctx(owner),execute));
    const r=await recordRefund(ctx(admin),execute);expect(await balance(f.f)).toMatchObject({balance:0});
    const j=(await rows('journal_entries')).find(x=>x.source_type==='refund'&&x.source_id===r.refund_id)!;
    const lines=(await rows('journal_lines')).filter(l=>l.entry_id===j.id);
    expect(lines).toHaveLength(2);expect(lines).toEqual(expect.arrayContaining([expect.objectContaining({account_id:'la_family_credit',debit:200,credit:0}),expect.objectContaining({account_id:'la_cash',debit:0,credit:200})]));
    expect(await readCreditOrigin(ctx(),f.lot)).toMatchObject({entries:expect.arrayContaining([expect.objectContaining({source_type:'refund',source_id:r.refund_id,amount:-200})])});
    const stable=await snapshot();expect(await recordRefund(ctx(admin),execute)).toEqual(r);expect(await snapshot()).toEqual(stable);
    await rejected(()=>applyCredit(ctx(),applicationInput(f.lot,target.i,1)));
    await enable('payment_reversal');await rejected(()=>reversePayment(ctx(),reversalInput(f.p.payment_id)));
    expect(await issues()).toEqual([]);expect(await close()).toMatchObject({locked:true});
  });
  it('t21: a credit-note refund credits the account that received the payment, not the default cash',async()=>{
    const f=await confirmed();await enable('refund');await cap(true,REFUND_ENABLE_KEY);
    const p=await record(ctx(admin),{family_id:f.f,amount:856,currency:'USD',paid_at:at,idempotency_key:crypto.randomUUID(),allocations:[{invoice_id:f.i,amount:856}],account_id:'la_bank'});
    await backfillLedgerSource(ctx(),{source_type:'payment',source_id:p.payment_id});
    const id=await note(f.i,300);await confirmCreditNote(ctx(),id);const lot=(await balance(f.f)).lots[0]!.id;
    const a=(await rows('payment_allocations')).find(x=>x.payment_id===p.payment_id)!;
    const v=refundInput(p.payment_id,String(a.id),300,lot),approval=await createRefundApproval(ctx(owner),v);
    const r=await recordRefund(ctx(admin),{approval_id:approval.approval_id,idempotency_key:v.idempotency_key});
    const j=(await rows('journal_entries')).find(x=>x.source_type==='refund'&&x.source_id===r.refund_id)!;
    const lines=(await rows('journal_lines')).filter(l=>l.entry_id===j.id);
    expect(lines).toHaveLength(2);
    expect(lines).toEqual(expect.arrayContaining([expect.objectContaining({account_id:'la_family_credit',debit:300,credit:0}),expect.objectContaining({account_id:'la_bank',debit:0,credit:300})]));
  });
  it('QA-I32: a pending refund approval reserves its credit lot; later approvals see only the remainder',async()=>{
    const f=await surplus();await enable('refund');await cap(true,REFUND_ENABLE_KEY);
    const a=(await rows('payment_allocations')).find(x=>x.payment_id===f.p.payment_id)!;
    const full=refundInput(f.p.payment_id,String(a.id),300,f.lot);
    const first=await createRefundApproval(ctx(owner),full);
    // The lot is 300 and 300 is already pending approval: nothing remains for a second approval.
    await rejectedMessage(()=>createRefundApproval(ctx(owner),refundInput(f.p.payment_id,String(a.id),1,f.lot)),'refund credit unavailable');
    // Cancelling the pending approval frees the reservation; approvals up to the remainder then fit.
    await cancelRefundApproval(ctx(owner),{approval_id:first.approval_id,reason:'no longer needed'});
    const v2=refundInput(f.p.payment_id,String(a.id),200,f.lot),v3=refundInput(f.p.payment_id,String(a.id),100,f.lot);
    const second=await createRefundApproval(ctx(owner),v2);
    const third=await createRefundApproval(ctx(owner),v3);
    await rejectedMessage(()=>createRefundApproval(ctx(owner),refundInput(f.p.payment_id,String(a.id),1,f.lot)),'refund credit unavailable');
    // Execution re-checks net of OTHER pendings (never its own reservation): both fit exactly.
    const r3=await recordRefund(ctx(admin),{approval_id:third.approval_id,idempotency_key:v3.idempotency_key});
    expect(r3.refund_id).toBeTruthy();expect(await balance(f.f)).toMatchObject({balance:200});
    const r2=await recordRefund(ctx(admin),{approval_id:second.approval_id,idempotency_key:v2.idempotency_key});
    expect(r2.refund_id).toBeTruthy();expect(await balance(f.f)).toMatchObject({balance:0});
    // Once the lot is consumed, no further approval fits.
    await rejectedMessage(()=>createRefundApproval(ctx(owner),refundInput(f.p.payment_id,String(a.id),1,f.lot)),'refund credit unavailable');
    expect(await issues()).toEqual([]);
  });
  it('D4: two racing approvals for one lot — exactly one commits (commit-time reservation recheck)',async()=>{
    const f=await surplus();await enable('refund');await cap(true,REFUND_ENABLE_KEY);
    const a=(await rows('payment_allocations')).find(x=>x.payment_id===f.p.payment_id)!;
    const before=await balance(f.f);
    const real=env.DB,proxy=Object.create(real) as D1Database;proxy.prepare=real.prepare.bind(real);
    let raced=false;
    proxy.batch=async stmts=>{
      raced=true;
      // The competing approval commits first and reserves the whole 300 lot.
      await createRefundApproval(ctx(owner),refundInput(f.p.payment_id,String(a.id),300,f.lot));
      return real.batch(stmts);
    };
    // The outer approval passed its read-time checks while the lot looked free; its commit-time assert sees the competitor.
    await expect(createRefundApproval(ctx(owner,proxy),refundInput(f.p.payment_id,String(a.id),200,f.lot))).rejects.toMatchObject({code:'conflict'});
    expect(raced).toBe(true);expect(await balance(f.f)).toEqual(before);expect(await issues()).toEqual([]);
  });
  it('payment reversal rolls back every allocation and credit row on late failure, then exact concurrent replay succeeds',async()=>{
    const f=await confirmed(),p=await postedPayment(f.f,f.i,600);await enable('payment_reversal');
    const v=reversalInput(p.payment_id),before=await snapshot();
    await run("CREATE TRIGGER test_phase_d_reversal_fail BEFORE INSERT ON payment_reversal_receipts BEGIN SELECT RAISE(ABORT,'test reversal rollback'); END");
    try{await expect(reversePayment(ctx(owner),v)).rejects.toThrow(/test reversal rollback/);expect(await snapshot()).toEqual(before);}finally{await run('DROP TRIGGER test_phase_d_reversal_fail');}
    const real=env.DB,proxy=Object.create(real) as D1Database;proxy.prepare=real.prepare.bind(real);
    let winner:Awaited<ReturnType<typeof reversePayment>>|undefined,settled:Awaited<ReturnType<typeof snapshot>>|undefined;
    proxy.batch=async stmts=>{winner=await reversePayment(ctx(owner),v);settled=await snapshot();return real.batch(stmts);};
    expect(await reversePayment(ctx(owner,proxy),v)).toEqual(winner);expect(winner).toBeDefined();expect(await snapshot()).toEqual(settled);
    expect(await balance(f.f)).toMatchObject({balance:600});expect(await issues()).toEqual([]);
  });
});

async function rejectedReason(f:()=>Promise<unknown>,message:string,reason:string,code='conflict'){
  const before=await snapshot();await expect(f()).rejects.toMatchObject({code,message,reasonCode:reason});expect(await snapshot()).toEqual(before);
}
async function rejectedMessage(f:()=>Promise<unknown>,message:string,code='conflict'){
  const before=await snapshot();await expect(f()).rejects.toMatchObject({code,message});expect(await snapshot()).toEqual(before);
}
const invoiceAudits=async(id:string,action:string)=>(await rows('audit_log')).filter(a=>a.entity==='invoices'&&a.entity_id===id&&a.action===action);
async function extraPosting(type:'invoice'|'payment',id:string,n:number,historical=false){
  const lines=type==='invoice'?[{account_id:'la_receivable',category_version_id:null,debit:n,credit:0},{account_id:'la_tuition',category_version_id:'fv_tuition_1',debit:0,credit:n}]:[{account_id:'la_cash',category_version_id:null,debit:n,credit:0},{account_id:'la_receivable',category_version_id:null,debit:0,credit:n}];
  const input={source_type:type,source_id:id,posting_kind:'extra_posting',posting_date:'2026-01-15',currency:'USD',reversal_of:null,lines:lines.map(l=>({...l,currency:'USD',reverses_line_id:null}))};
  return historical?historicalDuplicateFixture(env.DB,db=>postJournal(ctx(owner,db),input)):postJournal(ctx(),input);
}
async function legacyTarget(f:Awaited<ReturnType<typeof confirmed>>){
  return (await issueInvoice(ctx(),{family_id:f.f,period_start:'2026-02-01',period_end:'2026-03-01',due_date:'2026-02-05',currency:'USD',subtotal:1001,discount_total:145,total:856,idempotency_key:crypto.randomUUID(),lines:[{subscription_id:f.body.lines[0]!.subscription_id,currency:'USD',amount:1001,discount_amount:145}]})).invoice_id;
}
describe('Phase D mutation coverage — independent fictional fixtures',()=>{
  it('validates all correction amount boundaries and the exact disabled-source and locked-day checks',async()=>{
    for(const v of [0,-1,-0,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,'1'])expect(()=>correctionAmount(v)).toThrow('positive integer minor units required');
    expect(correctionAmount(1)).toBe(1);expect(correctionAmount(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
    await expect(enabledSource(ctx(),'credit_note')).rejects.toMatchObject({code:'conflict',message:'correction ledger source disabled'});
    await enable('credit_note');await enabledSource(ctx(),'credit_note');expect(await openDay(ctx())).toBe('2026-01-15');
    await close();await expect(openDay(ctx())).rejects.toMatchObject({code:'conflict',message:'correction accounting period locked'});
  });
  it('rejects malformed reason settings and rechecks the selected reason at confirmation',async()=>{
    const f=await confirmed(),id=await note(f.i,100),v=noteInput(f.i,100);
    await cap([],CREDIT_REASON_KEY);
    for(const codes of [[],Array.from({length:21},(_,i)=>i===0?'correction':'reason_'+i),['correction','correction'],['correction','Bad-Code'],['correction',12],{correction:true}]){
      await run('UPDATE settings SET value_json=?2 WHERE key=?1',CREDIT_REASON_KEY,JSON.stringify(codes));
      await rejectedMessage(()=>createCreditNote(ctx(admin),v),'invalid credit reason setting');
    }
    await run('UPDATE settings SET value_json=?2 WHERE key=?1',CREDIT_REASON_KEY,JSON.stringify(['other']));
    await rejectedMessage(()=>confirmCreditNote(ctx(),id),'credit note reason unavailable','validation');
    await run('UPDATE settings SET value_json=?2 WHERE key=?1',CREDIT_REASON_KEY,JSON.stringify(['correction']));
    await confirmCreditNote(ctx(),id);expect(await issues()).toEqual([]);
  });
  it('rejects wrong currency, unmanaged or void invoice and distinguishes original versus remaining note limit',async()=>{
    const f=await confirmed(),legacy=await legacyTarget(f);
    // قرار أحمد 4 Dec 2026: اختلاف العملة سبب مستقل (currency_mismatch) مش «السجل مش متاح».
    const wrongCurrency=await createCreditNote(ctx(admin),noteInput(f.i,1,'EGP')).catch(e=>e);
    expect(wrongCurrency).toMatchObject({code:'validation',reasonCode:'currency_mismatch',field:'currency'});
    await rejectedMessage(()=>createCreditNote(ctx(admin),noteInput(legacy,1)),'confirmed invoice unavailable');
    await rejectedMessage(()=>createCreditNote(ctx(admin),noteInput(f.i,857)),'credit note exceeds invoice total','validation');
    const id=await note(f.i,600),pending=await note(f.i,257);await confirmCreditNote(ctx(),id);
    await rejectedMessage(()=>createCreditNote(ctx(admin),noteInput(f.i,257)),'creditable balance exceeded');
    await rejectedMessage(()=>confirmCreditNote(ctx(),pending),'creditable balance exceeded');
    const target=await draft({...f.body,period_start:'2026-03-01',period_end:'2026-04-01',due_date:'2026-03-05'}),invoice=await confirm(target);
    await enable('journal_reversal');await voidConfirmedInvoice(ctx(),correction(target));
    await rejectedMessage(()=>createCreditNote(ctx(admin),noteInput(invoice.invoice_id,1)),'confirmed invoice unavailable');
  });
  it('credit note replays bind reason and creator; cancellation replay is read-only and confirmed notes cannot be cancelled',async()=>{
    const f=await confirmed(),v=noteInput(f.i,100),r=await createCreditNote(ctx(admin),v);
    await rejectedMessage(()=>createCreditNote(ctx(admin),{...v,reason_code:'other'}),'credit note replay differs');
    await rejectedMessage(()=>createCreditNote(ctx(owner),v),'credit note replay differs');
    const cancelled=await cancelCreditNote(ctx(),r.credit_note_id),stable=await snapshot();
    expect(await cancelCreditNote(ctx(),r.credit_note_id)).toEqual(cancelled);expect(await snapshot()).toEqual(stable);
    await rejectedMessage(()=>confirmCreditNote(ctx(),r.credit_note_id),'credit note unavailable');
    const id=await note(f.i,100),posted=await confirmCreditNote(ctx(),id),before=await snapshot();
    expect(await confirmCreditNote(ctx(admin),id)).toEqual(posted);expect(await snapshot()).toEqual(before);
    await rejectedMessage(()=>cancelCreditNote(ctx(),id),'credit note unavailable');
  });
  it('credit note and application refuse a target with duplicate invoice journals before writing',async()=>{
    const f=await surplus(),target=await secondInvoice(f),id=await note(target.i,100);await enable('credit_application');
    await extraPosting('invoice',target.i,856,true);
    await rejectedMessage(()=>confirmCreditNote(ctx(),id),'invoice must reconcile before correction');
    await rejectedMessage(()=>applyCredit(ctx(),applicationInput(f.lot,target.i,100)),'invoice must reconcile before correction');
  });
  // actor split for D8 (creator != confirmer), proposed by engineer and ChatGPT; owners have NOT seen it
  it('surplus requires reconciled cash both before and during commit',async()=>{
    const f=await confirmed('USD',false),p=await pay(f.f,f.i,856),id=await note(f.i,100);await enable('payment');
    await rejectedMessage(()=>confirmCreditNote(ctx(),id),'payment must reconcile before credit');
    await backfillLedgerSource(ctx(),{source_type:'payment',source_id:p.payment_id});
    const real=env.DB,proxy=Object.create(real) as D1Database;proxy.prepare=real.prepare.bind(real);
    let settled:Awaited<ReturnType<typeof snapshot>>|undefined;
    proxy.batch=async stmts=>{await extraPosting('payment',p.payment_id,856,true);settled=await snapshot();return real.batch(stmts);};
    await expect(confirmCreditNote(ctx(owner,proxy),id)).rejects.toMatchObject({code:'conflict'});
    expect(settled).toBeDefined();expect(await snapshot()).toEqual(settled);expect(await readCreditNote(ctx(),id)).toMatchObject({status:'draft'});
  });
  it('rejects surplus on more than twenty contributing payments before attempting any posting',async()=>{
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    const f=await confirmed('USD',false);for(let i=0;i<21;i++)await pay(f.f,f.i,40,'USD',i>0);await enable('payment');
    const id=await note(f.i,20);await rejectedMessage(()=>confirmCreditNote(ctx(),id),'credit payment reconciliation requires bounded review');
  },15000);
  // actor split for D8 (creator != confirmer), proposed by engineer and ChatGPT; owners have NOT seen it
  it('competing surplus notes preserve the credited snapshot even when both amounts fit the remaining cap',async()=>{
    const f=await confirmed();await postedPayment(f.f,f.i,856);
    const a=await note(f.i,100),b=await note(f.i,100),real=env.DB,proxy=Object.create(real) as D1Database;proxy.prepare=real.prepare.bind(real);
    const audits=await invoiceAudits(f.i,'credit_note');let settled:Awaited<ReturnType<typeof snapshot>>|undefined;
    proxy.batch=async stmts=>{await confirmCreditNote(ctx(),a);settled=await snapshot();return real.batch(stmts);};
    await expect(confirmCreditNote(ctx(owner,proxy),b)).rejects.toMatchObject({code:'conflict'});
    expect(settled).toBeDefined();expect(await snapshot()).toEqual(settled);expect(await balance(f.f)).toMatchObject({balance:100});
    await confirmCreditNote(ctx(),b);expect(await balance(f.f)).toMatchObject({balance:200});
    expect(await invoiceAudits(f.i,'credit_note')).toEqual(audits);expect(await issues()).toEqual([]);
  });
  it('credit application rejects another family, non-managed invoice, excess origin balance and excess outstanding separately',async()=>{
    const f=await surplus(),legacy=await legacyTarget(f),other=await fixture('USD','+12125550181'),foreign=(await confirm(await draft(other.body))).invoice_id;
    const target=await draft({...f.body,period_start:'2026-03-01',period_end:'2026-04-01',due_date:'2026-03-05'}),i=(await confirm(target)).invoice_id;await enable('credit_application');
    await rejectedMessage(()=>applyCredit(ctx(),applicationInput(f.lot,foreign,1)),'credit or invoice unavailable');
    await rejectedMessage(()=>applyCredit(ctx(),applicationInput(f.lot,legacy,1)),'credit or invoice unavailable');
    // T-3: العملة مختلفة → field_invalid_format على خانة currency (نص السبب العربي في REASON_TEXT).
    const wrongCurrency=await applyCredit(ctx(),{...applicationInput(f.lot,i,1),currency:'EGP'}).catch(e=>e);
    expect(wrongCurrency).toMatchObject({code:'validation',reasonCode:'currency_mismatch',field:'currency'});
    await rejectedMessage(()=>applyCredit(ctx(),applicationInput(f.lot,i,301)),'credit lot balance exceeded');
    await postedPayment(f.f,i,600);
    await rejectedMessage(()=>applyCredit(ctx(),applicationInput(f.lot,i,257)),'invoice balance exceeded');
    const v=applicationInput(f.lot,i,100),audits=await invoiceAudits(i,'credit_application');await applyCredit(ctx(admin),v);
    expect(await invoiceAudits(i,'credit_application')).toEqual(audits);
    await rejectedMessage(()=>applyCredit(ctx(admin),{...v,invoice_id:f.i}),'credit application replay differs');
    await rejectedMessage(()=>applyCredit(ctx(owner),v),'credit application replay differs');
    await applyCredit(ctx(admin),applicationInput(f.lot,i,156));
    expect(await invoiceAudits(i,'credit_application')).toHaveLength(audits.length+1);
    expect(await readConfirmedInvoicePayments(ctx(),i)).toMatchObject({invoice:{status:'paid'}});
    await rejectedMessage(()=>applyCredit(ctx(),applicationInput(f.lot,i,1)),'paid invoice cannot accept credit application');
  });
  it('financial credit reads reject a closed family instead of returning a zero balance or stale data',async()=>{
    const f=await surplus();await run('UPDATE families SET deleted_at=?2 WHERE id=?1',f.f,at);
    await rejectedMessage(()=>balance(f.f),'family unavailable');
    await rejectedMessage(()=>readCreditOrigin(ctx(),f.lot),'credit origin unavailable');
    await rejectedMessage(()=>readInvoiceCredit(ctx(),f.i),'invoice unavailable');
  });
  it('payment reversal rejects unknown reason, wrong Cairo posting date, unreconciled cash, and different replay facts',async()=>{
    const f=await confirmed('USD',false),p=await pay(f.f,f.i,200),v=reversalInput(p.payment_id);await enable('payment');await enable('payment_reversal');
    await rejectedMessage(()=>reversePayment(ctx(owner),{...v,reason_code:'unknown'}),'explicit reversal mode and reason required','validation');
    await rejectedMessage(()=>reversePayment(ctx(owner),v),'original payment period locked or unavailable');
    await backfillLedgerSource(ctx(),{source_type:'payment',source_id:p.payment_id});
    await run('UPDATE payments SET paid_at=?2 WHERE id=?1',p.payment_id,'2026-01-16T12:00:00.000Z');
    await rejectedMessage(()=>reversePayment(ctx(owner),v),'original payment period locked or unavailable');
    await run('UPDATE payments SET paid_at=?2 WHERE id=?1',p.payment_id,at);
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    const other=await postedPayment(f.f,f.i,200,true),audits=await invoiceAudits(f.i,'payment_reversal');
    const r=await reversePayment(ctx(owner),v);
    expect(await readConfirmedInvoicePayments(ctx(),f.i)).toMatchObject({invoice:{status:'partial'}});
    expect(await readInvoiceCredit(ctx(),f.i)).toMatchObject({outstanding:656});expect(await invoiceAudits(f.i,'payment_reversal')).toEqual(audits);
    await rejectedMessage(()=>reversePayment(ctx(owner),{...v,idempotency_key:crypto.randomUUID()}),'payment reversal replay differs');
    await rejectedMessage(()=>reversePayment(ctx(owner),{...v,reason_code:'other'}),'payment reversal replay differs');
    await rejectedMessage(()=>reversePayment(ctx(owner),{...v,mode:'cash_correction'}),'payment reversal replay differs');
    await extraPosting('payment',other.payment_id,200,true);
    await rejectedMessage(()=>reversePayment(ctx(owner),reversalInput(other.payment_id)),'payment must reconcile before reversal');
    expect(await readPaymentReversal(ctx(),r.payment_reversal_id)).toMatchObject({mode:'to_credit'});
  });
  it('payment reversal blocks a confirmed credit note or application on any affected invoice',async()=>{
    const f=await surplus(),target=await secondInvoice(f);await enable('payment_reversal');await enable('credit_application');
    // قرار 4:56 ص: الرسالة بقت عربية وبتقول السبب والمسار البديل (المعنى نفسه: ممنوع العكس)
    await rejectedMessage(()=>reversePayment(ctx(),reversalInput(f.p.payment_id)),REVERSAL_CREDIT_BLOCK);
    const p=await postedPayment(f.f,target.i,200);await applyCredit(ctx(admin),applicationInput(f.lot,target.i,100));
    await rejectedMessage(()=>reversePayment(ctx(),reversalInput(p.payment_id)),REVERSAL_CREDIT_BLOCK);
  });
  it('payment reversal rejects an actual linked refund before considering any allocation change',async()=>{
    const f=await surplus();await enable('refund');await enable('payment_reversal');await cap(true,REFUND_ENABLE_KEY);
    const a=(await rows('payment_allocations')).find(x=>x.payment_id===f.p.payment_id)!;
    const v=refundInput(f.p.payment_id,String(a.id),100,f.lot),approved=await createRefundApproval(ctx(owner),v);
    await recordRefund(ctx(admin),{approval_id:approved.approval_id,idempotency_key:v.idempotency_key});
    await rejectedMessage(()=>reversePayment(ctx(),reversalInput(f.p.payment_id)),'refunded payment cannot be reversed');
    expect(await balance(f.f)).toMatchObject({balance:200});expect(await issues()).toEqual([]);
  });
  it('bounds reversal of a historical payment with fifty-one allocations even if its cash journal reconciles',async()=>{
    const f=await fixture(),p=ulid(),key=crypto.randomUUID().replace(/-/g,'').repeat(2),db=env.DB;
    await enable('payment');await enable('payment_reversal');
    await run("INSERT INTO payments(id,family_id,kind,amount,currency,paid_at,idempotency_key_hash,request_hash,created_at,updated_at,created_by) VALUES(?1,?2,'payment',51,'USD',?3,?4,?4,?3,?3,'user:u_admin')",p,f.f,at,key);
    // Legacy import fixture: the current payment service itself never accepts >50 allocations.
    for(let batch=0;batch<3;batch++){
      const statements:D1PreparedStatement[]=[];
      for(let j=0;j<17;j++){
        const i=ulid();
        statements.push(db.prepare("INSERT INTO invoices(id,family_id,period_start,period_end,due_date,currency,subtotal,discount_total,total,status,created_at,updated_at,created_by) VALUES(?1,?2,'2026-01-01','2026-02-01','2026-01-05','USD',1,0,1,'open',?3,?3,'user:u_admin')").bind(i,f.f,at));
        statements.push(db.prepare("INSERT INTO payment_allocations(id,payment_id,invoice_id,currency,amount,invoice_status_after,created_at,updated_at,created_by) VALUES(?1,?2,?3,'USD',1,'paid',?4,?4,'user:u_admin')").bind(ulid(),p,i,at));
        statements.push(db.prepare("UPDATE invoices SET status='paid' WHERE id=?1").bind(i));
      }
      await db.batch(statements);
    }
    await backfillLedgerSource(ctx(),{source_type:'payment',source_id:p});
    expect((await rows('payment_allocations')).filter(a=>a.payment_id===p)).toHaveLength(51);
    await rejectedMessage(()=>reversePayment(ctx(owner),reversalInput(p)),'payment allocation facts invalid');
  },15000);
  it('unsealed reversal cannot replay or be read as completed',async()=>{
    const f=await confirmed(),p=await postedPayment(f.f,f.i,200),v=reversalInput(p.payment_id);await enable('payment_reversal');
    const r=await reversePayment(ctx(owner),v),name='billing_payment_reversal_receipts_no_delete',db=env.DB;
    const guard=await db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?1").bind(name).first<{sql:string}>();
    // Simulate a broken historical import; restore the immutable guard in the same batch.
    await db.batch([db.prepare('DROP TRIGGER '+name),db.prepare('DELETE FROM payment_reversal_receipts WHERE id=?1').bind(r.payment_reversal_id),db.prepare(guard!.sql)]);
    await rejectedMessage(()=>reversePayment(ctx(owner),v),'payment reversal incomplete');
    await rejectedMessage(()=>readPaymentReversal(ctx(),r.payment_reversal_id),'payment reversal incomplete');
    expect(await issues()).toContainEqual({source_type:'payment_reversal',source_id:r.payment_reversal_id,issue:'invalid_source'});
  });
});

describe('Accountant Q6: payment with the ledger source OFF',()=>{
  it('is recorded with a warning, raises one daily alert, and a backfilled payment clears the count',async()=>{
    const f=await confirmed('USD',false),p=await pay(f.f,f.i,856);
    expect(p).toMatchObject({payment_id:expect.any(String),ledger_warning:'الدفعة اتسجلت لكن من غير قيد في الدفتر (مصدر الدفعات مقفول). رحّلها قبل قفل الشهر.'});
    const rt=buildRuntime([billingModule,chatterModule]),run=()=>runDaily({...env,APP_ENV:'staging'} as never,rt,new Date('2031-05-01T10:00:00.000Z')),alerts=async()=>(await env.DB.prepare("SELECT COUNT(*) AS n FROM tasks WHERE dedupe_key='payment_without_journal:2031-05-01'").first<{n:number}>())!.n;
    expect((await run()).failed).toEqual([]);expect(await alerts()).toBe(1);
    await run();expect(await alerts()).toBe(1);
    await enable('payment');await backfillLedgerSource(ctx(),{source_type:'payment',source_id:p.payment_id});
    const {PAYMENT_WITHOUT_JOURNAL_SQL}=await import('../src/modules/billing/payment-journal-alert');
    expect((await env.DB.prepare(PAYMENT_WITHOUT_JOURNAL_SQL).first<{n:number}>())!.n).toBe(0);
  });
  it('gives no warning when the payment source is ON',async()=>{
    const f=await confirmed('USD',true),p=await pay(f.f,f.i,856);
    expect(p).not.toHaveProperty('ledger_warning');
  });
});
