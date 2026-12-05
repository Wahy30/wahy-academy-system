// «تمت المراجعة» (أحمد 5 ديسمبر، المجموعة 2): علامة مراجعة على الفاتورة الصادرة، مرة واحدة، وبصلاحية مستقلة. بيانات وهمية.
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
const review=(id:string,role:'admin'|'owner'|'sales'='admin',note?:string)=>call(frt,'POST','/api/billing/invoices/'+id+'/review',{role,body:note?{note}:{}});
async function fixture(){
  await resetFamilies();
  const src=await env.DB.prepare('SELECT active,updated_at FROM financial_source_types WHERE code=?1').bind('invoice').first<{active:number;updated_at:string}>();
  if(src&&src.active===0)await setFinancialSourceActive(ctx(owner),{source_type:'invoice',active:true,expected_updated_at:src.updated_at});
  const f=(await createCard('+12025550181',{parent_name:'Fictional Parent'})).family.id,t=ulid(),c=ulid(),s=ulid();
  await run("INSERT INTO teachers(id,name,gender,max_weekly_minutes,created_at,updated_at) VALUES(?1,'Fake T','male',600,?2,?2)",t,at);
  await run("INSERT INTO children(id,family_id,name,created_at,updated_at) VALUES(?1,?2,'Fake Child',?3,?3)",c,f,at);
  await run("INSERT INTO subscriptions(id,child_id,family_id,teacher_id,package_id,agreed_amount,currency,start_date,schedule_tz,created_at,updated_at) VALUES(?1,?2,?3,?4,'pkg_m30_w2',1000,'USD','2026-01-01','Africa/Cairo',?5,?5)",s,c,f,t,at);
  const b={family_id:f,period_start:'2026-01-01',period_end:'2026-02-01',due_date:'2026-01-05',currency:'USD',discount:{mode:'amount',value:100},lines:[{subscription_id:s,currency:'USD',amount:1000,discount:{mode:'amount',value:0}}]};
  const d=await createInvoiceDraft(ctx(),b as never),inv=await confirmInvoiceDraft(ctx(),{draft_id:d.draft_id});
  return {family_id:f,invoice_id:inv.invoice_id};
}
it('marks an issued invoice reviewed once, with a separate permission, and shows it on the invoice page',async()=>{
  const b=await fixture();
  // قبل المراجعة: الفعل ظاهر ومتاح للمالك، ومفيش علامة.
  const page0=await (await call(frt,'GET','/api/billing/invoices/'+b.invoice_id+'/page',{role:'owner'})).json<{review:unknown;actions:{review:{visible:boolean;allowed:boolean}}}>();
  expect(page0.review).toBeNull();expect(page0.actions.review).toMatchObject({visible:true,allowed:true});
  // مين معندوش billing.review (المبيعات) ميشوفش الفعل ولا يقدر ينادي الـroute.
  expect((await review(b.invoice_id,'sales')).status).toBe(403);
  // المبيعات ممعاهاش قراءة الفواتير أصلاً، فالصفحة نفسها مقفولة (403) — الفعل مش بيتبعت أبدًا.
  expect((await call(frt,'GET','/api/billing/invoices/'+b.invoice_id+'/page',{role:'sales'})).status).toBe(403);
  const r=await review(b.invoice_id,'admin','مراجعة أولى');expect(r.status).toBe(200);
  const j=await r.json<{invoice_id:string;reviewed_at:string;reviewed_by:string;note:string|null}>();
  expect(j).toMatchObject({invoice_id:b.invoice_id,reviewed_by:'user:u_admin',note:'مراجعة أولى'});
  expect(j.reviewed_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  // مرة واحدة بس: التاني تعارض، والعلامة بتظهر في صفحة الفاتورة والفعل بيقفل بسبب واضح.
  expect((await review(b.invoice_id)).status).toBe(409);
  const page1=await (await call(frt,'GET','/api/billing/invoices/'+b.invoice_id+'/page',{role:'owner'})).json<{review:{reviewed_at:string;reviewer_name:string|null}|null;actions:{review:{allowed:boolean;reason?:string}}}>();
  expect(page1.review?.reviewed_at).toBe(j.reviewed_at);
  expect(page1.actions.review).toMatchObject({allowed:false});
  expect(page1.actions.review.reason).toContain('اتراجعت');
  // السجل: المراجعة مسجلة كحدث على الفاتورة
  const audit=await env.DB.prepare("SELECT action FROM audit_log WHERE entity='invoices' AND entity_id=?1 AND action='review'").bind(b.invoice_id).first<{action:string}>();
  expect(audit?.action).toBe('review');
  // فاتورة ملغية مابتتراجعش
  const voidId=ulid();
  await run("INSERT INTO invoices(id,family_id,period_start,period_end,due_date,currency,subtotal,discount_total,total,status,created_at,updated_at) VALUES(?1,?2,'2025-12-01','2026-01-01','2025-12-05','USD',100,0,100,'void',?3,?3)",voidId,b.family_id,at);
  expect((await review(voidId)).status).toBe(409);
  expect((await review('bad')).status).toBe(400);
  expect((await review(ulid())).status).toBe(404);
});
