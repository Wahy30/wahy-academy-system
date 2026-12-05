// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Delegated pilot, observed period-flow CPA and first-receipt LTV. No certified release or matched CAC cohort.
// Money logic reviewed by ChatGPT only, not an independent human review.
import { ApiError } from '../../contracts/api';
import { scopeFor } from '../../contracts/permissions';
import { CURRENCIES,type Currency } from '../../contracts/types';
import { CAIRO_TZ,cairoToday,zonedToUtc } from '../../shared/time';
import { getUserRef } from '../core/queries';
import { requireAll,monthParam,type Ctx } from './service';
import { FAMILY_ROOTS_CTE,firstTouchCte,readActivity } from './acquisition';
import { monthDayCoverageBatch } from './spend-coverage';
import { firstQualifyingPayments,firstNativeCurrencyPayments,type FirstPaymentFact } from './payment-facts';
import { cohortFacts } from './cohort-facts';
import { buildDecisionMetrics,type DecisionCurrencyInput,type DecisionMetricsDto,type DecisionReason } from './decision-metrics';

type Params=Record<string,string[]|undefined>;
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// One extension point for verified, allocated acquisition costs (not hardcoded departments or assumed zero).
// أحمد (٣٠ نوفمبر ٢٠٢٦): تكلفة المبيعات بتتحسب أوتوماتيك من مرتبات الموظفين المؤكدة في الأقسام المعلّمة «تكلفة اكتساب»
// (التسويق والمبيعات افتراضيًا — من شاشة الأقسام). آخر نسخة لكل مستند بشهر الفترة؛ المسودة والمؤكد بيتحسبوا
// (تأكيد مرتبات الموظفين لسه مش موجود في السيستم)، والملغي والمعكوس لأ. مفيش أي مرتب للأقسام دي في الشهر ← null (ناقص، مش صفر).
export const ACQUISITION_PAYROLL_SQL=`SELECT h.currency,SUM(h.amount) AS amount,COUNT(*) AS n FROM staff_payroll_history h
 WHERE h.version=(SELECT MAX(x.version) FROM staff_payroll_history x WHERE x.payroll_id=h.payroll_id)
 AND h.status IN ('draft','confirmed') AND h.counts_as_acquisition_cost=1 AND substr(h.period_start,1,7)=?1 GROUP BY h.currency`;
export async function salesCostByCurrency(db:D1Database,month:string):Promise<Partial<Record<Currency,number>>|null>{
  const rows=(await db.prepare(ACQUISITION_PAYROLL_SQL).bind(month).all<{currency:Currency;amount:number;n:number}>()).results;
  return rows.length?Object.fromEntries(rows.map(r=>[r.currency,r.amount])):null;
}
export async function salesCostFor(db:D1Database,month:string,currency:Currency):Promise<number|null>{
  const all=await salesCostByCurrency(db,month);return all===null?null:all[currency]??0;
}
const unavailable=(reason_code:Exclude<DecisionReason,null>)=>({value:null,availability:'unavailable' as const,reason_code});
const monthOf=(iso:string)=>cairoToday(new Date(iso)).slice(0,7);
const small=(n:number)=>n>0&&n<20;
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// F02: observed period-flow only. Require canonical first touch no later than the native first receipt.
type FirstTouch={family_id:string;ad_account:string|null;clicked_at:string};
export function periodFlowPaidFamilies(first:readonly FirstPaymentFact[],touches:readonly FirstTouch[],month:string,currency:Currency):number{
  const accounts=new Map(touches.map(t=>[t.family_id,t]));
  return firstNativeCurrencyPayments(first).filter(f=>{
    const t=accounts.get(f.family_root_id);
    return f.currency===currency&&monthOf(f.paid_at)===month&&t?.ad_account===currency.toLowerCase()&&t.clicked_at<=f.paid_at;
  }).length;
}

export async function decisionMetrics(ctx:Ctx,q:Params,now=new Date()):Promise<DecisionMetricsDto>{
  requireAll(ctx.auth);
  const p=ctx.auth.principal;
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  // Same live-human composite authorization as web/access.ts:26, with current database role verification.
  if(p.kind!=='user'||(p.role!=='owner'&&p.role!=='admin')||scopeFor(p.role,'billing.read')!=='all'||scopeFor(p.role,'adSpend.read')!=='all')throw new ApiError('forbidden','التقرير غير متاح لهذا الدور');
  const user=await getUserRef(ctx.db,p.userId);
  if(!user?.active||user.role!==p.role)throw new ApiError('forbidden','التقرير غير متاح لهذا الدور');
  const month=monthParam(q),y=Number(month.slice(0,4)),m=Number(month.slice(5)),from=month+'-01',to=m===12?(y+1)+'-01-01':y+'-'+String(m+1).padStart(2,'0')+'-01';
  const as_of=now.toISOString(),period={from,to},end=zonedToUtc(to,'00:00',CAIRO_TZ).toISOString();
  // أداء: نداء إنفاق ميتا بيتفتح بدري ويتجمّع مع باقي النداءات بدل ما يستنى دوره.
  const savedMetaSpendQuery = ctx.db.prepare(
    "SELECT COUNT(*) AS observed_days, SUM(spend) AS total_minor FROM ad_spend_daily WHERE account='usd' AND created_by='job:meta.pullDailySpend' AND deleted_at IS NULL AND date>=?1 AND date<?2",
  ).bind(from,to).first<{observed_days: number; total_minor: number | null}>();
  if(end>as_of){
    const earlyMetaSpend = await savedMetaSpendQuery;
    const meta_spend = earlyMetaSpend && Number.isSafeInteger(earlyMetaSpend.total_minor) ? earlyMetaSpend : {observed_days: 0, total_minor: null};
    const dto=buildDecisionMetrics({as_of,period,currencies:[]});
    for(const c of dto.currencies)c.metrics=c.metrics.map(v=>({...v,...unavailable('incomplete_period')}));
    return {...dto,meta_spend,spend_coverage:null,attended_trials:unavailable('incomplete_period')};
  }
  // أداء: تكلفة الاكتساب بتتحسب مرة واحدة للشهر (كانت بتتنفذ مرتين، مرة لكل عملة).
  // أداء: أول دفعة مؤهّلة و«اللمسة الأولى» كانوا بيتنفذوا مرتين (مرة هنا ومرة جوه cohortFacts)؛ بنحسبهم مرة وبنمرّرهم.
  const firstP=firstQualifyingPayments(ctx.db,as_of);
  const touchesP=ctx.db.prepare(firstTouchCte(true)+' SELECT family_id,ad_account,clicked_at FROM first_touch').bind(end).all<FirstTouch>();
  const [activity,first,cohorts,touches,salesCosts,savedMetaSpend]=await Promise.all([
    readActivity(ctx.db,from,to,now),firstP,
    Promise.all([firstP,touchesP]).then(([f,t])=>cohortFacts(ctx.db,as_of,3,{first:f,touches:t.results})),
    touchesP,
    salesCostByCurrency(ctx.db,month),
    savedMetaSpendQuery,
  ]);
  const meta_spend = savedMetaSpend && Number.isSafeInteger(savedMetaSpend.total_minor) ? savedMetaSpend : {observed_days: 0, total_minor: null};
  // أداء: تغطية الشهر للعملتين في رحلة واحدة بدل رحلة لكل عملة.
  const coverageByAccount=await monthDayCoverageBatch(ctx.db,['usd','egp'],month,now);
  const complement=new Set<Currency>();
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  // Day presence is not source completeness or financial reconciliation.
  const spend_coverage:NonNullable<DecisionMetricsDto['spend_coverage']>={};
  const currencies=await Promise.all(CURRENCIES.map(async(currency):Promise<DecisionCurrencyInput>=>{
    const account=currency==='USD'?'usd':'egp',c=cohorts.find(r=>r.month===month&&r.currency===currency),total=activity.find(r=>r.level==='total'&&r.currency===currency&&r.ad_account===account);
    const coverage=coverageByAccount[account],salesCostMinor=salesCosts===null?null:salesCosts[currency]??0;
    const {day_coverage_complete,observed_days,expected_days,basis,reason_code}=coverage;
    spend_coverage[currency]=(total?.observed_days??0)===observed_days?{day_coverage_complete,observed_days,expected_days,basis,reason_code}:null;
    const paid=periodFlowPaidFamilies(first,touches.results,month,currency);
    // Suppress a small positive complement when both observed subsets could disclose it.
    if(c&&small(c.families-paid))complement.add(currency);
    const covered=coverage.day_coverage_complete&&total?.observed_days===coverage.expected_days&&total.spend!==null;
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    // F01: preserve signed observed facts; only absence maps to null.
    return {currency,adSpendMinor:covered?total!.spend:null,spendCoverage:covered?'complete':coverage.reason_code??'incomplete_period',salesCostMinor,salesCostReason:salesCostMinor===null?'sales_cost_missing':null,
      paidFamilies:c?paid:null,cohortNetCashMinor:c?.net_cash_minor??null,cohortRevenueMinor:c?.revenue_minor??null,cohortFamilies:c?.families??null,cohortMature:c?.mature??false,monthlyNetContributionMinor:null,matchedCohort:false};
  }));
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  // F04 v2: a merge after a receipt makes that closed receipt month unsafe to re-release.
  // Check the canonical root and all aliases even after the billing handler moves the payment.
  // Withhold only affected native-currency money cells; unrelated months, currencies and trial totals retain their gates.
  const merged=await ctx.db.prepare(FAMILY_ROOTS_CTE+` SELECT DISTINCT p.currency FROM payments p
    JOIN family_roots root ON root.id=p.family_id
    WHERE p.kind='payment' AND p.paid_at>=?1 AND p.paid_at<?2 AND EXISTS(
      SELECT 1 FROM family_roots alias JOIN families f ON f.id=alias.id
      WHERE alias.family_id=root.family_id AND alias.id<>root.family_id AND f.deleted_at>p.paid_at)`)
    .bind(zonedToUtc(from,'00:00',CAIRO_TZ).toISOString(),end).all<{currency:Currency}>();
  const revised=new Set(merged.results.map(r=>r.currency));
  const t=activity.find(r=>r.level==='trial_total'),dto=buildDecisionMetrics({as_of,period,currencies,attendedTrials:t&&t.small_cells===0?{count:t.attended,families:t.family_count}:undefined});
  if(t&&t.small_cells!==0)dto.attended_trials=unavailable('privacy_suppressed');
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  // The observed CPA is a period-flow diagnostic, never an approved matched-cohort metric.
  for(const c of dto.currencies)c.metrics=c.metrics.map(v=>{
    if(revised.has(c.currency))return {...v,...unavailable('privacy_suppressed'),n:null,small_sample:null};
    if(complement.has(c.currency)&&['cost_per_paid_conversion_ad_only','cac_full','payback_months','ltv_to_cac'].includes(v.key))return {...v,...unavailable('privacy_suppressed'),n:null,small_sample:true};
    return v;
  });
  return {...dto,meta_spend,spend_coverage};
}
