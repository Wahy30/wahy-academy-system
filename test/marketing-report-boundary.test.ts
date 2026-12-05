// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// reviewed by ChatGPT and Gemini only, not an independent human review
import { beforeAll,it } from 'vitest';
import { frt,req } from './support/families-harness';
import { env,expect,resetFamilies,active,invoice,receipt,ctx,stmt,snapshot,ulid,jan } from './support/accounting-review-2';
import { warmFunnel } from './support/daily-stats-harness';
import { record } from '../src/modules/billing/service';
import { CURRENCIES } from '../src/contracts/types';
const month='2026-01',range='?from=2026-01-01&to=2026-02-01',mq='?month='+month;
const sensitive=/"(?:invoice_id|payment_id|allocation_id|family_id|child_id|teacher_id|price_list_id|agreed_amount|amount|amount_minor|subtotal|discount_total|total|revenue|revenue_minor|net_cash_minor|net_revenue_minor|ltv_revenue|rate_per_hour|payroll_id|payroll_amount|paid_amount|outstanding|salary|journal_id|currency)"\s*:/i;
beforeAll(resetFamilies,120000);
it('marketing sees aggregate reports and native ad spend, never detailed revenue or teacher pay',async()=>{
  await active('invoice','payment');
  const inv=await invoice(undefined,'USD',false);
  const paid_at='2026-01-16T12:00:00.000Z';
  await record(ctx(undefined,env.DB,new Date(paid_at)),{...receipt(inv.f,inv.id,731,'USD'),paid_at});
  const sub=await stmt('SELECT id,teacher_id FROM subscriptions WHERE family_id=?1',inv.f).first<{id:string;teacher_id:string}>();
  expect(sub).not.toBeNull();
  const teacherId=sub!.teacher_id;
  const rates=await req('POST',`/teachers/${teacherId}/rates`,'owner',{rate_per_hour:12345,currency:'EGP',effective_from:'2026-01-01'});
  expect(rates.status).toBe(201);
  const pay=await req('POST','/billing/payroll','admin',{payroll:{teacher_id:teacherId,category_code:'teacher_pay',period_start:'2026-01-01',period_end:'2026-01-31',amount:54321,currency:'EGP'},idempotency_key:crypto.randomUUID()});
  expect(pay.status).toBe(200);
  const payrollId=pay.json.payroll_id;
  expect(typeof payrollId).toBe('string');
  for(const currency of CURRENCIES)await stmt('INSERT INTO ad_spend_daily(id,date,account,campaign_id,currency,spend,spend_charged,impressions,conversations,leads,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,10,4,2,?8,?8)',ulid(),'2026-01-14',currency.toLowerCase(),'101',currency,currency==='USD'?321:654,currency==='EGP'?654:null,jan.toISOString()).run();
  await warmFunnel('2026-01-01','2026-02-01');
  const ownerRates=await req('GET',`/teachers/${teacherId}/rates`,'owner');
  expect(ownerRates.status).toBe(200);expect(ownerRates.json.rates).toEqual(expect.arrayContaining([expect.objectContaining({rate_per_hour:12345,currency:'EGP'})]));
  const ownerPayroll=await req('GET','/billing/payroll','owner');
  expect(ownerPayroll.status).toBe(200);expect(JSON.stringify(ownerPayroll.json)).toContain(payrollId);expect(JSON.stringify(ownerPayroll.json)).toContain('"amount":54321');
  const ownerInvoices=await req('GET','/billing/invoices','owner');
  expect(ownerInvoices.status).toBe(200);expect(JSON.stringify(ownerInvoices.json)).toContain(inv.id);
  const before=await snapshot();
  const protectedReads=frt.routes.filter(({module,route})=>route.method==='GET'&&(module.def.name==='billing'||module.def.name==='teachers'||(module.def.name==='subscriptions'&&route.path!=='/subscriptions/hours')||/^\/imports(?:\/|$)/.test(route.path)||['/meta/connection','/reports/acquisition','/reports/decision-metrics'].includes(route.path)));
  expect(protectedReads.length).toBeGreaterThan(0);
  for(const {route} of protectedReads){
    const id=route.path.startsWith('/teachers/')?teacherId:route.path.startsWith('/billing/payroll/')?payrollId:route.path.startsWith('/subscriptions/')?sub!.id:inv.id;
    const query=route.path==='/reports/acquisition'?range:route.path==='/reports/decision-metrics'?mq:route.path==='/subscriptions/capacity'?'?teacher_id='+teacherId:'';
    const path=route.path.replace(/:[^/]+/g,id)+query;
    const r=await req('GET',path,'marketing');
    expect(r.status,path).toBe(403);expect(Object.keys(r.json),path).toEqual(['error']);expect(r.json.error.code,path).toBe('forbidden');
  }
  for(const path of ['/reports/funnel'+range,'/reports/hours'+mq,'/reports/stop-reasons'+mq,'/subscriptions/hours'+mq]){
    const r=await req('GET',path,'marketing');expect(r.status,path).toBe(200);
    const body=JSON.stringify(r.json);
    expect(body,path).not.toMatch(sensitive);expect(body,path).not.toContain(inv.id);expect(body,path).not.toContain(payrollId);
  }
  const ads=await req('GET','/meta/spend'+range,'marketing');
  expect(ads.status).toBe(200);
  expect(ads.json.rows).toEqual(expect.arrayContaining([expect.objectContaining({currency:'USD',spend:321}),expect.objectContaining({currency:'EGP',spend:654})]));
  expect(JSON.stringify(ads.json)).not.toMatch(/"(?:revenue|rate_per_hour|payroll_id|agreed_amount)"\s*:/);
  // مراجعة التوقعات (4 Dec 2026): أول مُصدِّر في النظام هو تصدير دفتر الحركات — صلاحية `export.full` لوحدها،
  // وبوابة قراءة الدفتر (gate X). التسويق ممنوع منه، وأي مُصدِّر جديد لازم مراجعة توقعات صريحة زي دي.
  const exporters=frt.routes.filter(({route})=>route.permission.startsWith('export.')||/(?:^|\/)exports?(?:\/|$)/.test(route.path));
  expect(exporters.map(({route})=>`${route.method} ${route.path} ${route.permission}`)).toEqual(['GET /billing/ledger/reports/export export.full']);
  const exportTry=await req('GET','/billing/ledger/reports/export?kind=trial_balance&currency=USD&period_start=2026-01-01&period_end=2026-02-01&format=csv','marketing');
  expect(exportTry.status).toBe(403);expect(exportTry.json.error.code).toBe('forbidden');
  expect(await snapshot()).toEqual(before);
},120000);
