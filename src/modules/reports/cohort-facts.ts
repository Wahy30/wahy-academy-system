// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Internal observed first-receipt cohorts only; not a published LTV, matched CAC cohort or frozen snapshot.
// Money logic reviewed by ChatGPT only, not an independent human review.
import { ApiError } from '../../contracts/api';
import type { Currency } from '../../contracts/types';
import { cairoToday } from '../../shared/time';
import { POSTED_LEDGER_LINES_SQL } from '../billing/ledger-reports';
import { FAMILY_ROOTS_CTE,firstTouchCte } from './acquisition';
import { firstQualifyingPayments,netCashByRootFamily,type FirstPaymentFact } from './payment-facts';

export interface CohortFact{month:string;currency:Currency;families:number;net_cash_minor:number;revenue_minor:number|null;mature:boolean;paid_families_attributed:number}
type RevenueRow={family_root_id:string|null;currency:Currency;amount:string|null;missing:number};
const key=(id:string,currency:Currency)=>JSON.stringify([id,currency]);
const monthIndex=(month:string)=>Number(month.slice(0,4))*12+Number(month.slice(5,7))-1;
const conflict=(message:string):never=>{throw new ApiError('conflict',message);};
function safe(n:bigint):number{
  if(n>BigInt(Number.MAX_SAFE_INTEGER)||n<-BigInt(Number.MAX_SAFE_INTEGER))return conflict('المبلغ خارج النطاق');
  return Number(n);
}
// Reuse the posted-line reader and its original-journal lineage; invoice issuance, credit notes and
// refund contra-revenue are attributed via owning documents, not payment totals or current invoice status.
// A credit-funded refund has no revenue line; do not deduct it again. Generic invoice reversals carry their own signed lines.
const revenueSql=FAMILY_ROOTS_CTE+`,
 posted_lines AS (${POSTED_LEDGER_LINES_SQL} AND j.posted_at<?1 AND j.posting_date<=?2 AND a.account_type IN ('revenue','contra_revenue')),
 relevant AS (
 SELECT l.*,COALESCE(original_source_type,source_type) AS effective_type,COALESCE(original_source_id,source_id) AS effective_id
 FROM posted_lines l WHERE category_code IN ('tuition','discount','returns') OR COALESCE(original_source_type,source_type) IN ('invoice','credit_note','refund')
 ), mapped AS (
 SELECT m.family_id AS family_root_id,l.currency,l.credit-l.debit AS amount,
 CASE WHEN m.family_id IS NULL OR l.category_code IS NULL OR l.category_code NOT IN ('tuition','discount','returns') THEN 1 ELSE 0 END AS missing
 FROM relevant l
 LEFT JOIN credit_notes n ON l.effective_type='credit_note' AND n.id=l.effective_id AND n.currency=l.currency
 LEFT JOIN invoices i ON i.id=CASE WHEN l.effective_type='invoice' THEN l.effective_id ELSE n.invoice_id END AND i.currency=l.currency
 LEFT JOIN refunds r ON l.effective_type='refund' AND r.id=l.effective_id AND r.currency=l.currency
 LEFT JOIN payments p ON p.id=r.payment_id AND p.currency=l.currency AND p.kind='payment'
 LEFT JOIN family_roots m ON m.id=COALESCE(i.family_id,p.family_id)
 ), missing_posting AS (
 SELECT m.family_id AS family_root_id,i.currency,NULL AS amount,1 AS missing FROM invoices i LEFT JOIN family_roots m ON m.id=i.family_id
 WHERE i.created_at<?1 AND NOT EXISTS(SELECT 1 FROM journal_entries j WHERE j.source_type='invoice' AND j.source_id=i.id AND j.posting_kind='issue' AND j.currency=i.currency AND j.reversal_of IS NULL AND j.status='posted' AND j.posted_at<?1 AND j.posting_date<=?2)
 UNION ALL
 SELECT m.family_id,r.currency,NULL,1 FROM refunds r JOIN payments p ON p.id=r.payment_id AND p.currency=r.currency LEFT JOIN family_roots m ON m.id=p.family_id
 WHERE r.created_at<?1 AND NOT EXISTS(SELECT 1 FROM journal_entries j WHERE j.source_type='refund' AND j.source_id=r.id AND j.posting_kind='refund' AND j.currency=r.currency AND j.reversal_of IS NULL AND j.status='posted' AND j.posted_at<?1 AND j.posting_date<=?2)
 ), facts AS (SELECT * FROM mapped UNION ALL SELECT * FROM missing_posting)
 SELECT family_root_id,currency,CAST(SUM(amount) AS TEXT) AS amount,MAX(missing) AS missing FROM facts GROUP BY family_root_id,currency`;

/** أداء: المستدعي اللي عنده نفس النتائج جاهزة (لوحة القرارات) بيمرّرها بدل ما الاستعلامات دي تتكرر تاني. */
export interface CohortPrefetch{first?:readonly FirstPaymentFact[];touches?:readonly {family_id:string;ad_account:string|null}[]}
export async function cohortFacts(db:D1Database,cutoffIso:string,matureMonthsAfter=3,pre:Readonly<CohortPrefetch>={}):Promise<CohortFact[]>{
  if(!Number.isSafeInteger(matureMonthsAfter)||matureMonthsAfter<0)throw new ApiError('validation','invalid cohort maturity months');
  const first=pre.first??await firstQualifyingPayments(db,cutoffIso);if(!first.length)return [];
  const at=new Date(cutoffIso),day=cairoToday(new Date(at.getTime()-1)),currentMonth=monthIndex(cairoToday(at).slice(0,7));
  const [cash,touches,revenue]=await Promise.all([
    netCashByRootFamily(db,cutoffIso),
    pre.touches?{results:pre.touches.map(t=>({family_id:t.family_id,ad_account:t.ad_account as 'usd'|'egp'|null}))}:db.prepare(firstTouchCte(true)+' SELECT family_id,ad_account FROM first_touch').bind(cutoffIso).all<{family_id:string;ad_account:'usd'|'egp'|null}>(),
    db.prepare(revenueSql).bind(cutoffIso,day).all<RevenueRow>(),
  ]);
  const cashBy=new Map(cash.map(r=>[key(r.family_root_id,r.currency),r.net_cash_minor]));
  const touchBy=new Map(touches.results.map(r=>[r.family_id,r.ad_account]));
  const revenueBy=new Map(revenue.results.filter(r=>r.family_root_id!==null).map(r=>[key(r.family_root_id!,r.currency),r]));
  // An unmapped relevant revenue line makes its currency uncertain, not the other currency.
  const uncertain=new Set(revenue.results.filter(r=>r.family_root_id===null).map(r=>r.currency));
  const groups=new Map<string,{row:CohortFact;cash:bigint;revenue:bigint;unknown:boolean;members:Set<string>}>();
  for(const f of first){
    const month=cairoToday(new Date(f.paid_at)).slice(0,7),k=key(month,f.currency),familyKey=key(f.family_root_id,f.currency);
    let g=groups.get(k);
    if(!g){g={row:{month,currency:f.currency,families:0,net_cash_minor:0,revenue_minor:null,mature:currentMonth-monthIndex(month)>matureMonthsAfter,paid_families_attributed:0},cash:0n,revenue:0n,unknown:uncertain.has(f.currency),members:new Set()};groups.set(k,g);}
    if(g.members.has(f.family_root_id))return conflict('duplicate cohort member');g.members.add(f.family_root_id);
    g.row.families++;
    if(touchBy.get(f.family_root_id)===f.currency.toLowerCase())g.row.paid_families_attributed++;
    const amount=cashBy.get(familyKey);
    if(amount===undefined||!Number.isSafeInteger(amount))return conflict('posted customer cash unavailable');
    g.cash+=BigInt(amount);
    const r=revenueBy.get(familyKey);
    if(!r||r.missing!==0||r.amount===null||!/^[-]?\d+$/.test(r.amount))g.unknown=true;
    else g.revenue+=BigInt(r.amount);
  }
  return [...groups.values()].map(g=>({...g.row,net_cash_minor:safe(g.cash),revenue_minor:g.unknown?null:safe(g.revenue)})).sort((a,b)=>a.month.localeCompare(b.month)||a.currency.localeCompare(b.currency));
}
