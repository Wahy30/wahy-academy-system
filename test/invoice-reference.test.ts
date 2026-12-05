// 0137: المرجع المخزن — رقم واحد في كل الشاشات (قايمة/مستند/مسودة). قرار محاسبي 4 Dec 2026: إعادة الإصدار بعد الإرجاع
// لمسودة بتاخد رقم جديد من المسلسل، والأصلية بتفضل مسودة ملغاة برقمها القديم. بيانات وهمية.
import { env } from 'cloudflare:test';
import { expect,it } from 'vitest';
import type { Principal } from '../src/contracts/api';
import { authorize } from '../src/worker/rbac';
import { TxImpl } from '../src/worker/tx';
import { def } from '../src/modules/billing/module';
import type { Ctx } from '../src/modules/billing/service';
import { cancelInvoiceDraft,createInvoiceDraft } from '../src/modules/billing/invoice-drafts';
import { confirmInvoiceDraft,returnInvoiceToDraft } from '../src/modules/billing/invoice-lifecycle';
import { setFinancialSourceActive } from '../src/modules/billing/ledger-catalog';
import { ulid } from '../src/shared/ulid';
import { createCard,frt,resetFamilies } from './support/families-harness';
import { call } from './support/harness';

const at='2026-01-15T12:00:00.000Z',now=new Date(at);
const admin:Principal={kind:'user',userId:'u_admin',role:'admin'},owner:Principal={kind:'user',userId:'u_owner',role:'owner'};
const ctx=(p:Principal=admin):Ctx=>({db:env.DB,now,auth:authorize(p,'billing.recordPayment')!,tx:new TxImpl({db:env.DB,module:def,actor:('user:'+(p as {userId:string}).userId) as never,now:()=>now})});
const run=(sql:string,...a:unknown[])=>env.DB.prepare(sql).bind(...a).run();
const one=<T>(sql:string,...a:unknown[])=>env.DB.prepare(sql).bind(...a).first<T>();
let seq=0,booted=false;
async function enable(code:string){const s=await one<{active:number;updated_at:string}>('SELECT active,updated_at FROM financial_source_types WHERE code=?1',code);if(s&&s.active===0)await setFinancialSourceActive(ctx(owner),{source_type:code,active:true,expected_updated_at:s.updated_at});}
async function fixture(){
  if(!booted){booted=true;await resetFamilies();} // مرة واحدة بس: بعد أول قيد مالي بيكسر المفاتيح الأجنبية — والصفوف القديمة مش بتأثر لأن كل اختبار بيدور بالمعرف
  await enable('invoice');await enable('journal_reversal');
  const f=(await createCard('+121355502'+(10+(seq++)))).family.id,t=ulid(),c=ulid(),s=ulid();
  await run("INSERT INTO teachers(id,name,gender,max_weekly_minutes,created_at,updated_at) VALUES(?1,'Fake T','male',600,?2,?2)",t,at);
  await run("INSERT INTO children(id,family_id,name,created_at,updated_at) VALUES(?1,?2,'Fake Child',?3,?3)",c,f,at);
  await run("INSERT INTO subscriptions(id,child_id,family_id,teacher_id,package_id,agreed_amount,currency,start_date,schedule_tz,created_at,updated_at) VALUES(?1,?2,?3,?4,'pkg_m30_w2',1000,'USD','2026-01-01','Africa/Cairo',?5,?5)",s,c,f,t,at);
  return {family_id:f,period_start:'2026-01-01',period_end:'2026-02-01',due_date:'2026-01-05',currency:'USD',discount:{mode:'amount',value:100},lines:[{subscription_id:s,currency:'USD',amount:1000,discount:{mode:'amount',value:0}}]};
}
const storedRef=async(id:string)=>(await one<{reference:string|null}>('SELECT reference FROM invoices WHERE id=?1',id))!.reference!;
const SEQ=/^INV\/\d{4}\/\d{5}$/; // 0140: الصيغة الجديدة INV/سنة القاهرة/تسلسل×5
const doc=async(id:string)=>(await (await call(frt,'GET','/api/billing/invoices/'+id+'/document',{role:'admin'})).json()) as Record<string,never>;
const list=async()=>((await (await call(frt,'GET','/api/billing/invoices',{role:'admin'})).json()) as {rows:{id:string;reference?:string|null;origin_invoice_id?:string|null;status:string}[]}).rows;
const drafts=async()=>((await (await call(frt,'GET','/api/billing/invoice-drafts',{role:'admin'})).json()) as {rows:{id:string;reference?:string|null;returned?:boolean;origin_invoice_id?:string|null}[]}).rows;
const correction=(id:string)=>({draft_id:id,reason_code:'correction'});

it('first issue stores its own reference once; document and list read the same value',async()=>{
  const b=await fixture(),d=await createInvoiceDraft(ctx(),b as never),inv=await confirmInvoiceDraft(ctx(),{draft_id:d.draft_id});
  expect(await one<{reference:string|null}>('SELECT reference FROM invoice_drafts WHERE id=?1',d.draft_id)).toMatchObject({reference:null});
  const ref1=await storedRef(inv.invoice_id);
  expect(ref1).toMatch(SEQ); // تسلسلي مخزن وقت الإصدار، مش مشتق من المعرف (رِلي المنسق 8:03 م)
  expect((await doc(inv.invoice_id) as never as {reference:string}).reference).toBe(ref1);
  const row=(await list()).find(r=>r.id===inv.invoice_id)!;
  expect(row.reference).toBe(ref1);expect(row.origin_invoice_id??inv.invoice_id).toBe(inv.invoice_id); // أول إصدار: أول فاتورة مؤكدة في سلسلته هي نفسه — الزر بيظهر بس لما تختلف
});

it('return-to-draft then reissue: the replacement gets a new number, the original keeps its own as a cancelled reference',async()=>{
  const b=await fixture(),d=await createInvoiceDraft(ctx(),b as never),inv=await confirmInvoiceDraft(ctx(),{draft_id:d.draft_id});
  const ref=await storedRef(inv.invoice_id);
  const ret=await returnInvoiceToDraft(ctx(),correction(d.draft_id));expect(ret.invoice_id).toBe(inv.invoice_id);
  // قرار 4 Dec 2026: المسودة البديلة بتبدأ **بلا رقم** — الرقم بيتخصّص وقت الإصدار من المسلسل.
  expect(await one<{reference:string|null}>('SELECT reference FROM invoice_drafts WHERE id=?1',ret.draft_id!)).toMatchObject({reference:null});
  const drow=(await drafts()).find(r=>r.id===ret.draft_id)!;
  expect(drow).toMatchObject({reference:null,returned:true,origin_invoice_id:inv.invoice_id}); // البديلة بتشاور على الأصل
  expect((await doc(ret.draft_id!) as never as {draft:{reference:string|null}}).draft.reference).toBeNull();
  // الأصلية الملغاة بتتخبى من القايمة طالما في حامل حي — بس مستندها لسه متاح برقمه القديم
  expect((await list()).some(r=>r.id===inv.invoice_id)).toBe(false);
  expect((await doc(inv.invoice_id) as never as {reference:string}).reference).toBe(ref);
  // حدث reissue على الأصلية بيربطها بالمسودة البديلة وبيسجّل رقم الأصل (مرجع النسخة الملغاة)
  const reissue=await one<{action:string;after_json:string}>("SELECT action,after_json FROM audit_log WHERE entity='invoices' AND entity_id=?1 AND action='reissue'",inv.invoice_id);
  expect(reissue).not.toBeNull();expect(JSON.parse(reissue!.after_json)).toMatchObject({draft_id:ret.draft_id,reference:ref});
  // الإصدار الجديد: رقم مختلف، والمسلسل زاد واحد بالظبط، والأصل فاضل برقمه وحالته ملغاة
  const inv2=await confirmInvoiceDraft(ctx(),{draft_id:ret.draft_id!});expect(inv2.invoice_id).not.toBe(inv.invoice_id);
  const ref2=await storedRef(inv2.invoice_id);
  expect(ref2).toMatch(SEQ);expect(ref2).not.toBe(ref);
  expect(Number(ref2.slice(-5))).toBe(Number(ref.slice(-5))+1);
  expect((await doc(inv2.invoice_id) as never as {reference:string}).reference).toBe(ref2);
  expect(await storedRef(inv.invoice_id)).toBe(ref);
  expect((await one<{status:string}>('SELECT status FROM invoices WHERE id=?1',inv.invoice_id))!.status).toBe('void');
  const rows2=await list(),row2=rows2.find(r=>r.id===inv2.invoice_id)!;
  expect(row2).toMatchObject({reference:ref2,origin_invoice_id:inv.invoice_id}); // البديلة لسه بتشاور على الأصل
  expect(rows2.some(r=>r.id===inv.invoice_id)).toBe(false);
  // مفيش رقمين مستندين مختلفين بنفس الرقم في أي حالة
  const dupes=await one<{n:number}>("SELECT COUNT(*) AS n FROM (SELECT reference FROM invoices WHERE reference IS NOT NULL GROUP BY reference HAVING COUNT(*)>1)");
  expect(dupes!.n).toBe(0);
  // سجل التغييرات (للمالك): أحداث كل فاتورة بمرجعها المخزن — والأصل والبديلة بمرجعين مختلفين
  const audit=((await (await call(frt,'GET','/api/billing/ledger/audit?limit=100',{role:'owner'})).json()) as {events:{entity:string;action:string;reference?:string|null;after:Record<string,unknown>|null}[]}).events;
  const mine=audit.filter(e=>e.entity==='invoices'&&(e.reference===ref||e.reference===ref2));
  expect(mine.map(e=>e.action).sort()).toEqual(['create','create','reissue','return_to_draft']);
  const reissueEv=mine.find(e=>e.action==='reissue')!;
  expect(reissueEv.after).toMatchObject({draft_id:ret.draft_id,reference:ref});
  // P10 (QA 5 ديسمبر): حفظ المسودة بقى حدث ظاهر في السجل، مش مخفي.
  expect(audit.find(e=>e.entity==='invoice_drafts')).toBeDefined();
});

it('cancelling the replacement draft brings the voided original back into the list (no row disappears silently)',async()=>{
  const b=await fixture(),d=await createInvoiceDraft(ctx(),b as never),inv=await confirmInvoiceDraft(ctx(),{draft_id:d.draft_id});
  const ret=await returnInvoiceToDraft(ctx(),correction(d.draft_id));
  expect((await list()).some(r=>r.id===inv.invoice_id)).toBe(false);
  await cancelInvoiceDraft(ctx(),correction(ret.draft_id!));
  const row=(await list()).find(r=>r.id===inv.invoice_id)!;
  expect(row.status).toBe('void');expect(row.reference).toBe(await storedRef(inv.invoice_id));
});

// 0140 (أحمد 12:48 ص): الشاشة بتقبل رقم الفاتورة بدل المعرّف الداخلي — القايمة بتتفلتر بالرقم المخزّن.
it('the invoice list can be looked up by the stored reference instead of the internal id',async()=>{
  const b=await fixture(),d=await createInvoiceDraft(ctx(),b as never),inv=await confirmInvoiceDraft(ctx(),{draft_id:d.draft_id});
  const ref=await storedRef(inv.invoice_id);
  const hit=await call(frt,'GET','/api/billing/invoices?reference='+encodeURIComponent(ref),{role:'admin'});
  expect(hit.status).toBe(200);
  expect(((await hit.json()) as {rows:{id:string;reference:string}[]}).rows).toMatchObject([{id:inv.invoice_id,reference:ref}]);
  // رقم مش موجود: نتيجة فاضية (مش خطأ)، عشان الشاشة تقول «مفيش فاتورة بالرقم ده».
  const miss=await call(frt,'GET','/api/billing/invoices?reference='+encodeURIComponent('INV/2099/99999'),{role:'admin'});
  expect(miss.status).toBe(200);expect(((await miss.json()) as {rows:unknown[]}).rows).toEqual([]);
  // أي شكل تاني للرقم = 400 (مش بحث حر في المعرّفات).
  expect((await call(frt,'GET','/api/billing/invoices?reference=nope',{role:'admin'})).status).toBe(400);
  expect((await call(frt,'GET','/api/billing/payments?reference='+encodeURIComponent(ref),{role:'admin'})).status).toBe(400);
});

// مرآة rollback-0137.sql المسلّم للمنسق + تراجع 0140 — لو الملف اتغير حدّث الاختبار ده. لازم يفضل آخر اختبار في الملف: بيسقط الأعمدة.
// تراجع 0140 أولًا بالترتيب العكسي: الـ view والفهرسين بيستخدموا reference/journal، وحارس الإشعارات المتراخي بيرجع لصيغة 0037 الصارمة.
it('فلتر «ملغاة» بيعرض الأصلية اللي اترجعت لمسودة بعلامة بديلتها، والقايمة الافتراضية بتفضل مخبيّاها', async () => {
  const b = await fixture(), d = await createInvoiceDraft(ctx(), b as never), inv = await confirmInvoiceDraft(ctx(), { draft_id: d.draft_id });
  const ref = await storedRef(inv.invoice_id);
  const ret = await returnInvoiceToDraft(ctx(), correction(d.draft_id));
  const inv2 = await confirmInvoiceDraft(ctx(), { draft_id: ret.draft_id! });
  const ref2 = await storedRef(inv2.invoice_id);
  const voidRows = async () => ((await (await call(frt, 'GET', '/api/billing/invoices?status=void', { role: 'admin' })).json()) as { rows: { id: string; reference?: string | null; status: string; was_returned?: number | boolean; replacement_reference?: string | null }[] }).rows;
  // القايمة الافتراضية: لسه مخبيّة، عشان مفيش صف مكرر بيزحمها.
  expect((await list()).some((r) => r.id === inv.invoice_id)).toBe(false);
  // فلتر «ملغاة»: الأصلية ظاهرة برقمها وبعلامة إنها اترجعت، ومعاها رقم بديلتها.
  const orig = (await voidRows()).find((r) => r.id === inv.invoice_id)!;
  expect(orig).toMatchObject({ reference: ref, status: 'void', was_returned: 1, replacement_reference: ref2 });
  // والبديلة الحيّة مش داخلة في «ملغاة».
  expect((await voidRows()).some((r) => r.id === inv2.invoice_id)).toBe(false);
});

it('rollback drops the additive columns cleanly',async()=>{
  const cols=async(t:string)=>((await env.DB.prepare('PRAGMA table_info('+t+')').all<{name:string}>()).results.map(r=>r.name));
  expect(await cols('invoices')).toContain('reference');expect(await cols('invoice_drafts')).toContain('reference');
  await run('DROP VIEW IF EXISTS invoice_number_gaps');
  await run('DROP INDEX IF EXISTS uq_invoices_journal_reference');
  await run('DROP INDEX IF EXISTS uq_credit_notes_journal_reference');
  await run('DROP TRIGGER IF EXISTS billing_credit_notes_no_update');
  await run("CREATE TRIGGER billing_credit_notes_no_update BEFORE UPDATE ON credit_notes BEGIN SELECT RAISE(ABORT,'billing_credit_immutable'); END");
  await run('ALTER TABLE credit_notes DROP COLUMN reference');
  await run('ALTER TABLE invoices DROP COLUMN journal');await run('ALTER TABLE credit_notes DROP COLUMN journal');
  await run('ALTER TABLE invoices DROP COLUMN reference');await run('ALTER TABLE invoice_drafts DROP COLUMN reference');
  expect(await cols('invoices')).not.toContain('reference');expect(await cols('invoice_drafts')).not.toContain('reference');
  expect(await cols('invoices')).not.toContain('journal');expect(await cols('credit_notes')).not.toContain('journal');
  expect(await cols('credit_notes')).not.toContain('reference');
});
