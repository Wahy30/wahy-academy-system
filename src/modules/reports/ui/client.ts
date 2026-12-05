import { STAGE_KEYS, type StageKey } from '../../../contracts/types';
import { isIsoDate } from '../../../shared/time';
import { permissionScope } from '../../../web/access';
import { api, HttpError, type Me } from '../../../web/api';
export const canReadReports=(me:Me)=>permissionScope(me,'reports.read')==='all';
export type Sample={count:number;small_sample:boolean};
export type Measure=number|null;
export type FunnelBasis='event_date'|'first_conversation';
export type StageEvidence={undocumented:Partial<Record<StageKey,number|null>>;direct:Partial<Record<StageKey,number|null>>;attendedDocumented:number|null};
export type Funnel={from:string;to:string;basis:FunnelBasis;available:boolean;entered:Record<StageKey,Measure>;converted:Measure;stageSamples:Record<StageKey,Sample|null>;convertedSample:Sample|null;cohortSize:Measure;conversionPercent:Measure;cohortSample:Sample|null;undocumentedPath:Measure;evidence:StageEvidence|null};
export const HOUR_KEYS=['opening_hours','closing_hours','added_hours','new_hours','upgrade_hours','stopped_hours','lost_hours','lost_from_opening_hours','lost_in_month_hours','reduction_hours','reduction_from_opening_hours','erased_hours','reserved_hours','taught_hours','hours_churn_percent','students_active_start','students_stopped','student_churn_percent'] as const;
export type HourKey=typeof HOUR_KEYS[number];
export type Hours={month:string;metrics:Record<HourKey,Measure>;samples:{opening:Sample|null;stopped:Sample|null;hoursChurn:Sample|null;studentChurn:Sample|null};volumeSamples:Record<string,Sample|null>};
export type Reason={key:string;count:Measure;hours:Measure;previousCount:Measure;previousHours:Measure;countDelta:Measure;hoursDelta:Measure;smallSample:boolean|null;previousSmallSample:boolean|null};
export type StopReasons={month:string;previousMonth:string;currentSample:Sample|null;previousSample:Sample|null;reasons:Reason[]};
export type ReportGaps={cohortConversion:null;firstPayment:null;conversionRate:null;subscriptionChanges:null;billableHours:null;teacherCapacity:null;dataCompleteness:null;weeklyReport:null;ownerReport:null};
// No hypothetical requests, no financial totals or client-side reconstruction.
export const reportGaps:ReportGaps={cohortConversion:null,firstPayment:null,conversionRate:null,subscriptionChanges:null,billableHours:null,teacherCapacity:null,dataCompleteness:null,weeklyReport:null,ownerReport:null};
export const validRange=(from:string,to:string)=>isIsoDate(from)&&isIsoDate(to)&&Date.parse(to)>Date.parse(from)&&Date.parse(to)-Date.parse(from)<=31*86400000;
export const validMonth=(month:string)=>/^\d{4}-(0[1-9]|1[0-2])$/.test(month)&&month>='1001-01'&&month<='9998-12';
export function previousMonth(month:string){const [y,m]=month.split('-').map(Number);return m===1?(y-1)+'-12':y+'-'+String(m-1).padStart(2,'0');}
const object=(value:unknown):Record<string,unknown>|null=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
const value=(v:unknown,signed=false,integer=false):Measure=>typeof v==='number'&&Number.isFinite(v)&&Math.abs(v)<=Number.MAX_SAFE_INTEGER&&(signed||v>=0)&&(!integer||Number.isSafeInteger(v))?(v===0?0:v):null;
const flag=(v:unknown):boolean|null=>typeof v==='boolean'?v:null;
const sample=(v:unknown):Sample|null=>{const r=object(v),n=value(r?.count,false,true),small=flag(r?.small_sample);return n!==null&&small!==null&&small===(n<20)?{count:n,small_sample:small}:null;};
const malformed=()=>new HttpError(500,'internal');
function envelope(v:unknown){const r=object(v);if(!r||r.source!=='system'||r.timezone!=='Africa/Cairo')throw malformed();return r;}
async function read(me:Me,path:string,query:Record<string,string>,signal:AbortSignal){if(!canReadReports(me))throw new HttpError(403,'forbidden');return envelope(await api<unknown>('GET',path+'?'+new URLSearchParams(query),undefined,signal));}
export async function loadFunnel(me:Me,from:string,to:string,signal:AbortSignal,basis:FunnelBasis='event_date'):Promise<Funnel>{
  if(!canReadReports(me))throw new HttpError(403,'forbidden');if(!validRange(from,to))throw new HttpError(400,'validation');
  const r=await read(me,'/reports/funnel',basis==='event_date'?{from,to}:{from,to,basis},signal);
  return parseFunnel(r,from,to,basis);
}
// Shared by the funnel tab and the weekly/monthly composites (same server shape).
export function parseFunnel(r:Record<string,unknown>,from:string,to:string,basis:FunnelBasis='event_date'):Funnel{
  if(r.from!==from||r.to!==to||r.basis!==basis||r.to_exclusive!==true)throw malformed();
  const available=r.summary_status!=='unavailable';
  if(available&&!object(r.entered))throw malformed();
  const entered=object(r.entered)??{},samples=object(r.samples),stageSamples=object(samples?.entered);
  const stages=Object.fromEntries(STAGE_KEYS.map(k=>[k,sample(stageSamples?.[k])])) as Funnel['stageSamples'];
  // Sparse entered map: the server explicitly emits a zero sample for a stage with no transitions.
  // Without that explicit zero, absent/invalid values stay null. Never default a missing response field to zero.
  const counts=Object.fromEntries(STAGE_KEYS.map(k=>[k,!available?null:Object.hasOwn(entered,k)?value(entered[k],false,true):stages[k]?.count===0?0:null])) as Funnel['entered'];
  const ev=object(r.stage_evidence),perStage=(v:unknown)=>{const o=object(v);return Object.fromEntries(STAGE_KEYS.map(k=>[k,o&&Object.hasOwn(o,k)?value(o[k],false,true):null])) as Partial<Record<StageKey,number|null>>;};
  const evidence=!available||!ev?null:{undocumented:perStage(ev.undocumented),direct:perStage(ev.direct),attendedDocumented:value(ev.attended_documented,false,true)};
  return {from,to,basis,available,entered:counts,converted:available?value(r.converted,false,true):null,stageSamples:stages,convertedSample:sample(samples?.converted),evidence,
    cohortSize:basis==='first_conversation'&&available?value(r.cohort_size,false,true):null,conversionPercent:basis==='first_conversation'&&available?value(r.conversion_percent):null,cohortSample:sample(samples?.cohort),undocumentedPath:basis==='first_conversation'&&available?value(r.undocumented_path_families,false,true):null};
}
// قايمة الأسر ورا كل رقم (قرار الأربعة ٣:٤٤ م): نفس الفترة، والعدّ جاي من السيرفر من نفس استعلام الرقم.
export type StageEntrySource='event'|'direct'|'import';
export type StageFamily={id:string;name:string|null;current_stage:StageKey;entry_source:StageEntrySource};
export type StageFamilies={stage:StageKey;count:number;returned:number;limit:number;families:StageFamily[]};
export async function loadFunnelFamilies(me:Me,from:string,to:string,stage:StageKey,signal:AbortSignal):Promise<StageFamilies>{
  if(!canReadReports(me))throw new HttpError(403,'forbidden');if(!validRange(from,to))throw new HttpError(400,'validation');
  const r=envelope(await api<unknown>('GET','/reports/funnel/families?'+new URLSearchParams({from,to,stage}),undefined,signal));
  if(r.from!==from||r.to!==to||r.to_exclusive!==true||r.stage!==stage)throw malformed();
  const count=value(r.count,false,true),returned=value(r.returned,false,true),limit=value(r.limit,false,true),rows=r.families;
  if(count===null||returned===null||limit===null||!Array.isArray(rows)||returned!==rows.length)throw malformed();
  const families=rows.map(row=>{const o=object(row),id=typeof o?.id==='string'?o.id:null,stageKey=typeof o?.current_stage==='string'&&(STAGE_KEYS as readonly string[]).includes(o.current_stage)?o.current_stage as StageKey:null,src=o?.entry_source;
    if(!id||!stageKey||(src!=='event'&&src!=='direct'&&src!=='import'))throw malformed();
    return {id,name:typeof o?.name==='string'?o.name:null,current_stage:stageKey,entry_source:src as StageEntrySource};});
  return {stage,count,returned,limit,families};
}
export async function loadHours(me:Me,month:string,signal:AbortSignal):Promise<Hours>{
  if(!canReadReports(me))throw new HttpError(403,'forbidden');if(!validMonth(month))throw new HttpError(400,'validation');
  const r=await read(me,'/reports/hours',{month},signal);if(r.month!==month)throw malformed();
  const s=object(r.samples),metrics=Object.fromEntries(HOUR_KEYS.map(k=>[k,value(r[k],false,k==='students_active_start'||k==='students_stopped')])) as Hours['metrics'];
  return {month,metrics,samples:{opening:sample(s?.opening_students),stopped:sample(s?.stopped_students),hoursChurn:sample(s?.hours_churn),studentChurn:sample(s?.student_churn)},volumeSamples:Object.fromEntries(HOUR_KEYS.filter(k=>k.endsWith('_hours')).map(k=>[k,sample(s?.[k])]))};
}
export async function loadStopReasons(me:Me,month:string,signal:AbortSignal):Promise<StopReasons>{
  if(!canReadReports(me))throw new HttpError(403,'forbidden');if(!validMonth(month))throw new HttpError(400,'validation');
  return parseStopReasons(await read(me,'/reports/stop-reasons',{month},signal),month);
}
export function parseStopReasons(r:Record<string,unknown>,month:string):StopReasons{
  if(r.month!==month||r.previous_month!==previousMonth(month)||!Array.isArray(r.reasons))throw malformed();
  const seen=new Set<string>(),reasons=r.reasons.map((entry:unknown):Reason=>{const a=object(entry),k=a?.stop_reason_key;if(!a||typeof k!=='string'||!/^[a-z][a-z0-9_]{0,79}$/.test(k)||seen.has(k))throw malformed();seen.add(k);
    return {key:k,count:value(a.count,false,true),hours:value(a.hours),previousCount:value(a.previous_count,false,true),previousHours:value(a.previous_hours),countDelta:value(a.count_delta,true,true),hoursDelta:value(a.hours_delta,true),smallSample:flag(a.small_sample),previousSmallSample:flag(a.previous_small_sample)};});
  const s=object(r.samples);return {month,previousMonth:previousMonth(month),currentSample:sample(s?.current),previousSample:sample(s?.previous),reasons};
}

// Weekly / owner monthly (T10-06): read-only composition of the existing reports, owner/admin/marketing only.
export const canReadPeriodReports=(me:Me)=>canReadReports(me)&&['owner','admin','marketing'].includes(me.user.role);
export type Ratio={numerator:Measure;denominator:Measure;percent:Measure;smallSample:boolean|null};
export type PeriodFunnel={funnel:Funnel;perAttended:Ratio;perNewConversation:Ratio};
export type Weekly={from:string;to:string;current:PeriodFunnel};
export type MonthlyHours={metrics:Record<HourKey,Measure>;changes:Measure}|null;
export type Monthly={month:string;previousMonth:string;current:PeriodFunnel&{hours:MonthlyHours};previous:PeriodFunnel&{hours:MonthlyHours};stopReasons:StopReasons|null};
const ratio=(v:unknown):Ratio=>{const r=object(v);return {numerator:value(r?.numerator,false,true),denominator:value(r?.denominator,false,true),percent:value(r?.percent),smallSample:flag(r?.small_sample)};};
function periodFunnel(v:unknown,period:unknown):PeriodFunnel{
  const r=object(v),p=object(period),f=object(r?.funnel),ratios=object(r?.event_flow_ratios);
  if(!r||!p||!f||typeof p.from!=='string'||typeof p.to!=='string')throw malformed();
  return {funnel:parseFunnel(f,p.from,p.to),perAttended:ratio(ratios?.converted_per_attended),perNewConversation:ratio(ratios?.converted_per_new_conversation_stage)};
}
function monthlyHours(v:unknown):MonthlyHours{const h=object(v);if(!h)return null;return {metrics:Object.fromEntries(HOUR_KEYS.map(k=>[k,value(h[k],false,k==='students_active_start'||k==='students_stopped')])) as Record<HourKey,Measure>,changes:value(h.changes_count,false,true)};}
export async function loadWeekly(me:Me,signal:AbortSignal):Promise<Weekly>{
  if(!canReadPeriodReports(me))throw new HttpError(403,'forbidden');
  const r=await read(me,'/reports/weekly',{},signal),p=object(r.period);if(r.report!=='weekly'||!p)throw malformed();
  const current=periodFunnel(r,p);return {from:current.funnel.from,to:current.funnel.to,current};
}
export async function loadMonthly(me:Me,month:string|null,signal:AbortSignal):Promise<Monthly>{
  if(!canReadPeriodReports(me))throw new HttpError(403,'forbidden');if(month!==null&&!validMonth(month))throw new HttpError(400,'validation');
  const r=await read(me,'/reports/monthly',month===null?{}:{month},signal);
  if(r.report!=='monthly'||typeof r.month!=='string'||(month!==null&&r.month!==month)||r.previous_month!==previousMonth(r.month))throw malformed();
  const c=object(r.current),p=object(r.previous);if(!c||!p)throw malformed();
  const sr=object(r.stop_reasons);
  return {month:r.month,previousMonth:r.previous_month as string,current:{...periodFunnel(c,r.period),hours:monthlyHours(c.hours)},previous:{...periodFunnel(p,r.previous_period),hours:monthlyHours(p.hours)},
    stopReasons:sr?parseStopReasons(sr,r.month):null};
}

// System health (T10-07): owner/admin only, observational.
export type HealthStatus='ok'|'stale'|'failed'|'unknown';
export type CronSignal={status:HealthStatus;at:string|null;lastSuccessAt:string|null;ageMs:Measure;thresholdMs:Measure};
export type SystemHealth={asOf:string;cron:{every5m:CronSignal;daily:CronSignal};events:{status:HealthStatus;failed:Measure;retryable:Measure};jobs:{status:HealthStatus;queued:Measure;running:Measure;failed:Measure};dailyStats:{status:HealthStatus;stale:number;total:number};alerts:{status:HealthStatus;open:Measure;dueToday:Measure;overdue:Measure;planned:Measure;dueTotal:Measure}};
export const canReadSystemHealth=(me:Me)=>(me.user.role==='owner'||me.user.role==='admin')&&permissionScope(me,'system.health')==='all';
const status=(v:unknown):HealthStatus=>v==='ok'||v==='stale'||v==='failed'?v:'unknown';
const str=(v:unknown)=>typeof v==='string'?v:null;
const cron=(v:unknown):CronSignal=>{const c=object(v);return {status:status(c?.status),at:str(c?.at),lastSuccessAt:str(c?.last_success_at),ageMs:value(c?.last_success_age_ms,false,true),thresholdMs:value(c?.threshold_ms,false,true)};};
export async function loadSystemHealth(me:Me,signal:AbortSignal):Promise<SystemHealth>{
  if(!canReadSystemHealth(me))throw new HttpError(403,'forbidden');
  const r=envelope(await api<unknown>('GET','/reports/system-health',undefined,signal));
  const c=object(r.cron),e=object(r.events),j=object(r.jobs),d=object(r.daily_stats),a=object(r.system_alerts);
  if(typeof r.as_of!=='string'||!c||!e||!j||!d||!a)throw malformed();
  const metrics=Array.isArray(d.metrics)?d.metrics.map(object):[];
  return {asOf:r.as_of,cron:{every5m:cron(c.every5m),daily:cron(c.daily)},events:{status:status(e.status),failed:value(e.failed_count,false,true),retryable:value(e.retryable_failed_count,false,true)},
    jobs:{status:status(j.status),queued:value(j.queued_count,false,true),running:value(j.running_count,false,true),failed:value(j.failed_count,false,true)},
    dailyStats:{status:status(d.status),stale:metrics.filter(m=>m?.status!=='ok').length,total:metrics.length},alerts:{status:status(a.status),open:value(a.open_count,false,true),dueToday:value(a.due_today,false,true),overdue:value(a.overdue,false,true),planned:value(a.planned,false,true),dueTotal:value(a.due_total,false,true)}};
}

// ===== part 74: owner charts =====
export const canReadRevenueSeries=(me:Me)=>canReadReports(me)&&permissionScope(me,'billing.revenueAggregate')==='all'&&permissionScope(me,'billing.read')==='all';
export type RevenueCell={currency:'USD'|'EGP';gross_received:number;refunded:number;refunded_from_credit:number;reversed_cash:number;reversed_to_credit:number;net:number};
export type RevenueMonth={month:string;recorded:boolean;currencies:RevenueCell[]|null;unsupported?:boolean};
export type RevenueSeries={to_month:string;current_month_partial:boolean;months:RevenueMonth[]};
const safeInt=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v);
const REVENUE_CONFLICTS:Readonly<Record<string,string>>={
  'monthly revenue contains unsupported financial facts':'فيه مردودات قديمة بصيغة غير مدعومة في آخر 12 شهر، فالرقم مخفي عشان ميبقاش غلط.',
  'monthly revenue amount outside safe integer range':'مبلغ في آخر 12 شهر أكبر من الحد الآمن للحساب، فالرقم مخفي.',
};
export async function loadRevenueSeries(me:Me,signal:AbortSignal):Promise<RevenueSeries>{
  if(!canReadRevenueSeries(me))throw new HttpError(403,'forbidden');
  const r=object(await api<unknown>('GET','/reports/revenue-series',undefined,signal,REVENUE_CONFLICTS));
  if(!r||r.timezone!=='Africa/Cairo'||typeof r.to_month!=='string'||!Array.isArray(r.months)||r.months.length!==12||typeof r.current_month_partial!=='boolean')throw malformed();
  const months=r.months.map((raw):RevenueMonth=>{
    const m=object(raw);if(!m||typeof m.month!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(m.month)||typeof m.recorded!=='boolean')throw malformed();
    if(!m.recorded)return {month:m.month,recorded:false,currencies:null};
    if(m.currencies===null&&m.unavailable_reason==='unsupported_financial_facts')return {month:m.month,recorded:true,currencies:null,unsupported:true};
    if(!Array.isArray(m.currencies))throw malformed();
    const cells=m.currencies.map((c):RevenueCell=>{const o=object(c);if(!o||(o.currency!=='USD'&&o.currency!=='EGP')||!safeInt(o.gross_received)||!safeInt(o.refunded)||!safeInt(o.refunded_from_credit)||!safeInt(o.reversed_cash)||!safeInt(o.reversed_to_credit)||!safeInt(o.net))throw malformed();return {currency:o.currency,gross_received:o.gross_received,refunded:o.refunded,refunded_from_credit:o.refunded_from_credit,reversed_cash:o.reversed_cash,reversed_to_credit:o.reversed_to_credit,net:o.net};});
    return {month:m.month,recorded:true,currencies:cells};
  });
  return {to_month:r.to_month,current_month_partial:r.current_month_partial,months};
}
/** One conversion definition for the owner screens: paid ÷ new families, both from the same cohort funnel response (families whose first conversation is in the period). */
export function paidOverNew(f:Pick<Funnel,'available'|'entered'|'basis'>):{percent:number|null;paid:Measure;newFamilies:Measure}{
  const paid=f.entered.paid,newFamilies=f.entered.new_conversation;
  if(f.basis!=='first_conversation'||!f.available||paid===null||newFamilies===null||newFamilies===0)return {percent:null,paid,newFamilies};
  return {percent:Math.round((paid*10000)/newFamilies)/100,paid,newFamilies};
}
