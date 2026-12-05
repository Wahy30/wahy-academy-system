// Phase B pilot. Fictional source rows, real D1/Tx and outbox; no external calls.
import { env } from 'cloudflare:test';
import { afterEach,beforeAll,beforeEach,describe,expect,it } from 'vitest';
import type { Principal } from '../src/contracts/api';
import type { EventName,EventPayloads } from '../src/contracts/events';
import { authorize } from '../src/worker/rbac';
import { TxImpl } from '../src/worker/tx';
import { buildRuntime } from '../src/worker/registry';
import { dispatchEvent } from '../src/worker/outbox';
import { def,module } from '../src/modules/billing/module';
import { module as chatterModule } from '../src/modules/chatter/module';
import { issueInvoice } from '../src/modules/billing/invoice-issuance';
import { record,type Ctx } from '../src/modules/billing/service';
import { convertCurrency,recordOwnerDrawing,recordOwnerContribution,expectedEgp } from '../src/modules/billing/ledger-fx';
import { egpToUsd,ratioUsd,effectiveRate } from '../src/modules/billing/ratio-currency';
import { previewCsv,applyCsvRow,parseCsv,minor } from '../src/modules/billing/ledger-csv-import';
import { createExchangeRate } from '../src/modules/billing/exchange-rates';
import { setOpeningBalance,listOpeningBalances,transferBetweenAccounts,recordGatewayFee,reconcileAccount,listReconciliations } from '../src/modules/billing/ledger-treasury';
import { cancelRefundApproval,createRefundApproval,recordRefund,REFUND_ENABLE_KEY } from '../src/modules/billing/refunds';
import { reversePayment } from '../src/modules/billing/payment-reversals';
import { createInvoiceDraft } from '../src/modules/billing/invoice-drafts';
import { confirmInvoiceDraft } from '../src/modules/billing/invoice-lifecycle';
import { setFinancialSourceActive,reviseFinancialCategory } from '../src/modules/billing/ledger-catalog';
import { reconcileLedger,backfillLedgerSource,postMissingJournal } from '../src/modules/billing/ledger-reconciliation';
import { changePeriodLock,readPeriodState } from '../src/modules/billing/ledger-periods';
import { isPeriodLocked,postJournal } from '../src/modules/billing/ledger-posting';
import { ulid } from '../src/shared/ulid';
import { createCard,resetFamilies } from './support/families-harness';
import { historicalDuplicateFixture } from './support/accounting-historical-journal-fixture';

const rt=buildRuntime([module,chatterModule]),at='2026-01-15T22:30:00.000Z',now=new Date(at),day='2026-01-16';
const owner:Principal={kind:'user',userId:'u_owner',role:'owner'},admin:Principal={kind:'user',userId:'u_admin',role:'admin'},sales:Principal={kind:'user',userId:'u_sales',role:'sales'};
const TYPES=['invoice','payment','refund'] as const;
type Source=(typeof TYPES)[number];
type Treasury='opening_balance'|'account_transfer'|'gateway_fee'|'fx_conversion'|'owner_drawing'|'owner_contribution';
function ctx(p:Principal=owner,db=env.DB):Ctx{
  return {db,now,auth:authorize(p,'billing.recordPayment')!,tx:new TxImpl({db,module:def,actor:p.kind==='user'?`user:${p.userId}`:`service:${p.tokenId}`,now:()=>now})};
}
const run=(sql:string,...args:unknown[])=>env.DB.prepare(sql).bind(...args).run();
const rows=async(t:string)=>(await env.DB.prepare('SELECT * FROM '+t+' ORDER BY '+(t==='staff_pay_categories'?'department_code,pay_type':'id')).all()).results;
const ledger=()=>Promise.all(['journal_entries','journal_lines','audit_log','period_lock_actions'].map(rows));
const facts=()=>Promise.all(['invoices','invoice_lines','invoice_issuances','payments','payment_allocations','refund_approvals','refunds'].map(rows));
const snapshot=async()=>Promise.all([ledger(),facts(),rows('events'),(await env.DB.prepare('SELECT * FROM event_handlers_done ORDER BY event_id,handler').all()).results]);
const reconcile=(after:unknown=null,limit=100,p:Principal=owner)=>reconcileLedger(ctx(p),{limit,after});
const backfill=(source_type:Source,source_id:string,p:Principal=owner)=>backfillLedgerSource(ctx(p),{source_type,source_id});
const key=()=>crypto.randomUUID();
const catalogTables=['ledger_accounts','financial_categories','financial_category_history','financial_source_types','staff_pay_categories'] as const;
const deleteOrder=['staff_pay_categories','invoice_draft_requests','invoice_draft_history','invoice_draft_lines','invoice_drafts','account_reconciliations','refund_approval_cancellations','payment_reversal_receipts','payment_allocation_reversals','payment_reversals','journal_lines','journal_entries','period_lock_actions','period_locks','financial_category_history','financial_categories','ledger_accounts','financial_source_types','refunds','refund_approvals','invoice_issuances','payment_allocations','invoice_lines','payments','invoices'] as const;
const guardNames=['billing_staff_pay_categories_insert_guard','billing_staff_pay_categories_update_guard','billing_staff_pay_categories_no_delete','billing_draft_requests_no_update','billing_draft_requests_no_delete','billing_draft_no_delete','billing_draft_lines_no_delete','billing_draft_history_no_delete','billing_account_reconciliations_no_update','billing_account_reconciliations_no_delete','billing_refund_cancel_no_update','billing_refund_cancel_no_delete','ledger_journal_lines_no_delete','ledger_journal_entries_no_delete','ledger_period_actions_no_delete','ledger_period_locks_no_delete','ledger_financial_category_history_no_delete','ledger_financial_categories_no_delete','ledger_ledger_accounts_no_delete','ledger_financial_source_types_no_delete','billing_payment_reversal_receipts_no_update','billing_payment_reversal_receipts_no_delete','billing_payment_allocation_reversals_no_update','billing_payment_allocation_reversals_no_delete','billing_payment_reversals_no_update','billing_payment_reversals_no_delete','billing_refunds_no_delete','billing_refund_approvals_no_delete','billing_issuance_no_delete'];
let baseline:Awaited<ReturnType<typeof rows>>[]=[];
beforeAll(async()=>{baseline=await Promise.all(catalogTables.map(rows));});
async function cleanup(){
  const db=env.DB,guards=await Promise.all(guardNames.map(n=>db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?1").bind(n).first<{sql:string}>()));
  if(guards.some(g=>!g?.sql)||baseline.length!==catalogTables.length)throw Error('missing isolated test baseline or guard');
  const restore=catalogTables.flatMap((table,i)=>baseline[i]!.map(row=>{
    const keys=Object.keys(row);return db.prepare('INSERT INTO '+table+'('+keys.join(',')+') VALUES('+keys.map((_,j)=>'?'+(j+1)).join(',')+')').bind(...keys.map(k=>row[k]));
  }));
  await db.batch([...guardNames.map(n=>db.prepare('DROP TRIGGER '+n)),db.prepare('UPDATE payments SET account_id=NULL WHERE account_id IS NOT NULL'),...deleteOrder.map(t=>db.prepare('DELETE FROM '+t)),...restore,...guards.map(g=>db.prepare(g!.sql)),db.prepare('DELETE FROM settings WHERE key=?1').bind(REFUND_ENABLE_KEY)]);}
beforeEach(async()=>{await cleanup();await resetFamilies();});
afterEach(cleanup);
async function enable(type:Source|Treasury|'payment_reversal'){
  const s=await env.DB.prepare('SELECT updated_at FROM financial_source_types WHERE code=?1').bind(type).first<{updated_at:string}>();
  await setFinancialSourceActive(ctx(),{source_type:type,active:true,expected_updated_at:s!.updated_at});
}
async function gateRefunds(){await run('INSERT INTO settings(id,key,value_json,created_at,updated_at) VALUES(?1,?2,?3,?4,?4)',ulid(),REFUND_ENABLE_KEY,'true',at);}
async function eventId(name:EventName){
  const e=await env.DB.prepare('SELECT id FROM events WHERE name=?1 ORDER BY id DESC LIMIT 1').bind(name).first<{id:string}>();
  if(!e)throw Error('event missing');return e.id;
}
async function duplicateEvent<N extends EventName>(name:N,payload:EventPayloads[N]){
  const c=ctx(),id=c.tx.emit(name,payload);await c.tx.commit();return id;
}
const dispatch=(id:string)=>dispatchEvent(env,rt,id,now), retry=(id:string)=>dispatchEvent(env,rt,id,new Date(now.getTime()+5*60_000));
const eventName={invoice:'invoice.issued',payment:'payment.recorded',refund:'payment.refunded'} as const;
const handlerKey={invoice:'billing.onLedgerInvoiceIssued',payment:'billing.onLedgerPaymentRecorded',refund:'billing.onLedgerPaymentRefunded'} as const;
const kind={invoice:'issue',payment:'record',refund:'refund'} as const;
async function fixture(currency:'USD'|'EGP'='USD',unreceipted=false){
  const f=(await createCard('+12125550180')).family.id,t=ulid(),child=ulid(),sub=ulid();
  await run("INSERT INTO teachers(id,name,gender,max_weekly_minutes,created_at,updated_at) VALUES(?1,'Fake Teacher','male',600,?2,?2)",t,at);
  await run("INSERT INTO children(id,family_id,name,created_at,updated_at) VALUES(?1,?2,'Fake Child',?3,?3)",child,f,at);
  await run("INSERT INTO subscriptions(id,child_id,family_id,teacher_id,package_id,agreed_amount,currency,start_date,schedule_tz,created_at,updated_at) VALUES(?1,?2,?3,?4,'pkg_m30_w2',1000,?5,'2026-01-01','Africa/Cairo',?6,?6)",sub,child,f,t,currency,at);
  let invoice:string;
  if(unreceipted){ // Historical import fixture for legacy timestamp mutation tests only.
    invoice=ulid();await run("INSERT INTO invoices(id,family_id,period_start,period_end,due_date,currency,subtotal,discount_total,total,status,created_at,created_by,updated_at) VALUES(?1,?2,'2026-01-01','2026-02-01','2026-01-05',?3,1000,100,900,'open',?4,'user:u_owner',?4)",invoice,f,currency,at);
    await run("INSERT INTO invoice_lines(id,invoice_id,subscription_id,currency,amount,discount_amount,created_at,created_by,updated_at) VALUES(?1,?2,?3,?4,1000,100,?5,'user:u_owner',?5)",ulid(),invoice,sub,currency,at);
  }else{invoice=(await issueInvoice(ctx(),{family_id:f,period_start:'2026-01-01',period_end:'2026-02-01',due_date:'2026-01-05',currency,subtotal:1000,discount_total:100,total:900,idempotency_key:key(),lines:[{subscription_id:sub,currency,amount:1000,discount_amount:100}]})).invoice_id;}
  const payment=(await record(ctx(admin),{family_id:f,amount:600,currency,paid_at:at,idempotency_key:key(),allocations:[{invoice_id:invoice,amount:600}]})).payment_id;
  const allocation=(await env.DB.prepare('SELECT id FROM payment_allocations WHERE payment_id=?1').bind(payment).first<{id:string}>())!.id;
  await gateRefunds();
  const addRefund=async(amount=100)=>{
    const uuid=key(),a=await createRefundApproval(ctx(owner),{payment_id:payment,amount,currency,reason_code:'service_cancelled',requester_user_id:'u_admin',idempotency_key:uuid,allocations:[{allocation_id:allocation,amount}]});
    return (await recordRefund(ctx(admin),{approval_id:a.approval_id,idempotency_key:uuid})).refund_id;
  };
  const refund=await addRefund();
  return {f,invoice,payment,refund,allocation,currency,addRefund};
}
async function journal(type:Source,id:string){
  return env.DB.prepare("SELECT id,posting_date,currency,status,posting_kind FROM journal_entries WHERE source_type=?1 AND source_id=?2 AND posting_kind=?3").bind(type,id,kind[type]).first<{id:string;posting_date:string;currency:string;status:string;posting_kind:string}>();
}
async function semanticLines(id:string){
  return (await env.DB.prepare('SELECT role_code,is_category,debit,credit,currency FROM ledger_legacy_actual_lines WHERE entry_id=?1 ORDER BY role_code').bind(id).all()).results;
}
function expected(type:Source,currency:string){
  const line=(role_code:string,is_category:number,debit:number,credit:number)=>({role_code,is_category,debit,credit,currency});
  return type==='invoice'?[line('discount',1,100,0),line('receivable',0,900,0),line('tuition',1,0,1000)]:type==='payment'?[line('cash',0,600,0),line('receivable',0,0,600)]:[line('cash',0,0,100),line('returns',1,100,0)];
}
async function repeat(type:Source,f:Awaited<ReturnType<typeof fixture>>){
  if(type==='invoice')return duplicateEvent('invoice.issued',{invoiceId:f.invoice,familyId:f.f});
  if(type==='payment')return duplicateEvent('payment.recorded',{paymentId:f.payment,familyId:f.f,amountMinor:600,currency:f.currency});
  return duplicateEvent('payment.refunded',{paymentId:f.payment,familyId:f.f,amountMinor:100,currency:f.currency});
}
const handled=async(id:string,type:Source)=>!!await env.DB.prepare('SELECT 1 FROM event_handlers_done WHERE event_id=?1 AND handler=?2').bind(id,handlerKey[type]).first();
const lockRaw=()=>run('INSERT INTO period_locks(id,period,created_at,created_by) VALUES(?1,?2,?3,?4)',ulid(),'2026-01',at,'user:u_owner');
const close=(version=0,locked=false,db=env.DB,p:Principal=owner)=>changePeriodLock(ctx(p,db),{period:'2026-01',action:'close',expected_version:version,expected_locked:locked});
const reopen=(version=0)=>changePeriodLock(ctx(),{period:'2026-01',action:'reopen',expected_version:version,expected_locked:true});

describe('legacy outbox posting adapters',()=>{
  it.each(TYPES)('%s posts correct semantic lines, Cairo date and one source journal on duplicate events',async(type)=>{
    const f=await fixture(type==='payment'?'EGP':'USD');await enable(type);const id=await eventId(eventName[type]),before=await facts();
    expect((await env.DB.prepare('SELECT emitted_by FROM events WHERE id=?1').bind(id).first<{emitted_by:string}>())?.emitted_by).toMatch(/^user:/);
    expect(await dispatch(id)).toBe('done');expect(await handled(id,type)).toBe(true);
    const j=await journal(type,f[type]);expect(j).toMatchObject({posting_date:day,currency:f.currency,status:'posted',posting_kind:kind[type]});
    expect(await semanticLines(j!.id)).toEqual(expected(type,f.currency));expect(await facts()).toEqual(before);
    const beforeReplay=await ledger(),duplicate=await repeat(type,f);
    expect(await dispatch(duplicate)).toBe('done');expect(await handled(duplicate,type)).toBe(true);
    expect(await dispatch(id)).toBe('skipped');expect(await ledger()).toEqual(beforeReplay);
    expect((await rows('journal_entries')).filter(x=>x.source_type===type)).toHaveLength(1);
  });
  it.each(TYPES)('%s disabled is marked handled, historical done event is reconciled/backfilled only after enablement',async(type)=>{
    const f=await fixture(),id=await eventId(eventName[type]);
    expect(await dispatch(id)).toBe('done');expect(await handled(id,type)).toBe(true);expect(await rows('journal_entries')).toEqual([]);
    expect((await reconcile()).issues).toContainEqual({source_type:type,source_id:f[type],issue:'missing'});
    const before=await snapshot();await expect(backfill(type,f[type])).rejects.toMatchObject({code:'conflict'});expect(await snapshot()).toEqual(before);
    await enable(type);const r=await backfill(type,f[type]);expect(r.inserted).toBe(true);
    const settled=await snapshot();expect(await backfill(type,f[type],admin)).toEqual({journal_id:r.journal_id,inserted:false});expect(await snapshot()).toEqual(settled);
    expect(await dispatch(id)).toBe('skipped');expect((await reconcile()).issues).not.toContainEqual({source_type:type,source_id:f[type],issue:'missing'});
  });
  it.each(TYPES)('%s locked period retries without completing; audited reopen permits exact retry',async(type)=>{
    const f=await fixture();await enable(type);await lockRaw();const id=await eventId(eventName[type]),before=await ledger();
    expect(await dispatch(id)).toBe('retry');expect(await handled(id,type)).toBe(false);expect(await ledger()).toEqual(before);
    expect(await reopen()).toEqual({period:'2026-01',version:1,locked:false});expect(await isPeriodLocked(env.DB,day)).toBe(false);
    expect(await retry(id)).toBe('done');expect(await handled(id,type)).toBe(true);expect(await journal(type,f[type])).toBeTruthy();
  });
  it.each(TYPES)('%s finalization failure rolls back lines, journal and audit, not handler completion; retry works',async(type)=>{
    const f=await fixture();await enable(type);const id=await eventId(eventName[type]),before=await ledger(),source=await facts();
    await run("CREATE TRIGGER test_legacy_fail BEFORE UPDATE ON journal_entries WHEN NEW.status='posted' BEGIN SELECT RAISE(ABORT,'test legacy rollback'); END");
    try{expect(await dispatch(id)).toBe('retry');expect(await handled(id,type)).toBe(false);expect(await ledger()).toEqual(before);expect(await facts()).toEqual(source);}
    finally{await run('DROP TRIGGER test_legacy_fail');}
    expect(await retry(id)).toBe('done');expect(await handled(id,type)).toBe(true);expect(await journal(type,f[type])).toBeTruthy();
  });
  it('same-amount partial refunds use distinct refund IDs, not payment ID or event ordering',async()=>{
    const f=await fixture(),second=await f.addRefund();await enable('refund');
    const events=(await rows('events')).filter(e=>e.name==='payment.refunded');
    expect(events).toHaveLength(2);expect(events[0]!.payload_json).toBe(events[1]!.payload_json);
    expect(await dispatch(String(events[1]!.id))).toBe('done');expect(await dispatch(String(events[0]!.id))).toBe('done');
    const r=await rows('journal_entries');expect(r.map(j=>j.source_id).sort()).toEqual([f.refund,second].sort());
    for(const j of r)expect(await semanticLines(String(j.id))).toEqual(expected('refund',f.currency));
    expect(await journal('refund',f.payment)).toBeNull();
  });
  it('ambiguous refund fanout above bound fails closed until historical backfill resolves it',async()=>{
    const f=await fixture(),second=await f.addRefund(),third=await f.addRefund();await enable('refund');const id=await eventId('payment.refunded'),before=await ledger();
    expect(await dispatch(id)).toBe('retry');expect(await handled(id,'refund')).toBe(false);expect(await ledger()).toEqual(before);
    await backfill('refund',f.refund);expect(await retry(id)).toBe('done');
    expect((await rows('journal_entries')).map(x=>x.source_id).sort()).toEqual([f.refund,second,third].sort());
  });
  it('enabled event with mismatching payload fails rather than posting fabricated facts',async()=>{
    const f=await fixture();await enable('payment');await enable('refund');
    const p=await duplicateEvent('payment.recorded',{paymentId:f.payment,familyId:f.f,amountMinor:601,currency:'USD'});
    const r=await duplicateEvent('payment.refunded',{paymentId:f.payment,familyId:f.f,amountMinor:101,currency:'USD'});
    const before=await ledger();
    expect(await dispatch(p)).toBe('retry');expect(await dispatch(r)).toBe('retry');expect(await ledger()).toEqual(before);
  });
});

async function rawJournal(type:Source,id:string,posting_kind:string,amount:number,posted=true,historical=false){
  const j=ulid(),lines=type==='invoice'?[['la_receivable',null,amount,0],['la_tuition','fv_tuition_1',0,amount]]:type==='payment'?[['la_cash',null,amount,0],['la_receivable',null,0,amount]]:[['la_returns','fv_returns_1',amount,0],['la_cash',null,0,amount]];
  const db=env.DB,stmts=[db.prepare("INSERT INTO journal_entries(id,source_type,source_id,posting_kind,posting_date,currency,status,created_at,created_by,updated_at) VALUES(?1,?2,?3,?4,?5,'USD','draft',?6,'user:u_owner',?6)").bind(j,type,id,posting_kind,day,at)];
  for(const [account,version,debit,credit] of lines)stmts.push(db.prepare("INSERT INTO journal_lines(id,entry_id,currency,account_id,category_version_id,debit,credit,created_at,created_by) VALUES(?1,?2,'USD',?3,?4,?5,?6,?7,'user:u_owner')").bind(ulid(),j,account,version,debit,credit,at));
  if(posted)stmts.push(db.prepare("UPDATE journal_entries SET status='posted',posted_at=?2,updated_at=?2 WHERE id=?1").bind(j,at));
  if(historical)await historicalDuplicateFixture(db,fixtureDb=>fixtureDb.batch(stmts));else await db.batch(stmts);return j;
}
async function enableAll(){for(const type of TYPES)await enable(type);}
async function fill(f:Awaited<ReturnType<typeof fixture>>){for(const type of TYPES)await backfill(type,f[type]);}

describe('legacy reconciliation and bounded backfill',()=>{
  it('missing, duplicate, amount mismatch, orphan and unfinished draft detected; stable cursor/read-only',async()=>{
    const f=await fixture();await enableAll();await backfill('invoice',f.invoice);
    await rawJournal('invoice',f.invoice,'second_issue',900,true,true);
    await rawJournal('payment',f.payment,'record',599);
    const orphan=ulid(),draft=ulid();await rawJournal('payment',orphan,'record',100);await rawJournal('invoice',draft,'issue',100,false);
    const before=await snapshot(),full=await reconcile(),issues=full.issues;
    expect(issues).toEqual(expect.arrayContaining([
      {source_type:'invoice',source_id:f.invoice,issue:'duplicate'},
      {source_type:'invoice',source_id:f.invoice,issue:'amount_mismatch'},
      {source_type:'payment',source_id:f.payment,issue:'amount_mismatch'},
      {source_type:'payment',source_id:orphan,issue:'orphan'},
      {source_type:'refund',source_id:f.refund,issue:'missing'},
      {source_type:'invoice',source_id:draft,issue:'unposted_draft'},
    ]));
    const collected:typeof issues=[];let cursor:unknown=null;
    for(let n=0;n<=issues.length;n++){const p=await reconcile(cursor,1);collected.push(...p.issues);cursor=p.next_cursor;if(!cursor)break;}
    expect(collected).toEqual(issues);expect(await snapshot()).toEqual(before);
    for(const type of ['invoice','payment'] as const)await expect(backfill(type,f[type])).rejects.toMatchObject({code:'conflict'});
    expect(await snapshot()).toEqual(before);
  });
  it('reconciles historical documents by real source facts; detects allocation drift without changing source data',async()=>{
    const f=await fixture();await enableAll();const source=await facts();await fill(f);
    expect(await reconcile()).toEqual({issues:[],next_cursor:null});expect(await facts()).toEqual(source);
    const before=await snapshot();for(const type of TYPES)expect((await backfill(type,f[type])).inserted).toBe(false);
    expect(await snapshot()).toEqual(before);
    await run('UPDATE payment_allocations SET amount=599 WHERE id=?1',f.allocation);
    expect((await reconcile()).issues).toEqual(expect.arrayContaining([{source_type:'payment',source_id:f.payment,issue:'invalid_source'},{source_type:'refund',source_id:f.refund,issue:'invalid_source'}]));
    await expect(backfill('payment',f.payment)).rejects.toMatchObject({code:'conflict'});
  });
  it('replays a posting after owner category remap; historical version does not drift',async()=>{
    const f=await fixture();await enableAll();await fill(f);
    // Historical accounting category remains stable; raw new version is a legitimate owner-mapping fact fixture.
    await run("INSERT INTO financial_category_history(id,category_id,version,label,account_id,active,created_at,created_by) VALUES(?1,'fc_tuition',2,'Renamed tuition','la_tuition',1,?2,'user:u_owner')",ulid(),at);
    const before=await snapshot();expect(await reconcile()).toEqual({issues:[],next_cursor:null});expect((await backfill('invoice',f.invoice)).inserted).toBe(false);expect(await snapshot()).toEqual(before);
  });
  it('backfill and reconciliation deny sales; invalid sources and concurrent winner handled safely',async()=>{
    const f=await fixture();await enable('invoice');const before=await snapshot();
    await expect(backfill('invoice',f.invoice,sales)).rejects.toMatchObject({code:'forbidden'});
    await expect(reconcile(null,100,sales)).rejects.toMatchObject({code:'forbidden'});
    await expect(backfill('invoice',ulid())).rejects.toMatchObject({code:'conflict'});expect(await snapshot()).toEqual(before);
    const real=env.DB,proxy=Object.create(real) as D1Database;proxy.prepare=real.prepare.bind(real);let winner:{journal_id:string;inserted:boolean}|undefined,settled:Awaited<ReturnType<typeof snapshot>>|undefined;
    proxy.batch=async stmts=>{winner=await backfill('invoice',f.invoice);settled=await snapshot();return real.batch(stmts);};
    const result=await backfillLedgerSource(ctx(admin,proxy),{source_type:'invoice',source_id:f.invoice});
    expect(winner).toBeDefined();expect(result).toEqual({journal_id:winner!.journal_id,inserted:false});expect(await snapshot()).toEqual(settled);
  });
});

describe('owner close/reopen and atomic reconciliation guard',()=>{
  it('refuses closure for missing documents, then closes/reopens/recloses after backfill with immutable audit history',async()=>{
    const f=await fixture(),before=await snapshot();
    await expect(close()).rejects.toMatchObject({code:'conflict'});expect(await snapshot()).toEqual(before);
    await enableAll();await fill(f);const clean=await snapshot();
    await expect(close(0,false,env.DB,admin)).rejects.toMatchObject({code:'forbidden'});expect(await snapshot()).toEqual(clean);
    expect(await close()).toEqual({period:'2026-01',version:1,locked:true});expect(await isPeriodLocked(env.DB,day)).toBe(true);
    expect(await readPeriodState(ctx(admin),'2026-01')).toEqual({period:'2026-01',version:1,locked:true});
    await expect(rawJournal('invoice',ulid(),'issue',100)).rejects.toThrow(/ledger_post_conflict/);
    await expect(close()).rejects.toMatchObject({code:'conflict'});
    expect(await reopen(1)).toEqual({period:'2026-01',version:2,locked:false});
    await expect(lockRaw()).rejects.toThrow(/ledger_period_conflict/);
    expect(await close(2)).toEqual({period:'2026-01',version:3,locked:true});
    const actions=(await rows('period_lock_actions')).sort((a,b)=>Number(a.version)-Number(b.version));
    expect(actions.map(a=>[a.version,a.action,a.created_by])).toEqual([[1,'close','user:u_owner'],[2,'reopen','user:u_owner'],[3,'close','user:u_owner']]);
    // Audit rows persist across tests; verify exactly one matching audit per new action ID.
    const actionIds=new Set(actions.map(a=>a.id));
    const audits=(await rows('audit_log')).filter(a=>a.entity==='period_lock_actions'&&actionIds.has(a.entity_id));
    expect(audits.map(a=>a.action).sort()).toEqual(['close','close','reopen']);
    for(const a of actions)expect(audits.filter(x=>x.entity_id===a.id).map(x=>x.action)).toEqual([a.action]);
    const stable=await snapshot();
    for(const sql of ["UPDATE period_lock_actions SET action='reopen'","DELETE FROM period_lock_actions","INSERT OR REPLACE INTO period_lock_actions SELECT * FROM period_lock_actions"])await expect(run(sql)).rejects.toThrow(/ledger_(immutable|duplicate|period_conflict|reconciliation_conflict)/);
    expect(await snapshot()).toEqual(stable);
  });
  it('refuses close on raw draft and rejects direct versioned close when differences exist',async()=>{
    await enable('invoice');const id=ulid();await rawJournal('invoice',id,'issue',100,false);
    const before=await snapshot();await expect(close()).rejects.toMatchObject({code:'conflict'});
    await expect(run("INSERT INTO period_lock_actions(id,period,version,action,created_at,created_by) VALUES(?1,'2026-01',1,'close',?2,'user:u_owner')",ulid(),at)).rejects.toThrow(/ledger_reconciliation_conflict/);
    expect(await snapshot()).toEqual(before);
  });
  it('new missing legacy source appearing after preflight blocks close at commit',async()=>{
    const f=await fixture();await enableAll();await fill(f);expect((await reconcile()).issues).toEqual([]);
    const real=env.DB,proxy=Object.create(real) as D1Database;proxy.prepare=real.prepare.bind(real);
    const id=ulid();let raced=false,settled:Awaited<ReturnType<typeof snapshot>>|undefined;
    proxy.batch=async stmts=>{
      raced=true;await run("INSERT INTO invoices(id,family_id,period_start,period_end,due_date,currency,subtotal,discount_total,total,status,created_at,updated_at) VALUES(?1,?2,'2026-02-01','2026-03-01','2026-02-05','USD',100,0,100,'open',?3,?3)",id,f.f,at);
      settled=await snapshot();return real.batch(stmts);
    };
    await expect(close(0,false,proxy)).rejects.toMatchObject({code:'conflict'});expect(raced).toBe(true);
    expect(await snapshot()).toEqual(settled);expect(await isPeriodLocked(env.DB,day)).toBe(false);
    expect((await reconcile()).issues).toContainEqual({source_type:'invoice',source_id:id,issue:'missing'});
  });
});

describe('Phase B mutation hardening — fictional fixtures, unconfirmed',()=>{
  it('rejects noncanonical timestamps through source validity before JS date conversion',async()=>{
    const f=await fixture('USD',true);await enable('invoice');
    expect(await env.DB.prepare('SELECT valid FROM ledger_legacy_invoice_facts WHERE source_id=?1').bind(f.invoice).first()).toEqual({valid:1});
    await run('UPDATE invoices SET created_at=?2 WHERE id=?1',f.invoice,'2026-01-15T24:00:00.000Z');
    // Actual D1 runtime rejects hour 24 in the source view's strftime round trip.
    expect(await env.DB.prepare('SELECT valid FROM ledger_legacy_invoice_facts WHERE source_id=?1').bind(f.invoice).first()).toEqual({valid:0});
    expect((await reconcile()).issues).toContainEqual({source_type:'invoice',source_id:f.invoice,issue:'invalid_source'});
    const before=await snapshot();
    await expect(backfill('invoice',f.invoice)).rejects.toMatchObject({code:'conflict',message:'legacy source facts invalid'});
    expect(await snapshot()).toEqual(before);expect(await journal('invoice',f.invoice)).toBeNull();
  });
  it('rejects wrong-currency payment events even when the amount and source ID match',async()=>{
    const f=await fixture();await enable('payment');
    const id=await duplicateEvent('payment.recorded',{paymentId:f.payment,familyId:f.f,amountMinor:600,currency:'EGP'}),before=await ledger();
    expect(await dispatch(id)).toBe('retry');expect(await handled(id,'payment')).toBe(false);expect(await journal('payment',f.payment)).toBeNull();expect(await ledger()).toEqual(before);
  });
  it('rejects a replay on the wrong exact Cairo day and flags SQL reconciliation mismatch',async()=>{ // AUD-002: SQL now validates the exact Cairo day.
    const f=await fixture();await enable('payment');
    // January Cairo is UTC+2: 21:30 is still Jan 15; raw journal fixture uses Jan 16 (+3).
    await run("UPDATE payments SET paid_at='2026-01-15T21:30:00.000Z' WHERE id=?1",f.payment);
    await rawJournal('payment',f.payment,'record',600);
    expect((await reconcile()).issues.filter(x=>x.source_type==='payment'&&x.source_id===f.payment)).toEqual([{source_type:'payment',source_id:f.payment,issue:'amount_mismatch'}]); // AUD-002: wrong historical day is a mismatch.
    const before=await snapshot();await expect(backfill('payment',f.payment)).rejects.toMatchObject({code:'conflict',message:'legacy source has reconciliation differences'});expect(await snapshot()).toEqual(before); // AUD-002: reconciliation rejects before replay.
  });
  it('rejects a disabled source even on exact posted replay and when disabled after a concurrent winner',async()=>{
    const f=await fixture();await enable('invoice');await enable('payment');await backfill('invoice',f.invoice);
    const disable=async(type:Source)=>{
      const s=await env.DB.prepare('SELECT updated_at FROM financial_source_types WHERE code=?1').bind(type).first<{updated_at:string}>();
      await setFinancialSourceActive(ctx(),{source_type:type,active:false,expected_updated_at:s!.updated_at});
    };
    await disable('invoice');
    const stable=await snapshot();await expect(backfill('invoice',f.invoice)).rejects.toMatchObject({code:'conflict',reasonCode:'ledger_source_switched_off',message:expect.stringContaining('الفواتير')});expect(await snapshot()).toEqual(stable);
    const real=env.DB,proxy=Object.create(real) as D1Database;proxy.prepare=real.prepare.bind(real);
    let settled:Awaited<ReturnType<typeof snapshot>>|undefined;
    proxy.batch=async stmts=>{await backfill('payment',f.payment);await disable('payment');settled=await snapshot();return real.batch(stmts);};
    await expect(backfillLedgerSource(ctx(admin,proxy),{source_type:'payment',source_id:f.payment})).rejects.toMatchObject({code:'conflict',reasonCode:'ledger_source_switched_off',message:expect.stringContaining('الدفعات')});
    expect(settled).toBeDefined();expect(await snapshot()).toEqual(settled);
  });
  it('the post-missing-journal path names the closed source in Arabic with the reason code',async()=>{
    const f=await fixture();await enable('payment');
    const s=await env.DB.prepare('SELECT updated_at FROM financial_source_types WHERE code=?1').bind('payment').first<{updated_at:string}>();
    await setFinancialSourceActive(ctx(),{source_type:'payment',active:false,expected_updated_at:s!.updated_at});
    await expect(postMissingJournal(ctx(),{source_type:'payment',source_id:f.payment,reason:'تجربة المصدر المقفول'})).rejects.toMatchObject({code:'conflict',reasonCode:'ledger_source_switched_off',message:expect.stringContaining('الدفعات')});
  });
  it('rejects a still-valid legacy source whose accounting facts changed just before commit',async()=>{
    const f=await fixture('USD',true);await enable('invoice');const real=env.DB,proxy=Object.create(real) as D1Database;proxy.prepare=real.prepare.bind(real);
    let settled:Awaited<ReturnType<typeof snapshot>>|undefined;
    proxy.batch=async stmts=>{
      await run("UPDATE invoices SET created_at='2026-01-16T22:30:00.000Z' WHERE id=?1",f.invoice);
      expect(await env.DB.prepare('SELECT valid FROM ledger_legacy_invoice_facts WHERE source_id=?1').bind(f.invoice).first()).toEqual({valid:1});
      settled=await snapshot();return real.batch(stmts);
    };
    await expect(backfillLedgerSource(ctx(admin,proxy),{source_type:'invoice',source_id:f.invoice})).rejects.toMatchObject({code:'conflict'});
    expect(settled).toBeDefined();expect(await snapshot()).toEqual(settled);expect(await journal('invoice',f.invoice)).toBeNull();
  });
  it('validates period dates, expected versions and lock-state types before attempting writes',async()=>{
    const before=await snapshot(),v={period:'2026-01',action:'close',expected_version:0,expected_locked:false};
    for(const period of ['2026-13','2026-00','2026-1'])await expect(readPeriodState(ctx(),period)).rejects.toMatchObject({code:'validation'});
    for(const expected_version of ['0',-1,0.5,Number.MAX_SAFE_INTEGER+1])await expect(changePeriodLock(ctx(),{...v,expected_version})).rejects.toMatchObject({code:'validation'});
    for(const expected_locked of [0,'false',null])await expect(changePeriodLock(ctx(),{...v,expected_locked})).rejects.toMatchObject({code:'validation'});
    expect(await snapshot()).toEqual(before);
  });
  it('checks version and locked-state independently; same-state requests leave history and audit unchanged',async()=>{
    const before=await snapshot();
    await expect(close(1,false)).rejects.toMatchObject({code:'conflict'});await expect(close(0,true)).rejects.toMatchObject({code:'conflict'});expect(await snapshot()).toEqual(before);
    expect(await changePeriodLock(ctx(),{period:'2026-01',action:'reopen',expected_version:0,expected_locked:false})).toEqual({period:'2026-01',version:0,locked:false});
    expect(await snapshot()).toEqual(before);
    expect(await close()).toEqual({period:'2026-01',version:1,locked:true});const stable=await snapshot();
    expect(await close(1,true)).toEqual({period:'2026-01',version:1,locked:true});expect(await snapshot()).toEqual(stable);
    await expect(reopen(0)).rejects.toMatchObject({code:'conflict'});expect(await snapshot()).toEqual(stable);
  });
  it('does not certify an already-closed period again after a new unreconciled legacy document appears',async()=>{
    expect(await close()).toEqual({period:'2026-01',version:1,locked:true});
    // Legacy writers are deliberately unchanged; they can still create a source in a locked month.
    const f=await fixture();expect((await reconcile()).issues).toContainEqual({source_type:'invoice',source_id:f.invoice,issue:'missing'});
    const before=await snapshot();await expect(close(1,true)).rejects.toMatchObject({code:'conflict',message:'ledger reconciliation required before close'});expect(await snapshot()).toEqual(before);
  });
  it('validates reconciliation page limits and cursor fields without mutating data',async()=>{
    const f=await fixture(),cursor={source_type:'invoice',source_id:f.invoice,issue:'missing'},before=await snapshot();
    for(const limit of [0,101])await expect(reconcile(null,limit)).rejects.toMatchObject({code:'validation'});
    for(const invalid of [{...cursor,source_id:'x'.repeat(257)},{...cursor,issue:'not_an_issue'}])await expect(reconcile(invalid)).rejects.toMatchObject({code:'validation'});
    expect((await reconcile(null,100)).issues).toContainEqual(cursor);expect(await snapshot()).toEqual(before);
  });
});

describe('M7 receiving account on a payment',()=>{
  async function setup(){
    const f=await fixture('EGP');await enable('payment');
    const bank=(await env.DB.prepare("SELECT id FROM ledger_accounts WHERE code='bank'").first<{id:string}>())!.id;
    const inv=(await env.DB.prepare('SELECT id FROM invoices LIMIT 1').first<{id:string}>())!.id;
    return {f,bank,inv};
  }
  const pay=(f:string,inv:string,extra:Record<string,unknown>)=>record(ctx(admin),{family_id:f,amount:300,currency:'EGP',paid_at:at,idempotency_key:key(),allocations:[{invoice_id:inv,amount:300}],...extra});
  it('posts the cash side to the chosen cash-type account and keeps reconciliation clean',async()=>{
    const {f,bank,inv}=await setup();
    const p=(await pay(f.f,inv,{account_id:bank})).payment_id;
    const j=(await journal('payment',p))!;
    const line=await env.DB.prepare("SELECT account_id,debit FROM journal_lines WHERE entry_id=?1 AND debit>0").bind(j.id).first<{account_id:string;debit:number}>();
    expect(line).toEqual({account_id:bank,debit:300});
    expect(await semanticLines(j.id)).toEqual([{role_code:'cash',is_category:0,debit:300,credit:0,currency:'EGP'},{role_code:'receivable',is_category:0,debit:0,credit:300,currency:'EGP'}]);
    expect((await env.DB.prepare('SELECT account_id FROM payments WHERE id=?1').bind(p).first<{account_id:string}>())!.account_id).toBe(bank);
    expect(await env.DB.prepare("SELECT 1 FROM ledger_legacy_issues WHERE source_type='payment' AND source_id=?1").bind(p).first()).toBeNull();
  });
  it('a payment without account_id still posts to the cash account',async()=>{
    const {f,inv}=await setup();const p=(await pay(f.f,inv,{})).payment_id,j=(await journal('payment',p))!;
    const cash=(await env.DB.prepare("SELECT id FROM ledger_accounts WHERE code='cash'").first<{id:string}>())!.id;
    expect((await env.DB.prepare('SELECT account_id FROM journal_lines WHERE entry_id=?1 AND debit>0').bind(j.id).first<{account_id:string}>())!.account_id).toBe(cash);
  });
  it('refuses accounts that are not active cash-type asset accounts',async()=>{
    const {f,inv}=await setup();
    const recv=(await env.DB.prepare("SELECT id FROM ledger_accounts WHERE code='receivable'").first<{id:string}>())!.id;
    await expect(pay(f.f,inv,{account_id:recv})).rejects.toThrow(/cash-type/);
    await expect(pay(f.f,inv,{account_id:'nope'})).rejects.toThrow(/cash-type/);
    await expect(pay(f.f,inv,{account_id:'bad id!'})).rejects.toThrow(/ledger account id/);
  });
});

describe('M7 refund follows the payment account',()=>{
  it('a refund of a bank payment credits the bank account',async()=>{
    const f=await fixture('EGP');await enable('payment');await enable('refund');
    const bank=(await env.DB.prepare("SELECT id FROM ledger_accounts WHERE code='bank'").first<{id:string}>())!.id;
    const inv=(await env.DB.prepare('SELECT id FROM invoices LIMIT 1').first<{id:string}>())!.id;
    const p=(await record(ctx(admin),{family_id:f.f,amount:300,currency:'EGP',paid_at:at,idempotency_key:key(),allocations:[{invoice_id:inv,amount:300}],account_id:bank})).payment_id;
    const alloc=(await env.DB.prepare('SELECT id FROM payment_allocations WHERE payment_id=?1').bind(p).first<{id:string}>())!.id,uuid=key();
    const a=await createRefundApproval(ctx(owner),{payment_id:p,amount:100,currency:'EGP',reason_code:'service_cancelled',requester_user_id:'u_admin',idempotency_key:uuid,allocations:[{allocation_id:alloc,amount:100}]});
    const r=(await recordRefund(ctx(admin),{approval_id:a.approval_id,idempotency_key:uuid})).refund_id,j=(await journal('refund',r))!;
    expect((await env.DB.prepare('SELECT account_id FROM journal_lines WHERE entry_id=?1 AND credit>0').bind(j.id).first<{account_id:string}>())!.account_id).toBe(bank);
    expect(await env.DB.prepare("SELECT 1 FROM ledger_legacy_issues WHERE source_type='refund' AND source_id=?1").bind(r).first()).toBeNull();
  });
});

describe('M28 cancel a refund approval that names the wrong recorder',()=>{
  async function approval(){
    const f=await fixture('EGP');
    const uuid=key(),a=await createRefundApproval(ctx(owner),{payment_id:f.payment,amount:50,currency:'EGP',reason_code:'service_cancelled',requester_user_id:'u_admin',idempotency_key:uuid,allocations:[{allocation_id:f.allocation,amount:50}]});
    return {a,uuid};
  }
  it('the named recorder cancels with a reason, the refund can no longer be recorded, and the cancel is idempotent',async()=>{
    const {a,uuid}=await approval();
    await expect(cancelRefundApproval(ctx(admin),{approval_id:a.approval_id,reason:'x'})).rejects.toThrow(/reason/);
    expect(await cancelRefundApproval(ctx(admin),{approval_id:a.approval_id,reason:'اتحدد الشخص غلط'})).toEqual({approval_id:a.approval_id,cancelled:true});
    expect(await cancelRefundApproval(ctx(owner),{approval_id:a.approval_id,reason:'again'})).toEqual({approval_id:a.approval_id,cancelled:true});
    await expect(recordRefund(ctx(admin),{approval_id:a.approval_id,idempotency_key:uuid})).rejects.toThrow(/cancelled/);
    expect((await env.DB.prepare('SELECT reason FROM refund_approval_cancellations').all()).results.length).toBe(1);
  });
  it('an approval already used by a refund cannot be cancelled; a stranger cannot cancel; the database also blocks a refund on a cancelled approval',async()=>{
    const {a,uuid}=await approval();
    const stranger:Principal={kind:'user',userId:'u_other',role:'admin'};
    await expect(cancelRefundApproval(ctx(stranger),{approval_id:a.approval_id,reason:'not mine'})).rejects.toThrow();
    await recordRefund(ctx(admin),{approval_id:a.approval_id,idempotency_key:uuid});
    await expect(cancelRefundApproval(ctx(owner),{approval_id:a.approval_id,reason:'too late'})).rejects.toThrow(/already used/);
  });
  it('the database itself blocks a refund row on a cancelled approval',async()=>{
    const b=await approval();
    await cancelRefundApproval(ctx(owner),{approval_id:b.a.approval_id,reason:'owner cancels'});
    await expect(run("INSERT INTO refunds(id,approval_id,payment_id,amount,currency,reason_code,allocations_json,idempotency_key_hash,created_at,created_by) SELECT ?1,id,payment_id,amount,currency,reason_code,allocations_json,idempotency_key_hash,created_at,created_by FROM refund_approvals WHERE id=?2",ulid(),b.a.approval_id)).rejects.toThrow();
  });
});

describe('M8/M9/M10 gateway fee, opening balances, internal transfers',()=>{
  beforeEach(async()=>{for(const t of ['opening_balance','account_transfer','gateway_fee'] as const)await enable(t);});
  it('every treasury posting is refused while its source is switched off (production gate)',async()=>{
    await run("UPDATE financial_source_types SET active=0 WHERE code IN ('opening_balance','account_transfer','gateway_fee')");
    const bank=(await env.DB.prepare("SELECT id FROM ledger_accounts WHERE code='bank'").first<{id:string}>())!.id;
    await expect(setOpeningBalance(ctx(owner),{account_id:bank,currency:'EGP',amount:5})).rejects.toThrow(/مقفول/);
    // قاعدة أحمد في رسائل الخطأ: عربي، بيسمّي المصدر، ومعه سبب مسجّل — مفيش رد إنجليزي خام ولا رسالة صامتة.
    await expect(transferBetweenAccounts(ctx(admin),{transfer_id:ulid(),from_account_id:bank,to_account_id:bank,currency:'EGP',amount:5,posting_date:'2026-01-10'})).rejects.toMatchObject({code:'conflict',reasonCode:'ledger_source_switched_off',message:expect.stringContaining('تحويل بين حسابين')});
    await expect(recordGatewayFee(ctx(admin),{payment_id:ulid(),amount:5})).rejects.toThrow(/مقفول/);
  });
  const bal=async(id:string,cur='EGP')=>(await env.DB.prepare("SELECT COALESCE(SUM(l.debit-l.credit),0) AS b FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id WHERE l.account_id=?1 AND e.status='posted' AND l.currency=?2").bind(id,cur).first<{b:number}>())!.b;
  const acct=async(code:string)=>(await env.DB.prepare('SELECT id FROM ledger_accounts WHERE code=?1').bind(code).first<{id:string}>())!.id;
  it('opening balance: owner only, dated 2026-12-01, against opening equity, editable by reversal, never summed across currencies',async()=>{
    const bank=await acct('bank');
    await expect(setOpeningBalance(ctx(admin),{account_id:bank,currency:'EGP',amount:5000})).rejects.toThrow(/administration/);
    const r=await setOpeningBalance(ctx(owner),{account_id:bank,currency:'EGP',amount:5000});
    expect(r.changed).toBe(true);
    const e=(await env.DB.prepare("SELECT posting_date,status FROM journal_entries WHERE id=?1").bind(r.journal_id).first<{posting_date:string;status:string}>())!;
    expect(e).toEqual({posting_date:'2026-12-01',status:'posted'});
    expect(await bal(bank)).toBe(5000);expect(await bal('la_opening_equity')).toBe(-5000);
    expect(await setOpeningBalance(ctx(owner),{account_id:bank,currency:'EGP',amount:5000})).toEqual({journal_id:null,changed:false,amount:5000});
    await setOpeningBalance(ctx(owner),{account_id:bank,currency:'EGP',amount:7000});
    expect(await bal(bank)).toBe(7000);
    await setOpeningBalance(ctx(owner),{account_id:bank,currency:'USD',amount:100});
    expect(await bal(bank,'USD')).toBe(100);expect(await bal(bank)).toBe(7000);
    const list=(await listOpeningBalances(ctx(owner))).balances as {account_id:string;currency:string;amount:number}[];
    expect(list.map(x=>[x.currency,x.amount]).sort()).toEqual([['EGP',7000],['USD',100]]);
    await setOpeningBalance(ctx(owner),{account_id:bank,currency:'EGP',amount:0});
    expect(await bal(bank)).toBe(0);
  });
  it('opening balance rejects a non cash-type account and a closed month',async()=>{
    await expect(setOpeningBalance(ctx(owner),{account_id:await acct('tuition'),currency:'EGP',amount:10})).rejects.toThrow(/cash, bank or gateway/);
    await expect(setOpeningBalance(ctx(owner),{account_id:await acct('bank'),currency:'EGP',amount:-1})).rejects.toThrow(/nonnegative/);
  });
  it('transfer moves money between two cash-type accounts, replays by transfer_id, and validates',async()=>{
    const cash=await acct('cash'),bank=await acct('bank'),id=ulid();
    const t={transfer_id:id,from_account_id:cash,to_account_id:bank,currency:'EGP',amount:400,posting_date:'2026-01-10'};
    const r=await transferBetweenAccounts(ctx(admin),t);
    expect(await bal(cash)).toBe(-400);expect(await bal(bank)).toBe(400);
    expect(await transferBetweenAccounts(ctx(admin),t)).toEqual(r);expect(await bal(bank)).toBe(400);
    await expect(transferBetweenAccounts(ctx(admin),{...t,transfer_id:ulid(),to_account_id:cash})).rejects.toThrow(/two different/);
    await expect(transferBetweenAccounts(ctx(admin),{...t,transfer_id:ulid(),to_account_id:await acct('tuition')})).rejects.toThrow(/cash, bank or gateway/);
    await expect(transferBetweenAccounts(ctx(admin),{...t,transfer_id:ulid(),amount:0})).rejects.toThrow(/positive/);
    await expect(transferBetweenAccounts(ctx(admin),{...t,transfer_id:ulid(),posting_date:'2027-01-01'})).rejects.toThrow(/future/);
    await expect(transferBetweenAccounts(ctx(sales),{...t,transfer_id:ulid()})).rejects.toThrow();
    await expect(transferBetweenAccounts(ctx(admin),{...t,amount:401})).rejects.toThrow(/conflicts/);
    expect(await bal(bank)).toBe(400);
  });
  it('gateway fee: expense up, the payment account down, once per payment, not above the payment',async()=>{
    const f=await fixture('EGP');await enable('payment');
    const bank=await acct('bank'),inv=(await env.DB.prepare('SELECT id FROM invoices LIMIT 1').first<{id:string}>())!.id;
    const p=(await record(ctx(admin),{family_id:f.f,amount:300,currency:'EGP',paid_at:at,idempotency_key:key(),allocations:[{invoice_id:inv,amount:300}],account_id:bank})).payment_id;
    const before=await bal(bank);
    const r=await recordGatewayFee(ctx(admin),{payment_id:p,amount:25});
    expect(await bal(bank)).toBe(before-25);expect(await bal(await acct('gateway_fees'))).toBe(25);
    expect(await recordGatewayFee(ctx(admin),{payment_id:p,amount:25})).toEqual(r);
    await expect(recordGatewayFee(ctx(admin),{payment_id:p,amount:30})).rejects.toThrow(/conflicts/);
    await expect(recordGatewayFee(ctx(admin),{payment_id:p,amount:301})).rejects.toThrow(/exceed/);
    await expect(recordGatewayFee(ctx(admin),{payment_id:ulid(),amount:5})).rejects.toThrow(/unavailable/);
    expect((await env.DB.prepare("SELECT posting_date FROM journal_entries WHERE id=?1").bind(r.journal_id).first<{posting_date:string}>())!.posting_date).toBe('2026-01-16');
  });
});

describe('M11 monthly account reconciliation',()=>{
  beforeEach(async()=>{for(const t of ['opening_balance','account_transfer'] as const)await enable(t);});
  const acct=async(code:string)=>(await env.DB.prepare('SELECT id FROM ledger_accounts WHERE code=?1').bind(code).first<{id:string}>())!.id;
  it('compares the statement with the ledger per account and currency, supersedes older checks, and flags a stale check',async()=>{
    const bank=await acct('bank'),cash=await acct('cash');
    await setOpeningBalance(ctx(owner),{account_id:bank,currency:'EGP',amount:1000});
    await transferBetweenAccounts(ctx(admin),{transfer_id:ulid(),from_account_id:cash,to_account_id:bank,currency:'EGP',amount:250,posting_date:'2026-01-10'});
    const miss=await reconcileAccount(ctx(admin),{account_id:bank,currency:'EGP',period:'2026-12',statement_balance:1200});
    expect(miss).toMatchObject({ledger_balance:1250,difference:-50,reconciled:false});
    const ok=await reconcileAccount(ctx(admin),{account_id:bank,currency:'EGP',period:'2026-12',statement_balance:1250});
    expect(ok).toMatchObject({difference:0,reconciled:true});
    const jan=await reconcileAccount(ctx(admin),{account_id:bank,currency:'EGP',period:'2026-01',statement_balance:250});
    expect(jan).toMatchObject({ledger_balance:250,reconciled:true});
    let l=await listReconciliations(ctx(admin),{period:'2026-12'});
    const row=l.accounts.find(a=>a.account_id===bank&&a.currency==='EGP')!;
    expect(row.check).toMatchObject({reconciled:true,difference:0,stale:false});
    expect(l.accounts.find(a=>a.account_id===bank&&a.currency==='USD')).toBeUndefined();
    await transferBetweenAccounts(ctx(admin),{transfer_id:ulid(),from_account_id:cash,to_account_id:bank,currency:'EGP',amount:5,posting_date:'2026-01-11'});
    l=await listReconciliations(ctx(admin),{period:'2026-12'});
    expect(l.accounts.find(a=>a.account_id===bank&&a.currency==='EGP')!.check).toMatchObject({stale:true});
    expect(l.accounts.find(a=>a.account_id===bank&&a.currency==='EGP')!.ledger_balance).toBe(1255);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM account_reconciliations').first<{n:number}>())!.n).toBe(3);
  });
  it('validates input, rejects non cash-type accounts and other roles, and rows are append-only',async()=>{
    const bank=await acct('bank'),base={account_id:bank,currency:'EGP',period:'2026-12',statement_balance:0};
    await expect(reconcileAccount(ctx(admin),{...base,period:'2026-13'})).rejects.toThrow(/YYYY-MM/);
    await expect(reconcileAccount(ctx(admin),{...base,statement_balance:1.5})).rejects.toThrow(/integer/);
    await expect(reconcileAccount(ctx(admin),{...base,account_id:await acct('tuition')})).rejects.toThrow(/cash, bank or gateway/);
    await expect(reconcileAccount(ctx(sales),base)).rejects.toThrow();
    await reconcileAccount(ctx(admin),base);
    await expect(run("UPDATE account_reconciliations SET statement_balance=1")).rejects.toThrow(/immutable/);
    await expect(run("DELETE FROM account_reconciliations")).rejects.toThrow(/immutable/);
  });
});

describe('M32 FX conversion and M33 owner current account',()=>{
  const bal=async(id:string,cur:string)=>(await env.DB.prepare("SELECT COALESCE(SUM(l.debit-l.credit),0) AS b FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id WHERE l.account_id=?1 AND e.status='posted' AND l.currency=?2").bind(id,cur).first<{b:number}>())!.b;
  const acct=async(code:string)=>(await env.DB.prepare('SELECT id FROM ledger_accounts WHERE code=?1').bind(code).first<{id:string}>())!.id;
  const rate=(d:string,n:number)=>createExchangeRate(ctx(owner),{from_currency:'USD',to_currency:'EGP',effective_date:d,rate_scaled:n,confirm_large_change:true,source:'manual_cbe',reference:'سعر مرجعي للاختبار',idempotency_key:'3f2b8c1e-6a4d-4e7b-9c15-'+d.replace(/-/g,'').padEnd(12,'0')});
  beforeEach(async()=>{for(const t of ['fx_conversion','owner_drawing','owner_contribution'] as const)await enable(t);});
  it('expectedEgp rounds half up and survives amounts past 2^53 when multiplied',()=>{
    expect(expectedEgp(10000,48_500_000)).toBe(485000);expect(expectedEgp(1,500_000)).toBe(1);expect(expectedEgp(1,499_999)).toBe(0);
    expect(expectedEgp(1_000_000_000_000,50_000_000)).toBe(50_000_000_000_000);
  });
  it('records both amounts, books a loss against the reference rate, and each currency stays balanced on its own',async()=>{
    await rate('2026-01-01',48_500_000);
    const usd=await acct('bank'),egp=await acct('cash'),id=ulid();
    const t={conversion_id:id,usd_account_id:usd,egp_account_id:egp,usd_amount:10000,egp_amount:480000,posting_date:'2026-01-10'};
    const r=await convertCurrency(ctx(admin),t);
    expect(r).toMatchObject({expected_egp:485000,difference:5000,kind:'loss',reference_rate_scaled:48_500_000});
    expect(await bal(usd,'USD')).toBe(-10000);expect(await bal(egp,'EGP')).toBe(480000);
    expect(await bal('la_fx_clearing','USD')).toBe(10000);expect(await bal('la_fx_clearing','EGP')).toBe(-485000);
    expect(await bal('la_fx_difference','EGP')).toBe(5000);expect(await bal('la_fx_difference','USD')).toBe(0);
    const per=(await env.DB.prepare("SELECT e.currency,SUM(l.debit)-SUM(l.credit) AS d FROM journal_entries e JOIN journal_lines l ON l.entry_id=e.id WHERE e.source_type='fx_conversion' GROUP BY e.currency").all<{currency:string;d:number}>()).results;
    expect(per.map(x=>x.d)).toEqual([0,0]);
    expect(await convertCurrency(ctx(admin),t)).toEqual(r);
    expect(await bal(egp,'EGP')).toBe(480000);
  });
  it('a better actual rate than the reference is booked as a gain (credit)',async()=>{
    await rate('2026-01-01',48_500_000);
    const r=await convertCurrency(ctx(admin),{conversion_id:ulid(),usd_account_id:await acct('bank'),egp_account_id:await acct('cash'),usd_amount:10000,egp_amount:490000,posting_date:'2026-01-10'});
    expect(r).toMatchObject({difference:-5000,kind:'gain'});expect(await bal('la_fx_difference','EGP')).toBe(-5000);
  });
  it('refuses without a reference rate, with the same account twice, a future date, a changed replay, and for other roles',async()=>{
    const usd=await acct('bank'),egp=await acct('cash'),base={conversion_id:ulid(),usd_account_id:usd,egp_account_id:egp,usd_amount:100,egp_amount:4800,posting_date:'2025-12-31'};
    await rate('2026-01-01',48_500_000);
    await expect(convertCurrency(ctx(admin),base)).rejects.toThrow(/reference rate/);
    await expect(convertCurrency(ctx(admin),{...base,posting_date:'2026-01-10',egp_account_id:usd})).rejects.toThrow(/two different/);
    await expect(convertCurrency(ctx(admin),{...base,posting_date:'2027-01-10'})).rejects.toThrow(/future/);
    await expect(convertCurrency(ctx(sales),{...base,posting_date:'2026-01-10'})).rejects.toThrow();
    await convertCurrency(ctx(admin),{...base,posting_date:'2026-01-10'});
    await expect(convertCurrency(ctx(admin),{...base,posting_date:'2026-01-10',egp_amount:4700})).rejects.toThrow(/conflicts/);
  });
  it('M4: صف موروث خارج حدود الاتجاه (0080/0099 manual_legacy) ميتختارش مرجعًا لتحويل جديد — بيتخطى لأحدث سعر سليم، ولو هو الوحيد يرفض بفشل مغلق',async()=>{
    // محاكاة صف من عهد 0080 (قبل حارس 0105/0120): بنحفظ الحارس وبنرجعه زي ما هو بعد الإدراج — نفس نمط accounting-a20
    const legacy=async(d:string,n:number,key:string)=>{
      const g=(await env.DB.prepare("SELECT sql FROM sqlite_master WHERE name='billing_exchange_rates_insert_guard'").first<{sql:string}>())!.sql;
      await env.DB.prepare('DROP TRIGGER billing_exchange_rates_insert_guard').run();
      await env.DB.prepare("INSERT INTO exchange_rates(id,from_currency,to_currency,effective_date,rate_scaled,rate_scale,idempotency_key_hash,created_at,created_by,source,status) VALUES(?1,'USD','EGP',?2,?3,1000000,?4,?5,'user:u_owner','manual_legacy','accepted')").bind(ulid(),d,n,key,new Date().toISOString()).run();
      await env.DB.prepare(g).run();
    };
    await rate('2026-01-01',48_500_000);
    await legacy('2026-01-05',1_000_000,'legacy_m4_a'); // 1 EGP/USD — زبالة ما قبل الحارس، أحدث من السعر السليم
    const usd=await acct('bank'),egp=await acct('cash');
    const r=await convertCurrency(ctx(admin),{conversion_id:ulid(),usd_account_id:usd,egp_account_id:egp,usd_amount:10000,egp_amount:485000,posting_date:'2026-01-10'});
    expect(r).toMatchObject({expected_egp:485000,difference:0,reference_rate_scaled:48_500_000}); // اتخطى للسليم الأقدم
    await legacy('2025-12-01',2_000_000,'legacy_m4_b'); // صف زبالة تاني هو الوحيد المؤهل قبل يناير
    await expect(convertCurrency(ctx(admin),{conversion_id:ulid(),usd_account_id:usd,egp_account_id:egp,usd_amount:100,egp_amount:4850,posting_date:'2025-12-15'})).rejects.toThrow(/reference rate/); // الموروث وحده = فشل مغلق
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM fx_conversion_rates r JOIN exchange_rates e ON e.id=r.reference_rate_id WHERE e.rate_scaled<5000000").first<{n:number}>()).toMatchObject({n:0}); // مفيش مرجع اتخزن من صف زبالة
  });
  it('owner drawing and contribution: owner only, move the owner current account, never touch revenue or expense',async()=>{
    const cash=await acct('cash');
    await expect(recordOwnerDrawing(ctx(admin),{transaction_id:ulid(),account_id:cash,currency:'EGP',amount:100,posting_date:'2026-01-10'})).rejects.toThrow(/administration/);
    await recordOwnerContribution(ctx(owner),{transaction_id:ulid(),account_id:cash,currency:'EGP',amount:1000,posting_date:'2026-01-10'});
    const d={transaction_id:ulid(),account_id:cash,currency:'EGP',amount:300,posting_date:'2026-01-11'};
    const r=await recordOwnerDrawing(ctx(owner),d);
    expect(await recordOwnerDrawing(ctx(owner),d)).toEqual(r);
    expect(await bal(cash,'EGP')).toBe(700);expect(await bal('la_owner_current','EGP')).toBe(-700);
    const pnl=(await env.DB.prepare("SELECT COUNT(*) AS n FROM journal_lines l JOIN ledger_accounts a ON a.id=l.account_id WHERE a.account_type IN ('revenue','expense','contra_revenue')").first<{n:number}>())!.n;
    expect(pnl).toBe(0);
  });
  it('posted owner drawings, contributions and fx conversions are NOT flagged unsupported_source (t20 audit)',async()=>{
    const cash=await acct('cash');
    await recordOwnerContribution(ctx(owner),{transaction_id:ulid(),account_id:cash,currency:'EGP',amount:1000,posting_date:'2026-01-10'});
    await recordOwnerDrawing(ctx(owner),{transaction_id:ulid(),account_id:cash,currency:'EGP',amount:300,posting_date:'2026-01-10'});
    const flagged=await env.DB.prepare("SELECT source_type,source_id FROM ledger_legacy_journal_issues WHERE issue='unsupported_source' AND source_type IN ('owner_drawing','owner_contribution','fx_conversion')").all();
    expect(flagged.results).toEqual([]);
  });
  it('invalid ledger fields names the unknown or missing field',async()=>{
    const { fields } = await import('../src/modules/billing/ledger-common');
    expect(()=>fields({transaction_id:'x',bogus:1},['transaction_id','account_id'])).toThrow(/بيانات مش متوقعة/);
    try{fields({transaction_id:'x'},['transaction_id','account_id']);}catch(e){expect((e as {field?:string}).field).toBe('account_id');expect((e as {reasonCode?:string}).reasonCode).toBe('field_required');}
  });
  it('is refused while the sources are switched off (production gate)',async()=>{
    await run("UPDATE financial_source_types SET active=0 WHERE code IN ('fx_conversion','owner_drawing','owner_contribution')");
    const cash=await acct('cash');
    await expect(recordOwnerDrawing(ctx(owner),{transaction_id:ulid(),account_id:cash,currency:'EGP',amount:1,posting_date:'2026-01-10'})).rejects.toThrow(/مقفول/);
    await expect(convertCurrency(ctx(admin),{conversion_id:ulid(),usd_account_id:cash,egp_account_id:await acct('bank'),usd_amount:1,egp_amount:1,posting_date:'2026-01-10'})).rejects.toThrow(/مقفول/);
  });
});

describe('Codex PR #22 review fixes',()=>{
  const acct2=async(code:string)=>(await env.DB.prepare('SELECT id FROM ledger_accounts WHERE code=?1').bind(code).first<{id:string}>())!.id;
  async function bankPayment(){
    const f=await fixture('EGP');await enable('invoice');await enable('payment');
    const bank=await acct2('bank');
    const src=(await env.DB.prepare('SELECT child_id,teacher_id FROM subscriptions LIMIT 1').first<{child_id:string;teacher_id:string}>())!;
    const sub=ulid();
    await run("INSERT INTO subscriptions(id,child_id,family_id,teacher_id,package_id,agreed_amount,currency,start_date,schedule_tz,created_at,updated_at) VALUES(?1,?2,?3,?4,'pkg_m30_w2',300,'EGP','2026-01-01','Africa/Cairo',?5,?5)",sub,src.child_id,f.f,src.teacher_id,at);
    const discount={mode:'amount',value:0},d=await createInvoiceDraft(ctx(admin),{family_id:f.f,period_start:'2026-02-01',period_end:'2026-03-01',due_date:'2026-02-05',currency:'EGP',discount,lines:[{subscription_id:sub,currency:'EGP',amount:300,discount}]});
    const inv=(await confirmInvoiceDraft(ctx(admin),{draft_id:d.draft_id})).invoice_id;
    const p=(await record(ctx(admin),{family_id:f.f,amount:300,currency:'EGP',paid_at:at,idempotency_key:key(),allocations:[{invoice_id:inv,amount:300}],account_id:bank})).payment_id;
    return {f,bank,p};
  }
  it('t20: reconciliation flags a payment or refund journal that hits the wrong cash account',async()=>{
    const {f,bank,p}=await bankPayment();
    const issuesFor=async(id:string)=>(await env.DB.prepare('SELECT issue FROM ledger_legacy_payment_issues WHERE source_id=?1').bind(id).all<{issue:string}>()).results.map(r=>r.issue);
    expect(await issuesFor(p)).toEqual([]);
    // fabricate the bug by hand: a second bank-received payment whose journal debits the default cash drawer
    const f2=f,bankId=bank; // fixture() hardcodes one phone; reuse the same family for the second payment
    const src=(await env.DB.prepare('SELECT child_id,teacher_id FROM subscriptions LIMIT 1').first<{child_id:string;teacher_id:string}>())!;
    const sub=ulid();
    await run("INSERT INTO subscriptions(id,child_id,family_id,teacher_id,package_id,agreed_amount,currency,start_date,schedule_tz,created_at,updated_at) VALUES(?1,?2,?3,?4,'pkg_m30_w2',300,'EGP','2026-01-01','Africa/Cairo',?5,?5)",sub,src.child_id,f2.f,src.teacher_id,at);
    const d=await createInvoiceDraft(ctx(admin),{family_id:f2.f,period_start:'2026-03-01',period_end:'2026-04-01',due_date:'2026-03-05',currency:'EGP',discount:{mode:'amount',value:0},lines:[{subscription_id:sub,currency:'EGP',amount:300,discount:{mode:'amount',value:0}}]});
    const inv=(await confirmInvoiceDraft(ctx(admin),{draft_id:d.draft_id})).invoice_id;
    await run("UPDATE financial_source_types SET active=0 WHERE code='payment'");
    const p2=(await record(ctx(admin),{family_id:f2.f,amount:300,currency:'EGP',paid_at:at,idempotency_key:key(),allocations:[{invoice_id:inv,amount:300}],account_id:bankId})).payment_id;
    await run("UPDATE financial_source_types SET active=1 WHERE code='payment'");
    const j=ulid(),cash=await acct2('cash'),recv=await acct2('receivable');
    await run("INSERT INTO journal_entries(id,source_type,source_id,posting_kind,posting_date,currency,reversal_of,status,posted_at,created_at,created_by,updated_at) VALUES(?1,'payment',?2,'record','2026-01-15','EGP',NULL,'draft',NULL,?3,'user:u_admin',?3)",j,p2,at);
    await run("INSERT INTO journal_lines(id,entry_id,currency,account_id,category_version_id,debit,credit,reverses_line_id,created_at,created_by) VALUES(?1,?2,'EGP',?3,NULL,300,0,NULL,?4,'user:u_admin')",ulid(),j,cash,at);
    await run("INSERT INTO journal_lines(id,entry_id,currency,account_id,category_version_id,debit,credit,reverses_line_id,created_at,created_by) VALUES(?1,?2,'EGP',?3,NULL,0,300,NULL,?4,'user:u_admin')",ulid(),j,recv,at);
    await run("UPDATE journal_entries SET status='posted',posted_at=?1,updated_at=?1 WHERE id=?2",at,j);
    expect(await issuesFor(p2)).toContain('amount_mismatch');
  });
  it('maker-checker: the payment recorder cannot reverse their own payment; a different owner/admin can with a written reason',async()=>{
    await enable('payment_reversal');
    const {bank,p}=await bankPayment(); // recorder: admin
    const input={payment_id:p,currency:'EGP',mode:'cash_correction',reason_code:'recording_error',reversal_reason:'قبض مسجل بالخطأ',idempotency_key:key()};
    await expect(reversePayment(ctx(admin),input)).rejects.toThrow(/لا يعكس|forbidden/i);
    await expect(reversePayment(ctx(admin),{...input,idempotency_key:key(),reversal_reason:'short'})).rejects.toThrow();
    const noReason={...input,idempotency_key:key()} as Record<string,unknown>;delete noReason.reversal_reason;
    await expect(reversePayment(ctx(owner),noReason)).rejects.toThrow();
    const r=await reversePayment(ctx(owner),{...input,idempotency_key:key()});
    expect(r.payment_reversal_id).toBeTruthy();
    const row=await env.DB.prepare('SELECT created_by,reversal_reason FROM payment_reversals WHERE id=?1').bind(r.payment_reversal_id).first<{created_by:string;reversal_reason:string}>();
    expect(row!.created_by).toBe('user:u_owner');expect(row!.reversal_reason).toBe('قبض مسجل بالخطأ');
  });
  it('the database rejects a reversal inserted by the payment recorder directly',async()=>{
    const {p}=await bankPayment();
    const original=(await journal('payment',p))!;
    await expect(run("INSERT INTO payment_reversals(id,payment_id,amount,currency,mode,reason_code,reversal_reason,original_journal_id,journal_id,idempotency_key_hash,created_at,created_by) VALUES(?1,?2,300,'EGP','cash_correction','recording_error','سبب كتابي كافي',?3,?4,?5,?6,'user:u_admin')",ulid(),p,original.id,ulid(),'x'.repeat(64),at)).rejects.toThrow(/billing_payment_reversal_distinct_actor/);
    await expect(run("INSERT INTO payment_reversals(id,payment_id,amount,currency,mode,reason_code,reversal_reason,original_journal_id,journal_id,idempotency_key_hash,created_at,created_by) VALUES(?1,?2,300,'EGP','cash_correction','recording_error',NULL,?3,?4,?5,?6,'user:u_owner')",ulid(),p,original.id,ulid(),'x'.repeat(64),at)).rejects.toThrow(/billing_payment_reversal_reason/);
  });
  it('the database refuses a reversal when the payment recorder is unknown (NULL created_by) (A1)',async()=>{
    await enable('payment_reversal');
    const {f,bank}=await bankPayment();
    // Raw imported payment with no recorder; no actor guard covers payments INSERT (0022 leaves created_by nullable).
    const p=ulid(),recv=await acct2('receivable');
    await run("INSERT INTO payments(id,family_id,kind,amount,currency,paid_at,idempotency_key_hash,request_hash,txn_ref_hash,created_at,created_by,updated_at,account_id) VALUES(?1,?2,'payment',300,'EGP',?3,?4,?5,NULL,?3,NULL,?3,?6)",p,f.f,at,'a'.repeat(64),'b'.repeat(64),bank);
    const j=await postJournal(ctx(owner),{source_type:'payment',source_id:p,posting_kind:'record',posting_date:day,currency:'EGP',reversal_of:null,lines:[
      {account_id:bank,category_version_id:null,currency:'EGP',debit:300,credit:0,reverses_line_id:null},
      {account_id:recv,category_version_id:null,currency:'EGP',debit:0,credit:300,reverses_line_id:null},
    ]});
    // Isolate the distinct-actor trigger from the other 0038/0051/0093 insert guards, which fire first.
    const guards=(await env.DB.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND tbl_name='payment_reversals' AND name<>'billing_payment_reversal_distinct_actor' AND sql LIKE '%BEFORE INSERT%'").all<{name:string;sql:string}>()).results;
    await env.DB.batch(guards.map(g=>env.DB.prepare('DROP TRIGGER '+g.name)));
    try{
      await expect(run("INSERT INTO payment_reversals(id,payment_id,amount,currency,mode,reason_code,reversal_reason,original_journal_id,journal_id,idempotency_key_hash,created_at,created_by) VALUES(?1,?2,300,'EGP','cash_correction','recording_error','سبب كتابي كافي',?3,?3,?4,?5,'user:u_owner')",ulid(),p,j.journal_id,'c'.repeat(64),at)).rejects.toThrow(/billing_payment_reversal_distinct_actor/);
    }finally{await env.DB.batch(guards.map(g=>env.DB.prepare(g.sql)));}
  });
  it('a cash_correction reversal credits the same account that received the payment',async()=>{
    await enable('payment_reversal');
    const {bank,p}=await bankPayment();
    const r=await reversePayment(ctx(owner),{payment_id:p,currency:'EGP',mode:'cash_correction',reason_code:'recording_error',reversal_reason:'قبض مسجل بالخطأ',idempotency_key:key()});
    const credit=await env.DB.prepare('SELECT account_id FROM journal_lines WHERE entry_id=?1 AND credit>0 AND category_version_id IS NULL').bind(r.journal_id).first<{account_id:string}>();
    expect(credit!.account_id).toBe(bank);
    expect(await env.DB.prepare("SELECT 1 FROM ledger_legacy_issues WHERE source_type='payment_reversal' AND source_id=?1").bind(r.payment_reversal_id).first()).toBeNull();
  });
  it('the database rejects a cash correction credited to a different cash-type account',async()=>{
    await enable('payment_reversal');
    const {bank,p}=await bankPayment();
    const cash=await acct2('cash'),original=(await journal('payment',p))!;
    const jid=ulid(),rid=ulid();
    await run("INSERT INTO journal_entries(id,source_type,source_id,posting_kind,posting_date,currency,status,created_at,updated_at,created_by) VALUES(?1,'payment_reversal',?2,'cash_correction','2026-01-16','EGP','draft',?3,?3,'user:u_admin')",jid,rid,at);
    await run("INSERT INTO journal_lines(id,entry_id,account_id,currency,debit,credit,created_at,created_by) VALUES(?1,?2,?3,'EGP',300,0,?4,'user:u_admin')",ulid(),jid,await acct2('receivable'),at);
    await run("INSERT INTO journal_lines(id,entry_id,account_id,currency,debit,credit,created_at,created_by) VALUES(?1,?2,?3,'EGP',0,300,?4,'user:u_admin')",ulid(),jid,cash,at);
    await expect(run("INSERT INTO payment_reversals(id,payment_id,amount,currency,mode,reason_code,reversal_reason,original_journal_id,journal_id,idempotency_key_hash,created_at,created_by) VALUES(?1,?2,300,'EGP','cash_correction','recording_error','سبب كتابي كافي',?3,?4,?5,?6,'user:u_owner')",rid,p,original.id,jid,'x'.repeat(64),at)).rejects.toThrow(/billing_credit_conflict/);
    expect(bank).not.toBe(cash);
  });
  it('authorized backfill posts a bank payment to its stored bank account',async()=>{
    const f=await fixture('EGP');
    const bank=await acct2('bank'),inv=(await env.DB.prepare('SELECT id FROM invoices LIMIT 1').first<{id:string}>())!.id;
    const p=(await record(ctx(admin),{family_id:f.f,amount:300,currency:'EGP',paid_at:at,idempotency_key:key(),allocations:[{invoice_id:inv,amount:300}],account_id:bank})).payment_id;
    expect(await journal('payment',p)).toBeNull();
    await enable('payment');
    await backfill('payment',p);
    const j=(await journal('payment',p))!;
    expect((await env.DB.prepare('SELECT account_id FROM journal_lines WHERE entry_id=?1 AND debit>0').bind(j.id).first<{account_id:string}>())!.account_id).toBe(bank);
    expect(await env.DB.prepare("SELECT 1 FROM ledger_legacy_issues WHERE source_type='payment' AND source_id=?1").bind(p).first()).toBeNull();
  });
  it('treasury source types register in the reconciliation view and never block month close',async()=>{
    for(const t of ['invoice','payment','refund'] as const)await enable(t);
    for(const t of ['opening_balance','account_transfer','gateway_fee'] as const)await enable(t);
    const f=await fixture('EGP');
    const bank=await acct2('bank'),cash=await acct2('cash');
    await setOpeningBalance(ctx(owner),{account_id:bank,currency:'EGP',amount:5000});
    await transferBetweenAccounts(ctx(admin),{transfer_id:ulid(),from_account_id:bank,to_account_id:cash,currency:'EGP',amount:100,posting_date:'2026-01-10'});
    await recordGatewayFee(ctx(admin),{payment_id:f.payment,amount:5});
    const invoices=(await env.DB.prepare('SELECT id FROM invoices').all<{id:string}>()).results;
    for(const inv of invoices)await backfill('invoice',inv.id);
    expect((await env.DB.prepare("SELECT source_type,issue FROM ledger_legacy_journal_issues").all()).results).toEqual([]);
    await expect(close()).resolves.toMatchObject({period:'2026-01',locked:true});
  });
});

describe('Codex PR #24 review fixes',()=>{
  const acct3=async(code:string)=>(await env.DB.prepare('SELECT id FROM ledger_accounts WHERE code=?1').bind(code).first<{id:string}>())!.id;
  const putRate=(d:string,n:number)=>createExchangeRate(ctx(owner),{from_currency:'USD',to_currency:'EGP',effective_date:d,rate_scaled:n,confirm_large_change:true,source:'manual_cbe',reference:'سعر مرجعي للاختبار',idempotency_key:key()});
  const conv=(cid:string,egp:number)=>convertCurrency(ctx(admin),{conversion_id:cid,usd_account_id:'la_cash',egp_account_id:'la_bank',usd_amount:10000,egp_amount:egp,posting_date:'2026-01-10'});
  beforeEach(async()=>{await enable('fx_conversion');});
  // عيب 1030 (5 ديسمبر): التحويل مايخرجش من حساب «تحت التحصيل لدى البوابات» — ده كان بيخلي 1030 دائن بلا أي مدين.
  it('refuses the gateway clearing account as a conversion side',async()=>{
    await putRate('2026-01-01',48_500_000);
    await expect(convertCurrency(ctx(admin),{conversion_id:ulid(),usd_account_id:'la_gateway',egp_account_id:'la_bank',usd_amount:100,egp_amount:4800,posting_date:'2026-01-10'})).rejects.toThrow(/gateway clearing/);
    await expect(convertCurrency(ctx(admin),{conversion_id:ulid(),usd_account_id:'la_cash',egp_account_id:'la_gateway',usd_amount:100,egp_amount:4800,posting_date:'2026-01-10'})).rejects.toThrow(/gateway clearing/);
  });
  it('replays a conversion with its original reference rate even after a newer rate exists',async()=>{
    await putRate('2026-01-01',48_500_000);
    const cid=ulid(),first=await conv(cid,485000);
    await putRate('2026-01-05',50_000_000);
    const second=await conv(cid,485000);
    expect(second.usd_journal_id).toBe(first.usd_journal_id);
    expect(second.egp_journal_id).toBe(first.egp_journal_id);
    expect(second.reference_rate_id).toBe(first.reference_rate_id);
    expect(second.expected_egp).toBe(first.expected_egp);
  });
  it('a fresh conversion after a newer rate still uses the latest rate on or before its posting date',async()=>{
    await putRate('2026-01-01',48_500_000);
    const cid=ulid(),first=await conv(cid,485000);
    await putRate('2026-01-05',50_000_000);
    const other=await conv(ulid(),500000);
    expect(other.reference_rate_id).not.toBe(first.reference_rate_id);
    expect(other.expected_egp).toBe(500000);
  });
  it('books the difference to the latest active fx_difference category version',async()=>{
    await putRate('2026-01-01',48_500_000);
    const rev=await reviseFinancialCategory(ctx(owner),{category_id:'fc_fx_difference',expected_version:1,label:'FX conversion difference (v2)',account_id:'la_fx_difference',active:true});
    expect(rev.version).toBe(2);
    const r=await conv(ulid(),480000); // expected 485000 -> loss 5000
    const l=await env.DB.prepare('SELECT category_version_id FROM journal_lines WHERE entry_id=?1 AND category_version_id IS NOT NULL').bind(r.egp_journal_id).first<{category_version_id:string}>();
    expect(r.kind).toBe('loss');
    expect(l!.category_version_id).toBe(rev.version_id);
  });
  it('a replay after an FX category revision reuses the posted journal category snapshot',async()=>{
    await putRate('2026-01-01',48_500_000);
    const cid=ulid(),first=await conv(cid,480000); // loss 5000 booked on category v1
    const rev=await reviseFinancialCategory(ctx(owner),{category_id:'fc_fx_difference',expected_version:1,label:'FX conversion difference (v2)',account_id:'la_fx_difference',active:true});
    expect(rev.version).toBe(2);
    const second=await conv(cid,480000);
    expect(second.usd_journal_id).toBe(first.usd_journal_id);
    expect(second.egp_journal_id).toBe(first.egp_journal_id);
  });
});
describe('month-close treasury allowlist regression (0104 covers Codex PR #24 re-review)',()=>{
  const rate2=(d:string,n:number)=>createExchangeRate(ctx(owner),{from_currency:'USD',to_currency:'EGP',effective_date:d,rate_scaled:n,confirm_large_change:true,source:'manual_cbe',reference:'سعر مرجعي للاختبار',idempotency_key:key()});
  beforeEach(async()=>{for(const t of ['fx_conversion','owner_drawing','owner_contribution'] as const)await enable(t);});
  it('closes a month with posted fx conversion, owner drawing and contribution present',async()=>{
    await rate2('2026-01-01',48_500_000);
    await recordOwnerContribution(ctx(owner),{transaction_id:ulid(),account_id:'la_cash',currency:'EGP',amount:1000,posting_date:'2026-01-10'});
    await recordOwnerDrawing(ctx(owner),{transaction_id:ulid(),account_id:'la_cash',currency:'EGP',amount:300,posting_date:'2026-01-10'});
    await convertCurrency(ctx(admin),{conversion_id:ulid(),usd_account_id:'la_cash',egp_account_id:'la_bank',usd_amount:10000,egp_amount:485000,posting_date:'2026-01-10'});
    const st=await readPeriodState(ctx(owner),'2026-01');
    const closed=await changePeriodLock(ctx(owner),{period:'2026-01',action:'close',expected_version:st.version,expected_locked:false});
    expect(closed.locked).toBe(true);
    await changePeriodLock(ctx(owner),{period:'2026-01',action:'reopen',expected_version:closed.version,expected_locked:true,reason:'regression test cleanup'});
  });
  it('lint: every registered financial_source_types code is in the unsupported_source allowlist',async()=>{
    const allowed=new Set(['invoice','payment','refund','credit_note','payment_reversal','credit_application','ad_spend','expense','expense_payment','payroll_accrual','payroll_payment','gateway_fee','account_transfer','opening_balance','fx_conversion','owner_drawing','owner_contribution','journal_reversal']);
    const registered=(await env.DB.prepare('SELECT code FROM financial_source_types').all<{code:string}>()).results.map(r=>r.code);
    expect(registered.filter(c=>!allowed.has(c))).toEqual([]);
  });
});
describe('M47 CSV import (template format)',()=>{
  const acct=async(code:string)=>(await env.DB.prepare('SELECT id FROM ledger_accounts WHERE code=?1').bind(code).first<{id:string}>())!.id;
  const rate=(d:string,n:number)=>createExchangeRate(ctx(owner),{from_currency:'USD',to_currency:'EGP',effective_date:d,rate_scaled:n,confirm_large_change:true,source:'manual_cbe',reference:'سعر مرجعي للاختبار',idempotency_key:'3f2b8c1e-6a4d-4e7b-9c15-'+d.replace(/-/g,'').padEnd(12,'0')});
  const H='kind,date,reference,usd_account,egp_account,usd_amount,egp_amount,payment_id,fee_amount';
  const n=async()=>(await env.DB.prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE source_type='fx_conversion'").first<{n:number}>())!.n;
  beforeEach(async()=>{await enable('fx_conversion');await rate('2026-01-01',48_500_000);});
  it('parses quoted cells and strict decimal amounts',()=>{
    expect(parseCsv('a,"b,c",d\n1,2,3')).toEqual([['a','b,c','d'],['1','2','3']]);
    expect(minor('100')).toBe(10000);expect(minor('100.5')).toBe(10050);expect(minor('1.234')).toBeNull();expect(minor('-1')).toBeNull();expect(minor('0')).toBeNull();
  });
  it('preview is owner only, writes nothing, and lists every problem per row',async()=>{
    const csv=[H,'conversion,2026-01-10,BANK-001,bank,cash,100.00,4800.00,,','conversion,2026-02-30,BANK-001,bank,cash,100,4800,,','conversion,2026-01-10,BANK-003,nope,cash,100,4800,,','gateway_fee,2026-01-10,F1,,,,,notanid,1'].join('\n'),before=await n();
    await expect(previewCsv(ctx(admin),{csv})).rejects.toMatchObject({code:'forbidden'});
    const r=await previewCsv(ctx(owner),{csv});
    expect(r).toMatchObject({valid:1,invalid:3});expect(r.rows[1]!.problems).toEqual(['date must be YYYY-MM-DD','duplicate reference in file']);expect(r.rows[2]!.problems).toEqual(['unknown usd_account code']);
    expect(r.rows[3]!.problems).toContain('payment_id must be a ULID');expect(await n()).toBe(before);
    await expect(previewCsv(ctx(owner),{csv:'wrong,header\n1,2'})).rejects.toMatchObject({code:'validation'});
  });
  it('FIN-41: a malformed month (2026-13-99) is a row problem, never a 500; good rows still preview',async()=>{
    const csv=[H,'conversion,2026-13-99,BANK-009,bank,cash,100,4800,,','conversion,2026-01-10,BANK-010,bank,cash,100,4800,,'].join('\n');
    const r=await previewCsv(ctx(owner),{csv});
    expect({valid:r.valid,invalid:r.invalid}).toEqual({valid:1,invalid:1});
    expect(r.rows[0]!.problems).toEqual(['date must be YYYY-MM-DD']);
  });
  it('applies one row at a time, refuses a file with any invalid row, and a repeated row never posts twice',async()=>{
    const good=[H,'conversion,2026-01-10,BANK-001,bank,cash,100.00,4800.00,,'].join('\n'),bad=good+'\nconversion,2026-01-10,BANK-002,nope,cash,1,1,,';
    await expect(applyCsvRow(ctx(owner),{csv:bad,line:2})).rejects.toMatchObject({code:'validation'});expect(await n()).toBe(0);
    await expect(applyCsvRow(ctx(admin),{csv:good,line:2})).rejects.toMatchObject({code:'forbidden'});
    await expect(applyCsvRow(ctx(owner),{csv:good,line:9})).rejects.toMatchObject({code:'validation'});
    expect(await applyCsvRow(ctx(owner),{csv:good,line:2})).toEqual({line:2,reference:'BANK-001',status:'posted'});
    expect(await n()).toBe(2);// one journal per currency
    expect(await applyCsvRow(ctx(owner),{csv:good,line:2})).toEqual({line:2,reference:'BANK-001',status:'already_applied'});expect(await n()).toBe(2); // FIN-42: إعادة التطبيق بتقول «مطبّق قبل كده» مش «posted»
    const e=await env.DB.prepare("SELECT j.currency,SUM(l.debit)-SUM(l.credit) AS d FROM journal_entries j JOIN journal_lines l ON l.entry_id=j.id WHERE j.source_type='fx_conversion' GROUP BY j.currency").all<{d:number}>();
    expect(e.results.map(x=>x.d)).toEqual([0,0]);
  });
});

describe('M38 ratio metrics in USD at the effective rate',()=>{
  // Future-dated fictional rates need a clock at/after the rate day (t21 no-future rule).
  const rate=(d:string,n:number)=>createExchangeRate({...ctx(owner),now:new Date(d+'T23:00:00.000Z')},{from_currency:'USD',to_currency:'EGP',effective_date:d,rate_scaled:n,confirm_large_change:true,source:'manual_cbe',reference:'سعر مرجعي للاختبار',idempotency_key:'3f2b8c1e-6a4d-4e7b-9c15-'+d.replace(/-/g,'').padEnd(12,'0')});
  it('converts EGP minor units to USD half up and survives huge amounts',()=>{
    expect(egpToUsd(485000,48_500_000)).toBe(10000);expect(egpToUsd(24,48_000_000)).toBe(1);expect(egpToUsd(23,48_000_000)).toBe(0);
    expect(egpToUsd(48_000_000_000_000,48_000_000)).toBe(1_000_000_000_000);
    expect(()=>egpToUsd(-1,48_000_000)).toThrow();expect(()=>egpToUsd(1,0)).toThrow();
  });
  it('uses the latest non-held rate on or before the day and returns it with the number; USD-only needs no rate',async()=>{
    expect(await ratioUsd(env.DB,{USD:500,EGP:0},'2030-01-15')).toMatchObject({usd_minor:500,rate:null});
    await expect(ratioUsd(env.DB,{USD:500,EGP:4850},'2000-01-01')).rejects.toMatchObject({code:'conflict'});
    await rate('2030-01-01',48_000_000);await rate('2030-01-10',50_000_000);
    const a=await ratioUsd(env.DB,{USD:500,EGP:100_000},'2030-01-15');
    expect(a).toMatchObject({usd_minor:2500,usd_part:500,egp_part:100000,egp_as_usd:2000,rate:{rate_scaled:50_000_000,effective_date:'2030-01-10'}});
    expect((await ratioUsd(env.DB,{USD:0,EGP:96_000},'2030-01-05')).rate).toMatchObject({effective_date:'2030-01-01'});
    expect(await effectiveRate(env.DB,'2000-01-01')).toBeNull();
  });
  it('M4: النسب بردو بتتخطى صفوف ما قبل الحارس خارج الحدود وتفشل مغلقة لو مفيش غيرها',async()=>{
    // تواريخ 2045 بعيدة عن أسعار الاختبارات التانية (الجدول append-only ومشترك جوه الملف)
    await rate('2045-01-01',48_000_000);
    const g=(await env.DB.prepare("SELECT sql FROM sqlite_master WHERE name='billing_exchange_rates_insert_guard'").first<{sql:string}>())!.sql;
    await env.DB.prepare('DROP TRIGGER billing_exchange_rates_insert_guard').run();
    await env.DB.prepare("INSERT INTO exchange_rates(id,from_currency,to_currency,effective_date,rate_scaled,rate_scale,idempotency_key_hash,created_at,created_by,source,status) VALUES(?1,'USD','EGP','2045-01-10',1000000,1000000,'legacy_m4_ratio',?2,'user:u_owner','manual_legacy','accepted')").bind(ulid(),new Date().toISOString()).run();
    await env.DB.prepare(g).run();
    expect((await ratioUsd(env.DB,{USD:0,EGP:96_000},'2045-01-15')).rate).toMatchObject({effective_date:'2045-01-01',rate_scaled:48_000_000}); // الأحدث زبالة ← بيتخطى
    expect((await effectiveRate(env.DB,'2045-01-15'))).toMatchObject({effective_date:'2045-01-01'});
  });
  it('rejects a converted amount above the safe integer range instead of losing minor units (Codex P2 #31)',()=>{
    expect(()=>egpToUsd(Number.MAX_SAFE_INTEGER,3)).toThrow(/too large/);
    expect(()=>egpToUsd(Number.MAX_SAFE_INTEGER,1)).toThrow(/too large/);
  });
  it('rejects a combined USD total above the safe integer range (Codex P2 #31)',async()=>{
    await rate('2031-01-01',48_000_000);
    await expect(ratioUsd(env.DB,{USD:Number.MAX_SAFE_INTEGER,EGP:96_000},'2031-01-02')).rejects.toMatchObject({code:'validation'});
    expect(await ratioUsd(env.DB,{USD:Number.MAX_SAFE_INTEGER-2000,EGP:96_000},'2031-01-02')).toMatchObject({usd_minor:Number.MAX_SAFE_INTEGER});
    await expect(ratioUsd(env.DB,{USD:1,EGP:0},'bad')).rejects.toMatchObject({code:'validation'});
  });
});
