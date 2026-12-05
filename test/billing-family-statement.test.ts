// كشف حساب الأسرة (أحمد 5 ديسمبر، المجموعة 1): قراءة واحدة لكل حركة الأسرة، والأرقام لكل عملة لوحدها. بيانات وهمية.
import { env } from 'cloudflare:test';
import { expect,it } from 'vitest';
import type { Principal } from '../src/contracts/api';
import { authorize } from '../src/worker/rbac';
import { TxImpl } from '../src/worker/tx';
import { def } from '../src/modules/billing/module';
import type { Ctx } from '../src/modules/billing/service';
import { createInvoiceDraft } from '../src/modules/billing/invoice-drafts';
import { confirmInvoiceDraft } from '../src/modules/billing/invoice-lifecycle';
import { setFinancialSourceActive } from '../src/modules/billing/ledger-catalog';
import { ulid } from '../src/shared/ulid';
import { createCard, frt, resetFamilies } from './support/families-harness';
import { call } from './support/harness';
const at='2026-11-15T12:00:00.000Z',now=new Date(at),admin:Principal={kind:'user',userId:'u_admin',role:'admin'};
const ctx=(p:Principal=admin):Ctx=>({db:env.DB,now,auth:authorize(p,'billing.recordPayment')!,tx:new TxImpl({db:env.DB,module:def,actor:('user:'+(p as {userId:string}).userId) as never,now:()=>now})});
const run=(sql:string,...a:unknown[])=>env.DB.prepare(sql).bind(...a).run();
const owner:Principal={kind:'user',userId:'u_owner',role:'owner'};
const statement=(id:string,role:'admin'|'owner'='admin')=>call(frt,'GET','/api/billing/families/'+id+'/statement',{role});
let cleaned=false,seq=0;
async function fixture(currency:'USD'|'EGP'='USD'){
  // الفواتير والدفعات بتشاور على الأسر، فتنضيف الكروت مرة واحدة في أول الاختبار بس.
  if(!cleaned){await resetFamilies();cleaned=true;}
  const phone='+12025550'+(170+seq++);
  const src=await env.DB.prepare('SELECT active,updated_at FROM financial_source_types WHERE code=?1').bind('invoice').first<{active:number;updated_at:string}>();
  if(src&&src.active===0)await setFinancialSourceActive(ctx(owner),{source_type:'invoice',active:true,expected_updated_at:src.updated_at});
  const f=(await createCard(phone,{parent_name:'Fictional Parent'})).family.id,t=ulid(),c=ulid(),s=ulid();
  await run("INSERT INTO teachers(id,name,gender,max_weekly_minutes,created_at,updated_at) VALUES(?1,'Fake T','male',600,?2,?2)",t,at);
  await run("INSERT INTO children(id,family_id,name,created_at,updated_at) VALUES(?1,?2,'Fake Child',?3,?3)",c,f,at);
  await run("INSERT INTO subscriptions(id,child_id,family_id,teacher_id,package_id,agreed_amount,currency,start_date,schedule_tz,created_at,updated_at) VALUES(?1,?2,?3,?4,'pkg_m30_w2',1000,?5,'2026-01-01','Africa/Cairo',?6,?6)",s,c,f,t,currency,at);
  const b={family_id:f,period_start:'2026-01-01',period_end:'2026-02-01',due_date:'2026-01-05',currency,discount:{mode:'amount',value:100},lines:[{subscription_id:s,currency,amount:1000,discount:{mode:'amount',value:0}}]};
  const d=await createInvoiceDraft(ctx(),b as never),inv=await confirmInvoiceDraft(ctx(),{draft_id:d.draft_id});
  return {family_id:f,invoice_id:inv.invoice_id};
}
it('lists the family invoices, payments and per-currency balance in one read',async()=>{
  const b=await fixture();
  const pid=ulid();
  await run("INSERT INTO payments(id,family_id,kind,amount,currency,paid_at,idempotency_key_hash,request_hash,created_at,updated_at,created_by) VALUES(?1,?2,'payment',300,'USD',?3,?4,?4,?3,?3,'user:u_admin')",pid,b.family_id,at,'b'.repeat(64));
  await run("INSERT INTO payment_allocations(id,payment_id,invoice_id,currency,amount,invoice_status_after,created_at,updated_at,created_by) VALUES(?1,?2,?3,'USD',300,'partial',?4,?4,'user:u_admin')",ulid(),pid,b.invoice_id,at);
  await run("UPDATE invoices SET status='partial' WHERE id=?1",b.invoice_id);
  const r=await statement(b.family_id);expect(r.status).toBe(200);expect(r.headers.get('cache-control')).toBe('no-store');
  const j=await r.json<{family:{id:string;name:string|null;state:string};invoices:{id:string;total:number;allocated:number;remaining:number;status:string;reference:string|null;posted_on:string|null}[];payments:{id:string;amount:number;reversed:boolean}[];credit_notes:unknown[];refunds:unknown[];reversals:unknown[];totals:{currency:string;invoiced:number;paid:number;credited:number;remaining:number;reversals:number}[];truncated:boolean}>();
  expect(j.family).toEqual({id:b.family_id,name:'Fictional Parent',state:'named'});
  expect(j.invoices).toHaveLength(1);
  expect(j.invoices[0]).toMatchObject({id:b.invoice_id,total:900,allocated:300,remaining:600,status:'partial'});
  expect(j.payments.map(p=>[p.id,p.amount,p.reversed])).toEqual([[pid,300,false]]);
  expect(j.totals).toEqual([{currency:'USD',invoiced:900,paid:300,credited:0,remaining:600,refunds:0,reversals:0,over_allocated:0}]);
  expect(j).toMatchObject({credit_notes:[],refunds:[],reversals:[],truncated:false});
  expect((await statement(b.family_id,'owner')).status).toBe(200);
  expect((await call(frt,'GET','/api/billing/families/'+b.family_id+'/statement',{token:'families.read'})).status).toBe(403);
  expect((await statement('bad')).status).toBe(400);
  expect((await statement(ulid())).status).toBe(404);
  await run('UPDATE families SET anonymized_at=?1 WHERE id=?2',at,b.family_id);
  expect((await statement(b.family_id)).status).toBe(404);
});
it('keeps currencies apart and never counts a void invoice as invoiced',async()=>{
  const usd=await fixture('USD');
  const t=ulid(),c=ulid(),s=ulid();
  await run("INSERT INTO teachers(id,name,gender,max_weekly_minutes,created_at,updated_at) VALUES(?1,'Fake T2','male',600,?2,?2)",t,at);
  await run("INSERT INTO children(id,family_id,name,created_at,updated_at) VALUES(?1,?2,'Fake Child 2',?3,?3)",c,usd.family_id,at);
  await run("INSERT INTO subscriptions(id,child_id,family_id,teacher_id,package_id,agreed_amount,currency,start_date,schedule_tz,created_at,updated_at) VALUES(?1,?2,?3,?4,'pkg_m30_w2',500,'EGP','2026-01-01','Africa/Cairo',?5,?5)",s,c,usd.family_id,t,at);
  const d=await createInvoiceDraft(ctx(),{family_id:usd.family_id,period_start:'2026-01-01',period_end:'2026-02-01',due_date:'2026-01-05',currency:'EGP',discount:{mode:'amount',value:0},lines:[{subscription_id:s,currency:'EGP',amount:500,discount:{mode:'amount',value:0}}]} as never);
  const inv=await confirmInvoiceDraft(ctx(),{draft_id:d.draft_id});
  let j=await (await statement(usd.family_id)).json<{totals:{currency:string;invoiced:number;remaining:number}[]}>();
  expect(j.totals.map(x=>[x.currency,x.invoiced,x.remaining])).toEqual([['EGP',500,500],['USD',900,900]]);
  // فاتورة ملغية (من غير مسودة مؤكدة) تفضل ظاهرة بعلامة «ملغي» لكن مابتتحسبش في المفوتر ولا في المتبقي.
  const voidId=ulid();
  await run("INSERT INTO invoices(id,family_id,period_start,period_end,due_date,currency,subtotal,discount_total,total,status,created_at,updated_at) VALUES(?1,?2,'2025-12-01','2026-01-01','2025-12-05','EGP',700,0,700,'void',?3,?3)",voidId,usd.family_id,at);
  j=await (await statement(usd.family_id)).json<{totals:{currency:string;invoiced:number;remaining:number}[]}>();
  const rows=await (await statement(usd.family_id)).json<{invoices:{id:string;status:string;remaining:number}[]}>();
  expect(j.totals.map(x=>[x.currency,x.invoiced,x.remaining])).toEqual([['EGP',500,500],['USD',900,900]]);
  expect(rows.invoices.find(i=>i.id===voidId)).toMatchObject({status:'void',remaining:0});
});
