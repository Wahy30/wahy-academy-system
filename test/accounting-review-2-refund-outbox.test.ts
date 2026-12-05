// R2-06 real dispatcher regression — independent D1 file/fixture; fictional data only.
import { beforeAll,it } from 'vitest';
import { env,expect,resetFamilies,ctx,owner,active,invoice,receipt,close,snapshot,stmt,journal,issues,refundGate,apr,run } from './support/accounting-review-2';
import { record } from '../src/modules/billing/service';
import { createRefundApproval,recordRefund } from '../src/modules/billing/refunds';
import { backfillLedgerSource } from '../src/modules/billing/ledger-reconciliation';
import { sourceIssues } from '../src/modules/billing/ledger-legacy';
import { module } from '../src/modules/billing/module';
import { module as chatterModule } from '../src/modules/chatter/module';
import { buildRuntime } from '../src/worker/registry';
import { dispatchEvent } from '../src/worker/outbox';
import type { EventPayloads } from '../src/contracts/events';
let paymentId:string,v:{approval_id:string;idempotency_key:string};
beforeAll(async()=>{
 await resetFamilies();await active('invoice','payment','refund');await refundGate();const {f,id}=await invoice(undefined,'USD',false);await close('2026-01');
 const p=await record(ctx(),receipt(f,id,400));paymentId=p.payment_id;expect(await journal('payment',paymentId)).toMatchObject({posting_date:'2026-02-01'});await close('2026-02');
 const allocation=await stmt('SELECT id FROM payment_allocations WHERE payment_id=?1',paymentId).first<{id:string}>();if(!allocation)throw Error('missing refund allocation');
 const body={payment_id:paymentId,amount:100,currency:'USD',reason_code:'service_cancelled',allocations:[{allocation_id:allocation.id,amount:100}],idempotency_key:crypto.randomUUID(),requester_user_id:'u_admin'};
 const a=await createRefundApproval(ctx(owner),body);v={approval_id:a.approval_id,idempotency_key:body.idempotency_key};expect(await issues()).toEqual([]);await close('2026-03');
},120000);
it('R2-06 actual refund outbox handler cannot authorize deferral; retry and duplicate after authorized backfill are read-only',async()=>{
 // Independent file/fixture: no prior historical backfill or reopen can contaminate this oracle.
 expect(await stmt('SELECT COUNT(*) AS n FROM refunds WHERE payment_id=?1',paymentId).first()).toEqual({n:0});
 expect(await stmt("SELECT period FROM ledger_effective_period_locks WHERE period='2026-03'").first()).toEqual({period:'2026-03'});
 expect(await stmt("SELECT period FROM ledger_effective_period_locks WHERE period='2026-04'").first()).toBeNull();
 await run("UPDATE financial_source_types SET active=0 WHERE code='refund'");
 const r=await recordRefund(ctx(),v);await active('refund');
 expect(await stmt("SELECT active FROM financial_source_types WHERE code='refund'").first()).toEqual({active:1});
 expect(await stmt('SELECT created_at,amount,currency,credit_lot_id FROM refunds WHERE id=?1',r.refund_id).first()).toEqual({created_at:'2026-03-10T12:00:00.000Z',amount:100,currency:'USD',credit_lot_id:null});
 expect(await sourceIssues(env.DB,'refund',r.refund_id)).toEqual(['missing']);
 expect(await stmt("SELECT COUNT(*) AS n FROM journal_entries WHERE source_type='refund' AND source_id=?1",r.refund_id).first()).toEqual({n:0});
 expect(await stmt('SELECT id FROM refund_posting_deferrals WHERE refund_id=?1',r.refund_id).first()).toBeNull();
 const events=(await stmt("SELECT id,payload_json,status,attempts FROM events WHERE name='payment.refunded' AND json_extract(payload_json,'$.paymentId')=?1",paymentId).all<{id:string;payload_json:string;status:string;attempts:number}>()).results;
 expect(events).toHaveLength(1);const event=events[0]!;
 expect(event).toMatchObject({status:'pending',attempts:0});expect(JSON.parse(event.payload_json)).toMatchObject({paymentId,amountMinor:100,currency:'USD'});
 const rt=buildRuntime([module,chatterModule]),handler='billing.onLedgerPaymentRefunded';
 expect(rt.handlersByEvent.get('payment.refunded')?.map(b=>b.key)).toEqual([handler]);
 const done=async(id:string)=>stmt('SELECT handler FROM event_handlers_done WHERE event_id=?1 AND handler=?2',id,handler).first();expect(await done(event.id)).toBeNull();
 // Only outbox metadata may change on dispatch; the helper snapshot's final element is events.
 const financial=async()=> (await snapshot()).slice(0,-1);
 const before=await financial();
 expect(await dispatchEvent(env,rt,event.id,apr)).toBe('retry');expect(await done(event.id)).toBeNull();
 expect(await stmt('SELECT status,attempts,last_error FROM events WHERE id=?1',event.id).first()).toMatchObject({status:'failed',attempts:1,last_error:expect.stringContaining('closed refund period requires authorized legacy deferral')});
 expect(await financial()).toEqual(before);expect(await sourceIssues(env.DB,'refund',r.refund_id)).toEqual(['missing']);
 expect(await stmt("SELECT COUNT(*) AS n FROM journal_entries WHERE source_type='refund' AND source_id=?1",r.refund_id).first()).toEqual({n:0});expect(await stmt('SELECT id FROM refund_posting_deferrals WHERE refund_id=?1',r.refund_id).first()).toBeNull();
 const j=await backfillLedgerSource(ctx(owner,env.DB,apr),{source_type:'refund',source_id:r.refund_id});expect(j.inserted).toBe(true);
 expect(await journal('refund',r.refund_id)).toMatchObject({posting_date:'2026-04-01',currency:'USD'});
 expect(await stmt('SELECT journal_id,original_date,posting_date,reason_code FROM refund_posting_deferrals WHERE refund_id=?1',r.refund_id).first()).toEqual({journal_id:j.journal_id,original_date:'2026-03-10',posting_date:'2026-04-01',reason_code:'closed_period_late_refund'});
 await close('2026-04',apr);const stable=await financial();
 const retryAt=new Date(apr.getTime()+5*60_000);
 expect(await dispatchEvent(env,rt,event.id,apr)).toBe('skipped');expect(await financial()).toEqual(stable);
 expect(await dispatchEvent(env,rt,event.id,retryAt)).toBe('done');expect(await done(event.id)).toEqual({handler});expect(await financial()).toEqual(stable);
 expect(await dispatchEvent(env,rt,event.id,retryAt)).toBe('skipped');expect(await financial()).toEqual(stable);
 const c=ctx(owner,env.DB,apr),duplicate=c.tx.emit('payment.refunded',JSON.parse(event.payload_json) as EventPayloads['payment.refunded']);await c.tx.commit();
 const duplicateBaseline=await financial();expect(await dispatchEvent(env,rt,duplicate,apr)).toBe('done');expect(await done(duplicate)).toEqual({handler});expect(await financial()).toEqual(duplicateBaseline);
 expect(await issues()).toEqual([]);expect(await stmt("SELECT COUNT(*) AS n FROM journal_entries WHERE source_type='refund' AND source_id=?1",r.refund_id).first()).toEqual({n:1});
},120000);
