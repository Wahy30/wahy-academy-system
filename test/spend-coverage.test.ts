import { beforeAll,expect,it } from 'vitest';
import { monthDayCoverage,monthDayCoverageBatch,dayCoverageBasis } from '../src/modules/reports/spend-coverage';
import { acquisitionQuery } from '../src/modules/reports/acquisition';
import { env,resetFamilies,stmt,run,rows,ulid } from './support/accounting-review-2';
import { req } from './support/families-harness';

const now=new Date('2026-05-02T12:00:00.000Z'),at=now.toISOString(),basis=dayCoverageBasis;
const insert=(day:string,account:'usd'|'egp',spend:number,conversations:number,leads:number,campaign='101')=>stmt(
  'INSERT INTO ad_spend_daily(id,date,account,campaign_id,currency,spend,spend_charged,impressions,conversations,leads,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,10,?8,?9,?10,?10)',
  ulid(),day,account,campaign,account==='usd'?'USD':'EGP',spend,account==='egp'?spend+100:null,conversations,leads,at);
const day=(month:string,i:number)=>month+'-'+String(i).padStart(2,'0');
async function fill(month:string,n:number,account:'usd'|'egp',spend=0,conversations=0,leads=0){
  for(let i=1;i<=n;i+=10)await env.DB.batch(Array.from({length:Math.min(10,n-i+1)},(_,j)=>insert(day(month,i+j),account,spend,conversations,leads)));
}
const report=(from:string,to:string,clock=now)=>acquisitionQuery(env.DB,from,to,clock);
type Report=Awaited<ReturnType<typeof report>>;
const metric=(r:Report,currency:string,key='meta_cost_per_conversation')=>r.metrics.find(v=>v.metric_key===key&&v.currency===currency);
const snapshot=()=>Promise.all(['ad_spend_daily','ad_spend_entries','journal_entries','audit_log','events','jobs'].map(rows));
beforeAll(resetFamilies,120000);

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
it.sequential('31 distinct days per account, not row count: automatic availability and soft deletion',async()=>{
  await fill('2026-01',30,'usd',5,2,1);
  await insert('2026-01-01','usd',5,2,1,'102').run();
  await insert('2026-02-01','usd',999,99,99).run(); // out-of-month
  const coverage=()=>monthDayCoverage(env.DB,'usd','2026-01',now),read=()=>report('2026-01-01','2026-02-01');
  expect(await coverage()).toEqual({day_coverage_complete:false,observed_days:30,expected_days:31,basis,reason_code:'incomplete_period'});
  expect(metric(await read(),'USD')).toMatchObject({availability:'unavailable',reason_code:'incomplete_period',spend_minor:null,conversations:null,cost_per_conversation_minor:null,observed_days:30,basis});
  expect(metric(await read(),'EGP')).toMatchObject({availability:'unavailable',reason_code:'missing_source',spend_minor:null,basis});
  await insert('2026-01-31','usd',0,0,0).run(); // explicit zero day
  expect(await coverage()).toEqual({day_coverage_complete:true,observed_days:31,expected_days:31,basis,reason_code:null});
  const before=await snapshot(),r=await read();
  expect(metric(r,'USD')).toMatchObject({availability:'available',reason_code:null,spend_minor:155,conversations:62,n:62,cost_per_conversation_minor:3,observed_days:31,basis});
  expect(metric(r,'USD','meta_cost_per_lead')).toMatchObject({availability:'available',reason_code:null,spend_minor:155,leads:31,cost_per_lead_minor:5,basis});
  expect(metric(r,'EGP')).toMatchObject({availability:'unavailable',reason_code:'missing_source',spend_minor:null});
  expect(metric(await report('2026-01-01','2026-01-31'),'USD')).toMatchObject({availability:'unavailable',reason_code:'incomplete_period',spend_minor:null});
  const http=await req('GET','/reports/acquisition?from=2026-01-01&to=2026-02-01','admin');
  expect(http.status).toBe(200);expect(metric(http.json,'USD')).toMatchObject({cost_per_conversation_minor:3,basis:'day_coverage_assumed_complete'});
  expect(await snapshot()).toEqual(before);
  await run("UPDATE ad_spend_daily SET deleted_at=?1 WHERE date='2026-01-31' AND account='usd'",at);
  expect(await coverage()).toMatchObject({day_coverage_complete:false,observed_days:30,reason_code:'incomplete_period'});
  expect(metric(await read(),'USD')).toMatchObject({availability:'unavailable',spend_minor:null,cost_per_conversation_minor:null});
  await run("UPDATE ad_spend_daily SET deleted_at=NULL WHERE date='2026-01-31' AND account='usd'");
  expect(await coverage()).toMatchObject({day_coverage_complete:true});
  expect(metric(await read(),'USD')).toMatchObject({availability:'available',cost_per_conversation_minor:3});
},120000);

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
it.sequential('28/29/30-day months, native currency, zero denominator and Cairo summer month boundary',async()=>{
  await fill('2026-02',28,'egp',9,3,0);await fill('2024-02',29,'egp',0,2,1);await fill('2026-04',30,'egp',0,2,1);
  expect(await monthDayCoverage(env.DB,'egp','2026-02',now)).toMatchObject({day_coverage_complete:true,expected_days:28});
  const feb=await report('2026-02-01','2026-03-01');
  expect(metric(feb,'EGP')).toMatchObject({availability:'available',spend_minor:252,conversations:84,cost_per_conversation_minor:3,basis});
  expect(metric(feb,'EGP','meta_cost_per_lead')).toMatchObject({availability:'unavailable',reason_code:'zero_denominator',spend_minor:252,leads:0,cost_per_lead_minor:null});
  expect(await monthDayCoverage(env.DB,'egp','2024-02',now)).toMatchObject({day_coverage_complete:true,expected_days:29});
  expect(metric(await report('2024-02-01','2024-03-01'),'EGP')).toMatchObject({availability:'available',spend_minor:0,cost_per_conversation_minor:0});
  const boundary=new Date('2026-04-30T21:00:00.000Z'),early=new Date(boundary.getTime()-1);
  expect(await monthDayCoverage(env.DB,'egp','2026-04',early)).toMatchObject({day_coverage_complete:false,observed_days:30,expected_days:30,reason_code:'incomplete_period'});
  expect(metric(await report('2026-04-01','2026-05-01',early),'EGP')).toMatchObject({availability:'unavailable',reason_code:'incomplete_period',spend_minor:null});
  expect(await monthDayCoverage(env.DB,'egp','2026-04',boundary)).toMatchObject({day_coverage_complete:true,expected_days:30});
  expect(metric(await report('2026-04-01','2026-05-01',boundary),'EGP')).toMatchObject({availability:'available',spend_minor:0,cost_per_conversation_minor:0});
  expect(await monthDayCoverage(env.DB,'egp','2026-05',now)).toMatchObject({day_coverage_complete:false,reason_code:'missing_source'});
  for(const month of ['2026-2','2026-00','2026-13','9999-12'])await expect(monthDayCoverage(env.DB,'usd',month,now)).rejects.toMatchObject({code:'validation'});
  await expect(monthDayCoverage(env.DB,'eur' as 'usd','2026-01',now)).rejects.toMatchObject({code:'validation'});
},120000);

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
it.sequential('stored hierarchy corruption still conflicts even when every day is present',async()=>{
  await fill('2026-03',31,'usd',5,2,1);
  await insert('2026-03-01','usd',1,1,1,'102').run();
  expect(await monthDayCoverage(env.DB,'usd','2026-03',now)).toMatchObject({day_coverage_complete:true});
  // The legacy insert trigger blocks overlap on insert; model inconsistent stored data via UPDATE.
  await run("UPDATE ad_spend_daily SET campaign_id='' WHERE date='2026-03-01' AND account='usd' AND campaign_id='102'");
  const error={code:'conflict',message:'مصدر الإنفاق غير صالح'};
  await expect(monthDayCoverage(env.DB,'usd','2026-03',now)).rejects.toMatchObject(error);
  await expect(report('2026-03-01','2026-04-01')).rejects.toMatchObject(error);
  const r=await req('GET','/reports/acquisition?from=2026-03-01&to=2026-04-01','owner');expect(r.status).toBe(409);expect(r.json.error).toEqual(error);
},120000);

// أداء 4 Dec 2026: نسخة الـbatch لازم تطلع نفس نتيجة النسخة الفردية بالحرف، للعملتين، وبنفس حراسة الإنفاق غير الصالح.
it.sequential('monthDayCoverageBatch gives the same coverage as the single-account read',async()=>{
  await fill('2026-09',5,'usd',7,1,1);
  await fill('2026-09',3,'egp',9,2,1);
  const single={usd:await monthDayCoverage(env.DB,'usd','2026-09',now),egp:await monthDayCoverage(env.DB,'egp','2026-09',now)};
  const batched=await monthDayCoverageBatch(env.DB,['usd','egp'],'2026-09',now);
  expect(batched).toEqual(single);
  await expect(monthDayCoverageBatch(env.DB,[],'2026-09',now)).rejects.toMatchObject({code:'validation'});
});
