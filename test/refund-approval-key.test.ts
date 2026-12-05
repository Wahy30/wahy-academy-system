// بند 2 من round62 (رِلي المنسق 4:47:39 م) بعد تصحيح دوت على 90d5c7b (رِلي 5:15:47 م): مفتاح الاعتماد يتولّد مرة واحدة عند فتح نموذج المرتجع (مش من المحتوى) — إعادة الإرسال بعد timeout بترجع نفس الاعتماد، وفتحة جديدة بنفس البيانات بتاخد مفتاح جديد واعتماد جديد مسموح. بيانات وهمية فقط.
import { env } from 'cloudflare:test';
import { beforeAll,expect,it } from 'vitest';
import type { Principal } from '../src/contracts/api';
import { authorize } from '../src/worker/rbac';
import { TxImpl } from '../src/worker/tx';
import { def } from '../src/modules/billing/module';
import { record,type Ctx } from '../src/modules/billing/service';
import { createRefundApproval,recordRefund,REFUND_ENABLE_KEY } from '../src/modules/billing/refunds';
import { setFinancialSourceActive } from '../src/modules/billing/ledger-catalog';
import { ulid } from '../src/shared/ulid';
import { createCard,resetFamilies } from './support/families-harness';

const at='2026-01-15T12:00:00.000Z',now=new Date(at);
const owner:Principal={kind:'user',userId:'u_owner',role:'owner'};
function ctx(p:Principal=owner):Ctx{
  return {db:env.DB,now,auth:authorize(p,'billing.recordPayment')!,tx:new TxImpl({db:env.DB,module:def,actor:p.kind==='user'?`user:${p.userId}`:`service:${p.tokenId}`,now:()=>now})};
}
const stmt=(sql:string,...args:unknown[])=>env.DB.prepare(sql).bind(...args);
const run=(sql:string,...args:unknown[])=>stmt(sql,...args).run();
beforeAll(resetFamilies,120000);
async function setup(){
  for(const s of ['invoice','payment','payment_reversal','refund','journal_reversal']){
    const r=await stmt('SELECT active,updated_at FROM financial_source_types WHERE code=?1',s).first<{active:number;updated_at:string}>();if(!r)throw Error('missing source');
    if(!r.active)await setFinancialSourceActive(ctx(),{source_type:s,active:true,expected_updated_at:r.updated_at});
  }
  if(!(await stmt('SELECT 1 FROM settings WHERE key=?1 AND deleted_at IS NULL',REFUND_ENABLE_KEY).first()))await run('INSERT INTO settings(id,key,value_json,created_at,updated_at) VALUES(?1,?2,?3,?4,?4)',ulid(),REFUND_ENABLE_KEY,'true',at);
}
async function legacyPayment(){
  const f=(await createCard('+1214555'+String(Math.floor(Math.random()*9000)+1000))).family.id,ids=[ulid(),ulid()];
  for(const [i,total] of [600,400].entries())await run("INSERT INTO invoices(id,family_id,period_start,period_end,due_date,currency,subtotal,discount_total,total,status,created_at,updated_at) VALUES(?1,?2,'2026-01-01','2026-02-01','2026-01-05','USD',?3,0,?3,'open',?4,?4)",ids[i],f,total,at);
  const payment=await record(ctx(),{family_id:f,amount:1000,currency:'USD',paid_at:at,idempotency_key:crypto.randomUUID(),allocations:ids.map((invoice_id,i)=>({invoice_id,amount:i===0?600:400}))});
  const allocations=(await stmt('SELECT id,amount FROM payment_allocations WHERE payment_id=?1 ORDER BY amount DESC',payment.payment_id).all<{id:string;amount:number}>()).results;
  return {paymentId:payment.payment_id,allocations};
}

it('retry after timeout with the same mount key returns the same approval; a fresh form session with the same facts gets a new approval',async()=>{
  await setup();
  const {paymentId,allocations}=await legacyPayment();
  // فتحة أولى: مفتاح واحد، إرسال ثم timeout ثم إعادة بنفس المفتاح.
  const mountKey=crypto.randomUUID();
  const body={payment_id:paymentId,amount:300,currency:'USD',reason_code:'service_cancelled',requester_user_id:'u_admin',idempotency_key:mountKey,allocations:[{allocation_id:allocations[0]!.id,amount:300}]};
  const first=await createRefundApproval(ctx(),body);
  expect(await createRefundApproval(ctx(),body)).toEqual(first);
  expect((await stmt('SELECT COUNT(*) n FROM refund_approvals WHERE payment_id=?1',paymentId).first<{n:number}>())!.n).toBe(1);
  // فتحة جديدة بنفس البيانات بالظبط: مفتاح جديد = اعتماد جديد مسموح (الغطاء 600 لسه فيه 300).
  const second=await createRefundApproval(ctx(),{...body,idempotency_key:crypto.randomUUID()});
  expect(second.approval_id).not.toBe(first.approval_id);
  // وحارس التغطية بيقبض لو الفتحة الجديدة هتتجاوز الغطاء.
  await expect(createRefundApproval(ctx(),{...body,amount:600,idempotency_key:crypto.randomUUID(),allocations:[{allocation_id:allocations[0]!.id,amount:600}]})).rejects.toMatchObject({code:'conflict'});
},120000);

it('المرتجع ينفّذه نفس الموظف المسمّى وبنفس مفتاح الموافقة — والرسالة تقول اسمه',async()=>{
  await setup();
  const {paymentId,allocations}=await legacyPayment();
  const key=crypto.randomUUID();
  const appr=await createRefundApproval(ctx(),{payment_id:paymentId,amount:300,currency:'USD',reason_code:'service_cancelled',requester_user_id:'u_admin',idempotency_key:key,allocations:[{allocation_id:allocations[0]!.id,amount:300}]});
  // منفّذ مختلف عن المسمّى: سبب منفصل ورسالة فيها الاسم
  const admin:Principal={kind:'user',userId:'u_admin',role:'admin'};
  let msg='';
  try{await recordRefund(ctx(owner),{approval_id:appr.approval_id,idempotency_key:key});throw Error('expected rejection');}
  catch(e){const err=e as {code?:string;reasonCode?:string;message?:string};expect(err.code).toBe('conflict');expect(err.reasonCode).toBe('refund_approval_unavailable');msg=err.message??'';}
  const name=(await stmt('SELECT name FROM users WHERE id=?1','u_admin').first<{name:string|null}>())?.name;
  if(name)expect(msg).toContain(name);
  // نفس المسمّى بمفتاح مختلف: نفس السبب (الربط بمفتاح الموافقة)
  await expect(recordRefund(ctx(admin),{approval_id:appr.approval_id,idempotency_key:crypto.randomUUID()})).rejects.toMatchObject({code:'conflict',reasonCode:'refund_approval_unavailable'});
},120000);
