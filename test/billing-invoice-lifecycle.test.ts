// Phase C pilot: fictional fixtures, unconfirmed owner policy; reviewed by ChatGPT only.
import { env } from 'cloudflare:test';
import { afterEach,beforeEach,describe,expect,it } from 'vitest';
import type { Principal } from '../src/contracts/api';
import { authorize } from '../src/worker/rbac';
import { TxImpl } from '../src/worker/tx';
import { buildRuntime } from '../src/worker/registry';
import { dispatchEvent } from '../src/worker/outbox';
import { def,module } from '../src/modules/billing/module';
import { module as chatterModule } from '../src/modules/chatter/module';
import { record,type Ctx } from '../src/modules/billing/service';
import { createInvoiceDraft,reviseInvoiceDraft,cancelInvoiceDraft,readInvoiceDraft,normalizeDraft,DISCOUNT_CAP_KEY,OWNER_DISCOUNT_CAP_KEY } from '../src/modules/billing/invoice-drafts';
import { list as listBilling } from '../src/modules/billing/service';
import { voidInvoice } from '../src/modules/billing/finance-invoice';
import { reversePayment } from '../src/modules/billing/payment-reversals';
import { confirmInvoiceDraft,returnInvoiceToDraft,voidConfirmedInvoice,reissueInvoice,readConfirmedInvoicePayments } from '../src/modules/billing/invoice-lifecycle';
import { issueInvoice } from '../src/modules/billing/invoice-issuance';
import { postJournal } from '../src/modules/billing/ledger-posting';
import { setFinancialSourceActive } from '../src/modules/billing/ledger-catalog';
import { reconcileLedger } from '../src/modules/billing/ledger-reconciliation';
import { changePeriodLock } from '../src/modules/billing/ledger-periods';
import { ulid } from '../src/shared/ulid';
import { createCard,resetFamilies } from './support/families-harness';
import { historicalDuplicateFixture } from './support/accounting-historical-journal-fixture';

const at='2026-01-15T12:00:00.000Z',now=new Date(at);
const owner:Principal={kind:'user',userId:'u_owner',role:'owner'},admin:Principal={kind:'user',userId:'u_admin',role:'admin'},sales:Principal={kind:'user',userId:'u_sales',role:'sales'};
function ctx(p:Principal=owner,db=env.DB,clock=now):Ctx{return {db,now:clock,auth:authorize(p,'billing.recordPayment')!,tx:new TxImpl({db,module:def,actor:p.kind==='user'?`user:${p.userId}`:`service:${p.tokenId}`,now:()=>clock})};}
const run=(sql:string,...params:unknown[])=>env.DB.prepare(sql).bind(...params).run();
const rows=async(table:string)=>(await env.DB.prepare('SELECT * FROM '+table+' ORDER BY id').all()).results;
const snapshot=()=>Promise.all(['invoice_drafts','invoice_draft_lines','invoice_draft_history','invoices','invoice_lines','invoice_issuances','payments','payment_allocations','journal_entries','journal_lines','period_lock_actions','audit_log','events'].map(rows));
async function rejected(f:()=>Promise<unknown>,code='conflict'){const before=await snapshot();await expect(f()).rejects.toMatchObject({code});expect(await snapshot()).toEqual(before);}
/** الخيار أ (قرار أحمد، التصميم المقفول #18): مفيش إلغاء مباشر للصادرة — إرجاع لمسودة ثم إلغاء البديلة. */
const voidByOptionA=async(invoiceId:string,p:Principal=owner)=>{
  const h=await env.DB.prepare("SELECT draft_id FROM invoice_draft_history WHERE invoice_id=?1 AND status='confirmed'").bind(invoiceId).first<{draft_id:string}>();
  const r=await returnInvoiceToDraft(ctx(p),{draft_id:h!.draft_id,reason_code:'other',reason_text:'إلغاء الفاتورة في الاختبار'});
  await cancelInvoiceDraft(ctx(p),{draft_id:r.draft_id,reason_code:'correction'});
  return r;
};
const deleteOrder=['payment_reversal_receipts','payment_allocation_reversals','payment_reversals','credit_ledger','journal_lines','journal_entries','period_lock_actions','period_locks','invoice_draft_history','invoice_draft_lines','invoice_drafts','invoice_issuances','payment_allocations','invoice_lines','payments','invoices'];
const guards=['billing_payment_reversal_receipts_no_delete','billing_payment_allocation_reversals_no_delete','billing_payment_reversals_no_delete','billing_credit_ledger_no_delete','ledger_journal_lines_no_delete','ledger_journal_entries_no_delete','ledger_period_actions_no_delete','ledger_period_locks_no_delete','billing_draft_history_no_delete','billing_draft_lines_no_delete','billing_draft_no_delete','billing_issuance_no_delete'];
async function cleanup(){
  const db=env.DB,defs=await Promise.all(guards.map(n=>db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?1").bind(n).first<{sql:string}>()));
  if(defs.some(d=>!d?.sql))throw Error('missing test cleanup guard');
  await db.batch([...guards.map(n=>db.prepare('DROP TRIGGER '+n)),...deleteOrder.map(t=>db.prepare('DELETE FROM '+t)),...defs.map(d=>db.prepare(d!.sql)),db.prepare("UPDATE financial_source_types SET active=0,updated_at='2026-01-01T00:00:00.000Z' WHERE code IN ('invoice','payment','journal_reversal')"),db.prepare('DELETE FROM settings WHERE key IN (?1,?2)').bind(DISCOUNT_CAP_KEY,OWNER_DISCOUNT_CAP_KEY)]);
}
beforeEach(async()=>{await cleanup();await resetFamilies();});afterEach(cleanup);
async function enable(type='invoice'){
  const s=await env.DB.prepare('SELECT updated_at FROM financial_source_types WHERE code=?1').bind(type).first<{updated_at:string}>();
  await setFinancialSourceActive(ctx(),{source_type:type,active:true,expected_updated_at:s!.updated_at});
}
async function cap(value:unknown,key=DISCOUNT_CAP_KEY){
  await run('INSERT INTO settings(id,key,value_json,created_at,updated_at) VALUES(?1,?2,?3,?4,?4)',ulid(),key,JSON.stringify(value),at);
}
async function fixture(currency:'USD'|'EGP'='USD'){
  const f=(await createCard('+12125550180')).family.id,t=ulid(),child=ulid(),sub=ulid();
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
async function pay(f:string,i:string,amount:number,currency='USD'){
  return record(ctx(admin),{family_id:f,amount,currency,paid_at:at,idempotency_key:crypto.randomUUID(),allocations:[{invoice_id:i,amount}]});
}
describe('draft snapshots and discounts',()=>{
  it('computes integer line and invoice discounts, stores inputs and outputs, revisions/cancellation preserve history',async()=>{
    const {body}=await fixture(),id=await draft(body),d=await readInvoiceDraft(ctx(),id);
    expect(d).toMatchObject({status:'draft',subtotal:1001,invoice_discount:45,discount_total:145,total:856,cap_bps:2000,discount_mode:'bps',discount_value:500});
    expect(d.lines).toMatchObject([{amount:1001,line_discount:100,invoice_discount:45,discount_mode:'amount',discount_value:100}]);
    const edited=await reviseInvoiceDraft(ctx(admin),{draft_id:id,reason_code:'correction',draft:{...body,discount:{mode:'amount',value:0},lines:[{...body.lines[0]!,discount:{mode:'bps',value:500}}]}});
    expect(await readInvoiceDraft(ctx(),edited.draft_id)).toMatchObject({root_id:id,parent_id:id,total:951,discount_total:50,status:'draft'});
    expect(await readInvoiceDraft(ctx(),id)).toMatchObject({status:'superseded',total:856});
    await cancelInvoiceDraft(ctx(),correction(edited.draft_id));expect(await readInvoiceDraft(ctx(),edited.draft_id)).toMatchObject({status:'cancelled'});
    expect((await rows('invoice_draft_history')).filter(h=>h.draft_id===id||h.draft_id===edited.draft_id)).toHaveLength(4);
    expect(await rows('invoices')).toEqual([]);expect(await rows('journal_entries')).toEqual([]);
    await rejected(()=>confirm(edited.draft_id));await rejected(()=>reviseInvoiceDraft(ctx(),{draft_id:id,reason_code:'correction',draft:body}));
  });
  it('rejects mixed/missing currency, invalid amounts, duplicates, cap overflow, invalid setting and sales',async()=>{
    const {body}=await fixture(),l=body.lines[0]!;
    for(const bad of [{...body,currency:null},{...body,lines:[{...l,currency:'EGP'}]},{...body,lines:[{...l,amount:1.5}]},{...body,lines:[{...l,amount:-1}]},{...body,lines:[l,l]},{...body,discount:{mode:'bps',value:10001}},{...body,discount:{mode:'amount',value:500}},{...body,lines:[{...l,discount:{mode:'amount',value:1002}}]}])
      await rejected(()=>createInvoiceDraft(ctx(admin),bad),'validation');
    await rejected(()=>createInvoiceDraft(ctx(sales),body),'forbidden');
    await cap(1000);await rejected(()=>createInvoiceDraft(ctx(admin),body),'validation');
    await run('UPDATE settings SET value_json=?2 WHERE key=?1',DISCOUNT_CAP_KEY,'"2000"');await rejected(()=>createInvoiceDraft(ctx(),body));
  });
  it('rejects raw history/line mutation, replacement, late inserts and unrelated family reassignment',async()=>{
    const {body}=await fixture(),id=await draft(body),other=(await createCard('+12125550181')).family.id,before=await snapshot();
    for(const sql of ["UPDATE invoice_drafts SET total=total-1 WHERE id=?1","DELETE FROM invoice_drafts WHERE id=?1","INSERT OR REPLACE INTO invoice_drafts SELECT * FROM invoice_drafts WHERE id=?1","UPDATE invoice_draft_history SET status='cancelled' WHERE draft_id=?1","DELETE FROM invoice_draft_history WHERE draft_id=?1","INSERT OR REPLACE INTO invoice_draft_history SELECT * FROM invoice_draft_history WHERE draft_id=?1","UPDATE invoice_draft_lines SET amount=amount+1 WHERE draft_id=?1","DELETE FROM invoice_draft_lines WHERE draft_id=?1","INSERT OR REPLACE INTO invoice_draft_lines SELECT * FROM invoice_draft_lines WHERE draft_id=?1"])
      await expect(run(sql,id)).rejects.toThrow(/billing_draft_(immutable|conflict)/);
    await expect(run('UPDATE invoice_drafts SET family_id=?2 WHERE id=?1',id,other)).rejects.toThrow(/billing_draft_immutable/);
    expect(await snapshot()).toEqual(before);
  });
});
describe('atomic confirmation and corrections',()=>{
  it('confirms explicit EGP amounts with one issuance, ledger and history, exact replay and subsequent event are read-only',async()=>{
    const {body}=await fixture('EGP'),id=await draft(body);await enable();
    const r=await confirm(id);expect(await readInvoiceDraft(ctx(),id)).toMatchObject({status:'confirmed',invoice_id:r.invoice_id});
    expect((await rows('invoices')).filter(i=>i.id===r.invoice_id)).toMatchObject([{currency:'EGP',subtotal:1001,discount_total:145,total:856,status:'open'}]);
    const journal=(await rows('journal_entries')).find(j=>j.source_id===r.invoice_id)!;
    expect(journal).toMatchObject({source_type:'invoice',posting_kind:'issue',currency:'EGP',status:'posted'});
    const lines=(await rows('journal_lines')).filter(l=>l.entry_id===journal.id);
    expect(lines).toEqual(expect.arrayContaining([expect.objectContaining({account_id:'la_receivable',debit:856,credit:0}),expect.objectContaining({account_id:'la_discount',debit:145,credit:0}),expect.objectContaining({account_id:'la_tuition',debit:0,credit:1001})]));
    expect(lines).toHaveLength(3);expect(await issues()).toEqual([]);
    const before=await snapshot();expect(await confirm(id,owner)).toEqual(r);expect(await snapshot()).toEqual(before);
    const ev=(await rows('events')).find(e=>e.name==='invoice.issued'&&JSON.parse(String(e.payload_json)).invoiceId===r.invoice_id)!;
    const prior=await rows('journal_entries');expect(await dispatchEvent(env,buildRuntime([module,chatterModule]),String(ev.id),now)).toBe('done');expect(await rows('journal_entries')).toEqual(prior);
  });
  it('confirmation fails atomically while disabled, closed, cap lowered, or finalization fails; retry succeeds',async()=>{
    const {body}=await fixture(),id=await draft(body);
    await rejected(()=>confirm(id));await enable();
    await cap(1000);await rejected(()=>confirm(id),'validation');
    await run('DELETE FROM settings WHERE key=?1',DISCOUNT_CAP_KEY);
    await run("INSERT INTO period_locks(id,period,created_at,created_by) VALUES(?1,'2026-01',?2,'user:u_owner')",ulid(),at);
    await rejected(()=>confirm(id));await changePeriodLock(ctx(),{period:'2026-01',action:'reopen',expected_version:0,expected_locked:true});
    const before=await snapshot();await run("CREATE TRIGGER test_phase_c_fail BEFORE UPDATE ON journal_entries WHEN NEW.status='posted' BEGIN SELECT RAISE(ABORT,'test phase C rollback'); END");
    try{await expect(confirm(id)).rejects.toThrow(/test phase C rollback/);expect(await snapshot()).toEqual(before);}
    finally{await run('DROP TRIGGER test_phase_c_fail');}
    await confirm(id);expect(await issues()).toEqual([]);
  });
  it('double confirm race returns the winning invoice with one posting and history',async()=>{
    const {body}=await fixture(),id=await draft(body);await enable();const real=env.DB,proxy=Object.create(real) as D1Database;proxy.prepare=real.prepare.bind(real);
    let winner:{invoice_id:string}|undefined,settled:Awaited<ReturnType<typeof snapshot>>|undefined;
    proxy.batch=async stmts=>{winner=await confirm(id,owner);settled=await snapshot();return real.batch(stmts);};
    const r=await confirm(id,admin,proxy);expect(winner).toBeDefined();expect(r).toEqual(winner);expect(await snapshot()).toEqual(settled);
    expect((await rows('invoice_draft_history')).filter(h=>h.draft_id===id&&h.status==='confirmed')).toHaveLength(1);
  });
  it('return-to-draft reverses original, preserves history and permits only a linked replacement for the same period',async()=>{
    const {body}=await fixture(),id=await draft(body);await enable();await enable('journal_reversal');
    const r=await confirm(id),oldLines=await rows('invoice_lines'),oldJournal=(await rows('journal_entries')).find(j=>j.source_id===r.invoice_id)!;
    await expect(run("UPDATE invoices SET status='void' WHERE id=?1",r.invoice_id)).rejects.toThrow(/billing_draft_conflict/);
    const returned=await returnInvoiceToDraft(ctx(admin),correction(id));expect(returned.invoice_id).toBe(r.invoice_id);expect(returned.draft_id).toBeTruthy();
    expect(await readInvoiceDraft(ctx(),id)).toMatchObject({status:'returned',invoice_id:r.invoice_id});
    expect(await readInvoiceDraft(ctx(),returned.draft_id!)).toMatchObject({status:'draft',root_id:id,parent_id:id,total:856});
    expect((await rows('invoices')).find(i=>i.id===r.invoice_id)?.status).toBe('void');expect(await rows('invoice_lines')).toEqual(oldLines);
    const reversal=(await rows('journal_entries')).find(j=>j.reversal_of===oldJournal.id)!;expect(reversal).toMatchObject({source_type:'journal_reversal',source_id:oldJournal.id,status:'posted'});
    const all=await rows('journal_lines');for(const l of all.filter(x=>x.entry_id===oldJournal.id))expect(all).toContainEqual(expect.objectContaining({entry_id:reversal.id,reverses_line_id:l.id,account_id:l.account_id,category_version_id:l.category_version_id,debit:l.credit,credit:l.debit}));
    expect(await issues()).toEqual([]);await rejected(()=>confirm(id));
    const replacement=await confirm(returned.draft_id!);expect(replacement.invoice_id).not.toBe(r.invoice_id);expect(await issues()).toEqual([]);
    const second=await reissueInvoice(ctx(),correction(returned.draft_id!));await confirm(second.draft_id!);expect(await issues()).toEqual([]);
    expect(await close()).toMatchObject({locked:true});
  });
  it('void without replacement, no direct payment allocation or raw rewrite afterward; the voided period can be issued again, a second live overlap is rejected',async()=>{
    const {f,body}=await fixture(),id=await draft(body);await enable();await enable('journal_reversal');const r=await confirm(id);
    expect(await voidConfirmedInvoice(ctx(),correction(id))).toEqual({invoice_id:r.invoice_id,draft_id:null});
    expect(await readInvoiceDraft(ctx(),id)).toMatchObject({status:'voided'});expect(await issues()).toEqual([]);
    await rejected(()=>pay(f,r.invoice_id,1));await rejected(()=>returnInvoiceToDraft(ctx(),correction(id)));
    await expect(run("UPDATE invoices SET status='open' WHERE id=?1",r.invoice_id)).rejects.toThrow(/billing_draft_immutable/);
    await expect(run("UPDATE invoice_lines SET amount=amount+1 WHERE invoice_id=?1",r.invoice_id)).rejects.toThrow(/billing_draft_immutable/);
    // a voided period can be issued again; a second non-void invoice for the same period is still refused
    const again=await draft(body),second=await confirm(again);expect(second.invoice_id).not.toBe(r.invoice_id);expect(await issues()).toEqual([]);
    const dup=await draft(body);await rejected(()=>confirm(dup));
  });
  it('owner-only void by invoice id: admin refused, unknown reason refused, audit row written, paid blocked',async()=>{
    const {f,body}=await fixture(),id=await draft(body);await enable();await enable('journal_reversal');const r=await confirm(id);
    await rejected(()=>voidInvoice(ctx(sales),r.invoice_id,{reason_code:'correction'}),'forbidden');
    for(const p of [owner,admin])await expect(voidInvoice(ctx(p),r.invoice_id,{reason_code:'correction'})).rejects.toMatchObject({code:'conflict',message:expect.stringContaining('الإلغاء المباشر للفاتورة الصادرة مقفول')});
    expect((await rows('invoices')).find(i=>i.id===r.invoice_id)?.status).toBe('open');
    await rejected(()=>voidInvoice(ctx(),'01ARZ3NDEKTSV4RRFFQ69G5FAV',{reason_code:'correction'}),'not_found');
    await voidByOptionA(r.invoice_id);
    expect((await rows('invoices')).find(i=>i.id===r.invoice_id)?.status).toBe('void');
    expect((await rows('audit_log')).some(a=>a.entity==='invoices'&&a.entity_id===r.invoice_id&&a.action==='return_to_draft')).toBe(true);
    expect(await issues()).toEqual([]);
  });
  const net=async()=>(await env.DB.prepare("SELECT account_id,currency,SUM(debit)-SUM(credit) AS n FROM journal_lines GROUP BY account_id,currency HAVING n<>0 ORDER BY account_id").all()).results;
  it('invoice list filters by status on the server, void invoices stay listed, bad status refused',async()=>{
    const {body}=await fixture(),id=await draft(body);await enable();await enable('journal_reversal');const r=await confirm(id);
    const rd=()=>({...ctx(),auth:authorize(owner,'billing.read')!}) as Ctx;
    const ids=async(st:string)=>((await listBilling(rd(),'invoices',{status:[st]})) as {rows:{id:string}[]}).rows.map(x=>x.id);
    expect(await ids('open')).toEqual([r.invoice_id]);expect(await ids('void')).toEqual([]);
    await voidByOptionA(r.invoice_id);
    expect(await ids('void')).toEqual([r.invoice_id]);expect(await ids('open')).toEqual([]);
    await expect(listBilling(rd(),'invoices',{status:['nope']})).rejects.toMatchObject({code:'validation'});
    await expect(listBilling(rd(),'payments',{status:['open']})).rejects.toMatchObject({code:'validation'});
  });
  it('void with no payment: every account returns to its pre-invoice balance',async()=>{
    const {body}=await fixture(),id=await draft(body);await enable();await enable('journal_reversal');const r=await confirm(id);
    expect((await net()).length).toBeGreaterThan(0);
    await voidByOptionA(r.invoice_id);
    expect(await net()).toEqual([]);expect(await issues()).toEqual([]);
  });
  it.each([1,856])('void with a payment %i: payment reversed to family credit first, receivable and revenue back to zero, reconciled',async amount=>{
    const {f,body}=await fixture(),id=await draft(body);await enable();await enable('journal_reversal');await enable('payment');await enable('payment_reversal');const r=await confirm(id),p=await pay(f,r.invoice_id,amount);
    // الخيار أ: الفاتورة اللي عليها دفعة سارية ما تتلغيش في خطوة واحدة — الدفعة تتعكس الأول، وبعدها الإرجاع لمسودة.
    await expect(voidInvoice(ctx(),r.invoice_id,{reason_code:'correction',reversal_reason:'فاتورة اتلغت بالغلط'})).rejects.toMatchObject({code:'conflict'});
    await expect(returnInvoiceToDraft(ctx(),correction(id))).rejects.toMatchObject({code:'conflict'});
    await reversePayment(ctx(),{payment_id:p.payment_id,currency:'USD',mode:'to_credit',reason_code:'other',reversal_reason:'إلغاء الفاتورة في الاختبار',idempotency_key:crypto.randomUUID()});
    await voidByOptionA(r.invoice_id);
    expect((await rows('invoices')).find(i=>i.id===r.invoice_id)?.status).toBe('void');
    const rev=(await rows('payment_reversals')).filter(x=>x.payment_id===p.payment_id);expect(rev).toHaveLength(1);expect(rev[0]).toMatchObject({mode:'to_credit',amount});
    expect((await rows('audit_log')).filter(a=>a.entity==='payment_reversals'||(a.entity==='invoices'&&a.action==='void')).length).toBeGreaterThanOrEqual(2);
    // the invoice's own accounting is gone: the only non-zero balances left are the cash received and the family credit holding it
    const left=await net();expect(left.reduce((s,x)=>s+Number(x.n),0)).toBe(0);expect(left).toHaveLength(2);expect(left.map(x=>Math.abs(Number(x.n)))).toEqual([amount,amount]);
    expect(await issues()).toEqual([]);
    await rejected(()=>voidInvoice(ctx(),r.invoice_id,{reason_code:'correction',reversal_reason:'فاتورة اتلغت بالغلط'}));
  });
  it('void with a payment and a rejected void step writes nothing: no reversal, no family credit, invoice and ledger unchanged',async()=>{
    const {f,body}=await fixture(),id=await draft(body);await enable();await enable('journal_reversal');await enable('payment');await enable('payment_reversal');const r=await confirm(id);await pay(f,r.invoice_id,856);
    const before=await snapshot();
    // الخيار أ: محاولة الإلغاء المباشر على فاتورة عليها دفعة بترجع سبب آمن وما بتكتبش حاجة.
    await rejected(()=>voidInvoice(ctx(),r.invoice_id,{reason_code:'correction',reversal_reason:'فاتورة اتلغت بالغلط'}));
    expect(await snapshot()).toEqual(before);
    expect((await rows('payment_reversals')).length).toBe(0);
    expect((await rows('invoices')).find(i=>i.id===r.invoice_id)?.status).toBe('paid');
    await reversePayment(ctx(),{payment_id:(await rows('payments'))[0]!.id as string,currency:'USD',mode:'to_credit',reason_code:'other',reversal_reason:'إلغاء الفاتورة في الاختبار',idempotency_key:crypto.randomUUID()});
    const afterReverse=await snapshot();
    await run("CREATE TRIGGER test_void_late_failure BEFORE UPDATE ON invoices WHEN NEW.status='void' BEGIN SELECT RAISE(ABORT,'test void late failure'); END");
    try{await expect(returnInvoiceToDraft(ctx(),correction(id))).rejects.toThrow(/test void late failure/);
    expect(await snapshot()).toEqual(afterReverse);}finally{await run("DROP TRIGGER test_void_late_failure");}
  });
  it.each([1,856])('confirmed invoice with linked payment %i cannot be voided or returned; linked payment is readable',async amount=>{
    const {f,body}=await fixture(),id=await draft(body);await enable();await enable('journal_reversal');const r=await confirm(id),p=await pay(f,r.invoice_id,amount);
    expect(await readConfirmedInvoicePayments(ctx(),r.invoice_id)).toMatchObject({invoice:{id:r.invoice_id,status:amount===856?'paid':'partial'},payments:[{payment_id:p.payment_id,allocated_amount:amount,currency:'USD'}]});
    await rejected(()=>voidConfirmedInvoice(ctx(),correction(id)));await rejected(()=>returnInvoiceToDraft(ctx(),correction(id)));await rejected(()=>reissueInvoice(ctx(),correction(id)));
    await expect(run("UPDATE invoices SET status='void' WHERE id=?1",r.invoice_id)).rejects.toThrow(/billing_draft_conflict/);
  });
  it('correction requires active reversal source and rolls back reversal plus successor on late failure',async()=>{
    const {body}=await fixture(),id=await draft(body);await enable();await confirm(id);
    await rejected(()=>returnInvoiceToDraft(ctx(),correction(id)));await enable('journal_reversal');
    const before=await snapshot();
    await run("CREATE TRIGGER test_phase_c_copy_failure BEFORE INSERT ON invoice_drafts WHEN NEW.parent_id IS NOT NULL BEGIN SELECT RAISE(ABORT,'test phase C copy rollback'); END");
    try{await expect(returnInvoiceToDraft(ctx(),correction(id))).rejects.toThrow(/test phase C copy rollback/);expect(await snapshot()).toEqual(before);}
    finally{await run('DROP TRIGGER test_phase_c_copy_failure');}
    await returnInvoiceToDraft(ctx(),correction(id));expect(await issues()).toEqual([]);
  });
  it('correction blocked by original locked period and payment racing the void; no reversal or history on failure',async()=>{
    const {f,body}=await fixture(),id=await draft(body);await enable();await enable('journal_reversal');const r=await confirm(id);
    await close();await rejected(()=>returnInvoiceToDraft(ctx(admin,env.DB,new Date('2026-02-01T12:00:00.000Z')),correction(id)));
    await changePeriodLock(ctx(),{period:'2026-01',action:'reopen',expected_version:1,expected_locked:true});
    const real=env.DB,proxy=Object.create(real) as D1Database;proxy.prepare=real.prepare.bind(real);
    let settled:Awaited<ReturnType<typeof snapshot>>|undefined;
    proxy.batch=async stmts=>{await pay(f,r.invoice_id,1);settled=await snapshot();return real.batch(stmts);};
    await expect(voidConfirmedInvoice(ctx(admin,proxy),correction(id))).rejects.toMatchObject({code:'conflict'});
    expect(settled).toBeDefined();expect(await snapshot()).toEqual(settled);expect(await readInvoiceDraft(ctx(),id)).toMatchObject({status:'confirmed'});
  });
});

describe('role-based discount policy',()=>{
  it('admin cannot exceed the standard cap; owner can and only owner can confirm an above-cap draft',async()=>{
    const {body}=await fixture(),input={...body,discount:{mode:'amount',value:300}};
    await rejected(()=>createInvoiceDraft(ctx(admin),input),'validation');
    const {draft_id:id}=await createInvoiceDraft(ctx(owner),input);
    const decision={cap_bps:10000,standard_cap_bps:2000,actor_role:'owner',owner_override:1};
    expect(await readInvoiceDraft(ctx(),id)).toMatchObject({cap_bps:10000,standard_cap_bps:2000,owner_override:1,discount_total:400,total:601});
    await enable();await rejected(()=>confirm(id,admin),'validation');const r=await confirm(id,owner);
    const history=(await rows('invoice_draft_history')).filter(h=>h.draft_id===id);
    expect(history).toHaveLength(2);
    for(const h of history){
      expect(h).toMatchObject(decision);
      const audits=(await rows('audit_log')).filter(a=>a.entity==='invoice_draft_history'&&a.entity_id===h.id);
      expect(audits).toHaveLength(1);expect(JSON.parse(String(audits[0]!.after_json))).toMatchObject(decision);
    }
    expect(history.find(h=>h.status==='confirmed')?.invoice_id).toBe(r.invoice_id);
    expect(await issues()).toEqual([]);
    await expect(run('UPDATE invoice_drafts SET owner_override=0 WHERE id=?1',id)).rejects.toThrow(/billing_draft_immutable/);
  });
  it('owner cap is optional and configurable; confirmation uses current role cap, not creation cap',async()=>{
    const {body}=await fixture(),input={...body,discount:{mode:'amount',value:300}};
    await cap(3000,OWNER_DISCOUNT_CAP_KEY);await rejected(()=>createInvoiceDraft(ctx(owner),input),'validation');
    await run('UPDATE settings SET value_json=?2 WHERE key=?1',OWNER_DISCOUNT_CAP_KEY,'4500');
    const {draft_id:id}=await createInvoiceDraft(ctx(owner),input);expect(await readInvoiceDraft(ctx(),id)).toMatchObject({cap_bps:4500,owner_override:1});
    await enable();await run('UPDATE settings SET value_json=?2 WHERE key=?1',OWNER_DISCOUNT_CAP_KEY,'3000');
    await rejected(()=>confirm(id,owner),'validation');
    await cap(5000);const r=await confirm(id,admin);
    const h=(await rows('invoice_draft_history')).find(h=>h.draft_id===id&&h.status==='confirmed');
    expect(h).toMatchObject({invoice_id:r.invoice_id,cap_bps:5000,standard_cap_bps:5000,actor_role:'admin',owner_override:0});
    expect(await readInvoiceDraft(ctx(),id)).toMatchObject({cap_bps:4500,owner_override:1});
  });
  it('invalid owner or standard cap fails closed for draft and confirmation',async()=>{
    const {body}=await fixture(),id=await draft(body);await enable();
    await cap('4000',OWNER_DISCOUNT_CAP_KEY);
    await rejected(()=>createInvoiceDraft(ctx(owner),body));await rejected(()=>confirm(id,owner));await rejected(()=>confirm(id,admin));
    await run('DELETE FROM settings WHERE key=?1',OWNER_DISCOUNT_CAP_KEY);await cap(-1);
    await rejected(()=>createInvoiceDraft(ctx(owner),body));await rejected(()=>confirm(id,owner));
    await run('DELETE FROM settings WHERE key=?1',DISCOUNT_CAP_KEY);await confirm(id,owner);
  });
});

describe('Phase C boundary and race coverage — fictional data',()=>{
  it('normalizes only valid minor amounts, bounded unique lines and positive totals',()=>{
    const zero={mode:'amount',value:0},ids=[ulid(),ulid()].sort();
    const l={subscription_id:ids[0]!,currency:'USD',amount:100,discount:zero},other={...l,subscription_id:ids[1]!,amount:1000};
    const body={family_id:ulid(),period_start:'2026-01-01',period_end:'2026-02-01',due_date:'2026-01-05',currency:'USD',discount:zero,lines:[l,other]};
    const bad=(over:Record<string,unknown>,message:string)=>expect(()=>normalizeDraft({...body,...over},10000)).toThrow(message);
    for(const amount of [0,-1,-0,1.5,Number.MAX_SAFE_INTEGER+1])bad({lines:[{...l,amount},other]},'invalid invoice minor amount');
    bad({lines:[{...l,discount:{mode:'amount',value:-0}},other]},'invalid invoice minor amount');
    bad({period_end:body.period_start},'invalid invoice draft');
    bad({lines:[]},'invalid invoice draft');
    bad({lines:Array.from({length:21},()=>({...l,subscription_id:ulid()}))},'invalid invoice draft');
    bad({lines:[l,l]},'duplicate subscription or mixed currency');
    bad({lines:[{...l,currency:'EGP'},other]},'duplicate subscription or mixed currency');
    bad({lines:[{...l,discount:{mode:'bps',value:10001}},other]},'invalid invoice discount');
    bad({lines:[{...l,discount:{mode:'amount',value:101}},other]},'discount exceeds base');
    bad({lines:[{...l,amount:Number.MAX_SAFE_INTEGER},other]},'invoice total exceeds safe integer');
    bad({discount:{mode:'amount',value:1100}},'invoice total must be positive');
    expect(()=>normalizeDraft({...body,discount:{mode:'amount',value:221}},2000)).toThrow('invoice discount cap exceeded');
    expect(normalizeDraft({...body,discount:{mode:'amount',value:220}},2000).total).toBe(880);
  });
  it('rounds half up and splits invoice discount across sorted lines without losing minor units',()=>{
    const ids=[ulid(),ulid()].sort(),zero={mode:'amount',value:0};
    const first={subscription_id:ids[0]!,currency:'USD',amount:110,discount:{mode:'bps',value:500}},second={subscription_id:ids[1]!,currency:'USD',amount:1000,discount:zero};
    const body={family_id:ulid(),period_start:'2026-01-01',period_end:'2026-02-01',due_date:'2026-01-05',currency:'USD',discount:{mode:'amount',value:150},lines:[second,first]};
    expect(normalizeDraft(body,2000)).toMatchObject({subtotal:1110,discount_total:156,total:954,invoice_discount:150,lines:[{subscription_id:ids[0],line_discount:6,invoice_discount:104},{subscription_id:ids[1],line_discount:0,invoice_discount:46}]});
    // 5% of 110 is exactly 5.5 minor units, at either discount level.
    expect(normalizeDraft({...body,discount:{mode:'bps',value:500},lines:[{...first,discount:zero}]},2000)).toMatchObject({invoice_discount:6,total:104});
  });
  it('rejects missing drafts and immutable revision dimensions without writing history',async()=>{
    const {body}=await fixture(),id=await draft(body),other=(await createCard('+12125550182')).family.id;
    await expect(readInvoiceDraft(ctx(),ulid())).rejects.toMatchObject({code:'conflict',message:'draft unavailable'});
    const before=await snapshot();
    for(const changed of [{...body,family_id:other},{...body,currency:'EGP',lines:body.lines.map(l=>({...l,currency:'EGP'}))},{...body,period_start:'2026-01-02'},{...body,period_end:'2026-02-02'}])
      await expect(reviseInvoiceDraft(ctx(admin),{draft_id:id,reason_code:'correction',draft:changed})).rejects.toMatchObject({code:'validation',message:'draft revision cannot change family, currency or period'});
    expect(await snapshot()).toEqual(before);
    await cancelInvoiceDraft(ctx(),correction(id));const cancelled=await snapshot();
    await expect(reviseInvoiceDraft(ctx(admin),{draft_id:id,reason_code:'correction',draft:body})).rejects.toMatchObject({code:'conflict',message:'draft unavailable'});
    await expect(confirm(id)).rejects.toMatchObject({code:'conflict',message:'draft unavailable'});
    expect(await snapshot()).toEqual(cancelled);
  });
  it('confirmed replay remains read-only after the original posting period closes',async()=>{
    const {body}=await fixture(),id=await draft(body);await enable();const r=await confirm(id);await close();
    const before=await snapshot();expect(await confirm(id,admin)).toEqual(r);expect(await snapshot()).toEqual(before);
  });
  it('refuses to correct an unpaid invoice with a second posted journal',async()=>{
    const {body}=await fixture(),id=await draft(body);await enable();await enable('journal_reversal');const r=await confirm(id);
    await historicalDuplicateFixture(env.DB,db=>postJournal(ctx(owner,db),{source_type:'invoice',source_id:r.invoice_id,posting_kind:'second_issue',posting_date:'2026-01-15',currency:'USD',reversal_of:null,lines:[{account_id:'la_receivable',category_version_id:null,currency:'USD',debit:856,credit:0,reverses_line_id:null},{account_id:'la_tuition',category_version_id:'fv_tuition_1',currency:'USD',debit:0,credit:856,reverses_line_id:null}]}));
    expect(await issues()).toContainEqual({source_type:'invoice',source_id:r.invoice_id,issue:'duplicate'});
    const before=await snapshot();
    await expect(voidConfirmedInvoice(ctx(),correction(id))).rejects.toMatchObject({code:'conflict',message:'invoice must reconcile before correction'});
    expect(await snapshot()).toEqual(before);
  });
  it('cancellation rejects a draft moved to a merged family immediately before commit',async()=>{
    const {f,body}=await fixture(),id=await draft(body),target=(await createCard('+12125550182')).family.id,real=env.DB,proxy=Object.create(real) as D1Database;
    proxy.prepare=real.prepare.bind(real);let settled:Awaited<ReturnType<typeof snapshot>>|undefined;
    proxy.batch=async stmts=>{
      await real.batch([real.prepare('UPDATE families SET merged_into_id=?2,deleted_at=?3,updated_at=?3 WHERE id=?1').bind(f,target,at),real.prepare('UPDATE invoice_drafts SET family_id=?2,updated_at=?3 WHERE id=?1').bind(id,target,at)]);
      settled=await snapshot();return real.batch(stmts);
    };
    await expect(cancelInvoiceDraft(ctx(admin,proxy),correction(id))).rejects.toMatchObject({code:'conflict'});
    expect(settled).toBeDefined();expect(await snapshot()).toEqual(settled);expect(await readInvoiceDraft(ctx(),id)).toMatchObject({status:'draft',family_id:target});
  });
  it('void rejects a family closed immediately before the batch, with no reversal or history',async()=>{
    const {f,body}=await fixture(),id=await draft(body);await enable();await enable('journal_reversal');await confirm(id);
    const real=env.DB,proxy=Object.create(real) as D1Database;proxy.prepare=real.prepare.bind(real);
    let settled:Awaited<ReturnType<typeof snapshot>>|undefined;
    proxy.batch=async stmts=>{await run('UPDATE families SET deleted_at=?2 WHERE id=?1',f,at);settled=await snapshot();return real.batch(stmts);};
    await expect(voidConfirmedInvoice(ctx(admin,proxy),correction(id))).rejects.toMatchObject({code:'conflict'});
    expect(settled).toBeDefined();expect(await snapshot()).toEqual(settled);expect(await readInvoiceDraft(ctx(),id)).toMatchObject({status:'confirmed'});
  });
  it('payment links omit deleted payments and allocations independently; missing or deleted invoice is unavailable',async()=>{
    const {f,body}=await fixture(),v=normalizeDraft(body,2000);
    // Legacy issuance is used here because managed confirmed invoice facts are immutable.
    const {invoice_id:id}=await issueInvoice(ctx(),{family_id:f,period_start:v.period_start,period_end:v.period_end,due_date:v.due_date,currency:v.currency,subtotal:v.subtotal,discount_total:v.discount_total,total:v.total,idempotency_key:crypto.randomUUID(),lines:v.lines.map(l=>({subscription_id:l.subscription_id,currency:l.currency,amount:l.amount,discount_amount:l.line_discount+l.invoice_discount}))});
    const p1=await pay(f,id,1),p2=await pay(f,id,2);
    expect((await readConfirmedInvoicePayments(ctx(),id)).payments).toHaveLength(2);
    await run('UPDATE payment_allocations SET deleted_at=?2 WHERE invoice_id=?1 AND payment_id=?3',id,at,p1.payment_id);
    expect((await readConfirmedInvoicePayments(ctx(),id)).payments).toMatchObject([{payment_id:p2.payment_id,allocated_amount:2}]);
    await run('UPDATE payments SET deleted_at=?2 WHERE id=?1',p2.payment_id,at);
    expect((await readConfirmedInvoicePayments(ctx(),id)).payments).toEqual([]);
    await expect(readConfirmedInvoicePayments(ctx(),ulid())).rejects.toMatchObject({code:'conflict',message:'invoice unavailable'});
    await run('UPDATE invoices SET deleted_at=?2 WHERE id=?1',id,at);
    await expect(readConfirmedInvoicePayments(ctx(),id)).rejects.toMatchObject({code:'conflict',message:'invoice unavailable'});
  });
});
