// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Web-only DTO for the separately implemented GET /reports/decision-metrics.
import type { MetaSpendMonth } from '../../../contracts/meta-connection';
import type { SpendCoverageByCurrency } from '../../../contracts/report-coverage';
export type DecisionCurrency = 'USD' | 'EGP';
export type DecisionMetricKey = 'cost_per_paid_conversion_ad_only' | 'cac_full' | 'ltv_cash' | 'ltv_revenue' | 'roas' | 'roi' | 'payback_months' | 'ltv_to_cac';
export type DecisionUnit = 'minor' | 'x10000' | 'bp' | 'months';
export type DecisionValue = { value: number | null; availability: 'available' | 'unavailable'; reason_code: string | null };
export type DecisionMetric = DecisionValue & { key: DecisionMetricKey; unit: DecisionUnit; n: number | null; small_sample: boolean | null; basis: string };
export type DecisionMetricsDto = { as_of: string; period: { from: string; to: string }; currencies: { currency: DecisionCurrency; metrics: DecisionMetric[] }[]; attended_trials: DecisionValue; spend_coverage?: SpendCoverageByCurrency | null; meta_spend?: MetaSpendMonth };

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Fixed presentation labels; never expose arbitrary reason/basis text from the server.
export const METRICS: Record<DecisionMetricKey, { label: string; unit: DecisionUnit }> = {
  cost_per_paid_conversion_ad_only: { label: 'تكلفة التحويل المدفوع (إعلانات فقط)', unit: 'minor' },
  cac_full: { label: 'تكلفة اكتساب الأسرة الكاملة', unit: 'minor' },
  ltv_cash: { label: 'قيمة الأسرة المحققة نقديًا', unit: 'minor' },
  ltv_revenue: { label: 'قيمة الأسرة حسب الإيراد المحقق', unit: 'minor' },
  roas: { label: 'العائد على الإنفاق الإعلاني (ROAS)', unit: 'x10000' },
  roi: { label: 'العائد على الاستثمار (ROI)', unit: 'bp' },
  payback_months: { label: 'فترة استرداد التكلفة', unit: 'months' },
  ltv_to_cac: { label: 'نسبة قيمة الأسرة إلى تكلفة اكتسابها', unit: 'x10000' },
};
const reasons: Record<string, string> = {
  unsealed: 'نقص أو عدم اكتمال بيانات الإنفاق', stale: 'نقص أو عدم اكتمال بيانات الإنفاق',
  unsealed_spend: 'نقص أو عدم اكتمال بيانات الإنفاق', stale_spend: 'نقص أو عدم اكتمال بيانات الإنفاق',
  spend_unsealed: 'نقص أو عدم اكتمال بيانات الإنفاق', spend_stale: 'نقص أو عدم اكتمال بيانات الإنفاق',
  sales_cost_missing: 'تكلفة المبيعات مش محددة', immature_cohort: 'فترة نضج الدفعة ماكتملتش',
  privacy_suppressed: 'عينة صغيرة', zero_denominator: 'مفيش مقام', missing_input: 'البيانات المطلوبة مش مكتملة',
  incomplete_period: 'الفترة مش مكتملة أو بيانات الإنفاق ناقصة',
  missing_source: 'مصدر البيانات مش متاح', owner_decision_required: 'التعريف لسه ماتعتمدش',
  reconciliation_failed: 'مطابقة البيانات ماكتملتش', currency_mismatch: 'العملات مش متطابقة',
};
export const reasonLabel = (code: string | null) => code && Object.prototype.hasOwnProperty.call(reasons, code) ? reasons[code]! : 'البيانات المطلوبة مش متاحة';
const bases: Record<string, string> = {
  ad_only: 'الإنفاق الإعلاني فقط', full_allocated_acquisition_cost: 'تكلفة الاكتساب المخصصة بالكامل',
  net_posted_customer_cash: 'صافي النقدية المرحّلة', net_posted_tuition_revenue: 'صافي إيراد التعليم المرحّل',
  matched_cohort: 'فوج اكتساب متطابق', period_flow: 'تدفق الفترة، مش فوج متطابق',
};
export const basisLabel = (basis: string) => Object.prototype.hasOwnProperty.call(bases, basis) ? bases[basis]! : null;
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Integer-only display scaling; no economic recomputation, FX or currency aggregation.
const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
function fixedHundredths(n: bigint): string {
  const abs = n < 0n ? -n : n;
  return (n < 0n ? '-' : '') + whole.format(abs / 100n) + '.' + String(abs % 100n).padStart(2, '0');
}
export function formatMetric(value: number, unit: DecisionUnit, currency: DecisionCurrency): string {
  const n = BigInt(value), magnitude = n < 0n ? -n : n;
  switch (unit) {
    case 'minor': return fixedHundredths(n) + ' ' + currency;
    case 'bp': return fixedHundredths(n) + '%';
    case 'x10000': return fixedHundredths((n < 0n ? -1n : 1n) * ((magnitude + 50n) / 100n)) + 'x';
    case 'months': return whole.format(n) + ' شهر';
  }
}
export const validValue = (v: DecisionValue) => v.availability === 'available' && v.value !== null && Number.isSafeInteger(v.value);
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Consensus §5: a badge is not permission to disclose a sensitive positive small sample.
export const smallSample = (m: DecisionMetric) => m.availability === 'available' && (m.small_sample === true || (m.n !== null && Number.isSafeInteger(m.n) && m.n >= 0 && m.n < 20));
export const suppressSample = (m: DecisionMetric) => smallSample(m) && m.n !== 0;
