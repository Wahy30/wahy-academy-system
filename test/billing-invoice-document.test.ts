// Invoice image source: the stored record (issued invoice, lines, family, child, package) or a draft status. Fictional data.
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
import { overdueSummaryForAssistant } from '../src/modules/billing/queries';
import { runTool } from '../src/modules/assistant/tools';
import { ulid } from '../src/shared/ulid';
import { createCard,frt,resetFamilies } from './support/families-harness';
import { call } from './support/harness';
const at='2026-11-15T12:00:00.000Z',now=new Date(at),admin:Principal={kind:'user',userId:'u_admin',role:'admin'};
const ctx=(p:Principal=admin):Ctx=>({db:env.DB,now,auth:authorize(p,'billing.recordPayment')!,tx:new TxImpl({db:env.DB,module:def,actor:('user:'+(p as {userId:string}).userId) as never,now:()=>now})});
const run=(sql:string,...a:unknown[])=>env.DB.prepare(sql).bind(...a).run();
const owner:Principal={kind:'user',userId:'u_owner',role:'owner'};
async function fixture(){
  await resetFamilies();
  const src=await env.DB.prepare('SELECT active,updated_at FROM financial_source_types WHERE code=?1').bind('invoice').first<{active:number;updated_at:string}>();
  if(src&&src.active===0)await setFinancialSourceActive(ctx(owner),{source_type:'invoice',active:true,expected_updated_at:src.updated_at});
const f=(await createCard('+12025550171',{parent_name:'Fictional Parent'})).family.id,t=ulid(),c=ulid(),s=ulid();
  await run("INSERT INTO teachers(id,name,gender,max_weekly_minutes,created_at,updated_at) VALUES(?1,'Fake T','male',600,?2,?2)",t,at);
  await run("INSERT INTO children(id,family_id,name,created_at,updated_at) VALUES(?1,?2,'Fake Child',?3,?3)",c,f,at);
  await run("INSERT INTO subscriptions(id,child_id,family_id,teacher_id,package_id,agreed_amount,currency,start_date,schedule_tz,created_at,updated_at) VALUES(?1,?2,?3,?4,'pkg_m30_w2',1000,'USD','2026-01-01','Africa/Cairo',?5,?5)",s,c,f,t,at);
  return {family_id:f,period_start:'2026-01-01',period_end:'2026-02-01',due_date:'2026-01-05',currency:'USD',discount:{mode:'amount',value:100},lines:[{subscription_id:s,currency:'USD',amount:1000,discount:{mode:'amount',value:0}}]};
}
const doc=(id:string,role:'admin'|'owner'='admin')=>call(frt,'GET','/api/billing/invoices/'+id+'/document',{role});
it('rebuilds a past issued invoice from the stored record, and reports a draft as a draft',async()=>{
  const b=await fixture(),d=await createInvoiceDraft(ctx(),b as never),inv=await confirmInvoiceDraft(ctx(),{draft_id:d.draft_id});
  const r=await doc(inv.invoice_id);expect(r.status).toBe(200);expect(r.headers.get('cache-control')).toBe('no-store');
  const j=await r.json<{invoice:Record<string,unknown>;family_name:string;lines:Record<string,unknown>[]}>();
  expect(j.invoice).toMatchObject({id:inv.invoice_id,period_start:'2026-01-01',period_end:'2026-02-01',due_date:'2026-01-05',currency:'USD',subtotal:1000,discount_total:100,total:900});
  expect(j.family_name).toBe('Fictional Parent');
  // FIN-47: الخادم بيبعت مكوّنات السداد منفصلة (نقدي / رصيد أسرة / إشعار دائن) — صفر هنا لأن مفيش أي سداد،
  // والقيمة null لو مش متاحة، مش صفر مفترض.
  expect(j).toMatchObject({paid_amount:0,credit_applied:0,credit_note_reduction:0,remaining:900}); // read-only settlement: nothing paid yet, balance = total
  expect(j.lines).toEqual([expect.objectContaining({amount:1000,discount_amount:100,child_name:'Fake Child',package_key:'m30_w2'})]);
  expect((await doc(inv.invoice_id,'owner')).status).toBe(200);
  // service tokens never receive child names (audit #9); human admin/owner do
  const tr=await call(frt,'GET','/api/billing/invoices/'+inv.invoice_id+'/document',{token:'billing.read'});expect(tr.status).toBe(200); // قرار 5 ديسمبر: رمز الخدمة يترفض قبل قراءة الاسم
  expect(((await (await doc(inv.invoice_id,'owner')).json<{lines:{child_name:string}[]}>()).lines[0]).child_name).toBe('Fake Child');
  // Dot 11: الـ API نفسه مبيخرجش علامة الستر «[REDACTED]» خام — بتتحول لتسمية عربية آمنة قبل ما توصل لأي عميل (صورة/PDF/معاينة)
  await run("UPDATE children SET name='[REDACTED]' WHERE id=?1",(await env.DB.prepare('SELECT child_id AS id FROM subscriptions WHERE id=?1').bind(b.lines[0].subscription_id).first<{id:string}>())!.id);
  const erased=await (await doc(inv.invoice_id)).json<{lines:{child_name:string}[]}>();
  expect(erased.lines[0]!.child_name).toBe('مخفي بطلب صاحبه');
  expect(JSON.stringify(erased)).not.toContain('[REDACTED]');
  expect((await doc(ulid())).status).toBe(404);expect((await doc('bad')).status).toBe(400);
  // audit #13: the assistant's overdue total is the remaining balance, not the invoice total
  expect((await overdueSummaryForAssistant(env.DB,'2026-06-01')).map(r=>[r.n,Number(r.total)])).toEqual([[1,900]]);
  // Dot round 10: المساعد كان بيكوّن «1 فاتورة» — الجمع العربي الصح من نفس دالة الواجهة
  const overdueText=await runTool(env.DB,{id:'u_owner',role:'owner'},'overdue',{},now);
  expect(overdueText).toContain('فاتورة واحدة متأخرة');
  expect(overdueText).not.toMatch(/\d+ فاتورة/);
  const pid=ulid();
  await run("INSERT INTO payments(id,family_id,kind,amount,currency,paid_at,idempotency_key_hash,request_hash,created_at,updated_at,created_by) VALUES(?1,?2,'payment',300,'USD',?3,?4,?4,?3,?3,'user:u_admin')",pid,b.family_id,at,'a'.repeat(64));
  await run("INSERT INTO payment_allocations(id,payment_id,invoice_id,currency,amount,invoice_status_after,created_at,updated_at,created_by) VALUES(?1,?2,?3,'USD',300,'partial',?4,?4,'user:u_admin')",ulid(),pid,inv.invoice_id,at);
  await run("UPDATE invoices SET status='partial' WHERE id=?1",inv.invoice_id);
  expect((await overdueSummaryForAssistant(env.DB,'2026-06-01')).map(r=>[r.n,Number(r.total)])).toEqual([[1,600]]);
  // a draft (second, unconfirmed, other period) returns its status and no image data
  const d2=await createInvoiceDraft(ctx(),{...b,period_start:'2026-03-01',period_end:'2026-04-01',due_date:'2026-03-05'} as never);
  const rd=await doc(d2.draft_id);expect(rd.status).toBe(200);expect(await rd.json()).toEqual({draft:{status:'draft',invoice_id:null,family_id:b.family_id,reference:null}}); // المرجع من العمود بس (رِلي المنسق 7:35 م): مسودة جديدة بلا مرجع مخزن ← null، مفيش اشتقاق من المعرف؛ البديلة بتحمل مرجع الأصلية // family_id: زر «فتح شاشة الإصدار» في دايالوج المسودة محتاج يعرف الأسرة (طلب أحمد ٢:٢٠ ص)
  // open drafts list for the billing list: only the unconfirmed draft, never the confirmed one
  const open=d2;
  const lr=await call(frt,'GET','/api/billing/invoice-drafts',{role:'admin'});expect(lr.status).toBe(200);
  const lj=await lr.json<{rows:{id:string;status:string;family_name:string|null;total:number}[]}>();
  expect(lj.rows.map(x=>x.id)).toEqual([open.draft_id]);expect(lj.rows[0]).toMatchObject({status:'draft',family_name:'Fictional Parent',total:900});
  const il=await call(frt,'GET','/api/billing/invoices',{role:'admin'});expect((await il.json<{rows:{id:string}[]}>()).rows.map(x=>x.id)).not.toContain(open.draft_id);
  expect((await call(frt,'GET','/api/billing/invoice-drafts',{role:'sales'})).status).toBe(403);
  const docJ=async()=>(await doc(inv.invoice_id)).json<{family_name:string|null;family_name_state:string|null}>();
  // العقد الجديد (قرار 5 ديسمبر): المستند بيقرا اللقطة اللي اتكتبت وقت الإصدار، مش دليل الأسر الحيّ.
  expect(await docJ()).toMatchObject({family_name:'Fictional Parent',family_name_state:'named'});
  // المحاسب (معاه billing.read) بيشوف نفس اللقطة على المستند
  const acctDoc=await call(frt,'GET','/api/billing/invoices/'+inv.invoice_id+'/document',{role:'accountant'});
  expect(acctDoc.status).toBe(200);
  expect(await acctDoc.json<{family_name:string|null;family_name_state:string}>()).toMatchObject({family_name:'Fictional Parent',family_name_state:'named'});
  // (2) إعادة تسمية الأسرة بعد الإصدار مش بتغيّر المستند
  await run('UPDATE families SET parent_name=?1 WHERE id=?2','Renamed Later',b.family_id);
  expect(await docJ()).toMatchObject({family_name:'Fictional Parent',family_name_state:'named'});
  // (3) دمج الأسرة بعد الإصدار مش بيغيّر المستند — لا اسم الهدف ولا حالة «مخفي»
  const target=(await createCard('+12025550172',{parent_name:'Target Parent'})).family.id;
  await run('UPDATE families SET deleted_at=?1, merged_into_id=?2 WHERE id=?3',at,target,b.family_id);
  expect(await docJ()).toMatchObject({family_name:'Fictional Parent',family_name_state:'named'});
  // (5) رمز الخدمة بيترفض قبل قراءة أي اسم
  const svcR=await call(frt,'GET','/api/billing/invoices/'+inv.invoice_id+'/document',{token:'billing.read'});
  expect(svcR.status).toBe(200);
  const svcBody=JSON.stringify(await svcR.json());
  expect(svcBody).not.toContain('Fictional');
  expect(svcBody).not.toContain('Target');
  // (4) صف بلا لقطة بيقفل، ومفيش رجوع للاسم الحيّ
  await run('UPDATE invoices SET family_name_snapshot=NULL, family_name_state_snapshot=NULL WHERE id=?1',inv.invoice_id);
  expect(await docJ()).toMatchObject({family_name:null,family_name_state:null});
});



