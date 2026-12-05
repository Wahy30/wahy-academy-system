import { ApiError } from '../../contracts/api';
import { cairoToday,isIsoDate } from '../../shared/time';

// Existing acquisition.ts:45–46 hierarchy check, moved unchanged for both readers.
export const BAD_SPEND="SELECT 1 FROM ad_spend_daily s WHERE s.deleted_at IS NULL AND s.date>=?1 AND s.date<?2 AND (s.currency<>UPPER(s.account) OR EXISTS(SELECT 1 FROM ad_spend_daily x WHERE x.date=s.date AND x.account=s.account AND x.deleted_at IS NULL AND x.id<>s.id AND (x.campaign_id='' OR s.campaign_id='' OR x.campaign_id=s.campaign_id) AND (x.adset_id='' OR s.adset_id='' OR x.adset_id=s.adset_id) AND (x.ad_id='' OR s.ad_id='' OR x.ad_id=s.ad_id))) LIMIT 1";
export const dayCoverageBasis='day_coverage_assumed_complete' as const;
type Account='usd'|'egp';

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Delegated pilot assumption: every Cairo day has a row, not proof of real Meta source completeness.
// Replaces ACQUISITION-REPORT-ALIGNMENT.md:7, CAC_LTV_DECISIONS.md:20–27 (7e9d3b66)
// and spend-seal.ts:34–55 (487f6e86): no manual seal, no migration or extra owner action.
export function dayCoverage(observed_days:number,expected_days:number,closed:boolean){
  const day_coverage_complete=closed&&observed_days===expected_days&&expected_days>0;
  return {day_coverage_complete,observed_days,expected_days,basis:dayCoverageBasis,
    reason_code:day_coverage_complete?null:observed_days===0?'missing_source' as const:'incomplete_period' as const};
}
export function periodDays(from:string,to:string){return (Date.parse(to)-Date.parse(from))/86400000;}

// Read-only; optional clock is for deterministic callers/tests. The existing report-wide hierarchy
// guard applies to both accounts, as in acquisition.readActivity. No cached attestation.
export async function monthDayCoverage(db:D1Database,account:Account,month:string,now=new Date()){
  if((account!=='usd'&&account!=='egp')||typeof month!=='string'||!/^\d{4}-\d{2}$/.test(month)||month<'0100-01'||month>='9999-12'||!isIsoDate(month+'-01'))throw new ApiError('validation','invalid spend account or Cairo month');
  const from=month+'-01',year=Number(month.slice(0,4)),m=Number(month.slice(5));
  const to=m===12?(year+1)+'-01-01':year+'-'+String(m+1).padStart(2,'0')+'-01';
  const result=await db.batch<{observed_days:number}>([
    db.prepare('SELECT COUNT(DISTINCT date) AS observed_days FROM ad_spend_daily WHERE deleted_at IS NULL AND date>=?1 AND date<?2 AND account=?3').bind(from,to,account),
    db.prepare(BAD_SPEND).bind(from,to),
  ]);
  if(result[1]!.results.length)throw new ApiError('conflict','مصدر الإنفاق غير صالح');
  return dayCoverage(result[0]!.results[0]!.observed_days,periodDays(from,to),to<=cairoToday(now));
}

/** أداء: تغطية الشهر للعملتين في batch واحد (رحلة D1 واحدة) بدل رحلتين متتاليتين. نفس الحراسة ونفس الشكل. */
export async function monthDayCoverageBatch(db:D1Database,accounts:readonly Account[],month:string,now=new Date()){
  if(typeof month!=='string'||!/^\d{4}-\d{2}$/.test(month)||month<'0100-01'||month>='9999-12'||!isIsoDate(month+'-01'))throw new ApiError('validation','invalid spend account or Cairo month');
  if(!accounts.length||accounts.some(a=>a!=='usd'&&a!=='egp'))throw new ApiError('validation','invalid spend account or Cairo month');
  const from=month+'-01',year=Number(month.slice(0,4)),m=Number(month.slice(5));
  const to=m===12?(year+1)+'-01-01':year+'-'+String(m+1).padStart(2,'0')+'-01';
  const stmts=accounts.map(account=>db.prepare('SELECT COUNT(DISTINCT date) AS observed_days FROM ad_spend_daily WHERE deleted_at IS NULL AND date>=?1 AND date<?2 AND account=?3').bind(from,to,account));
  const result=await db.batch<{observed_days:number}>([...stmts,db.prepare(BAD_SPEND).bind(from,to)]);
  if(result[accounts.length]!.results.length)throw new ApiError('conflict','مصدر الإنفاق غير صالح');
  const out=Object.fromEntries(accounts.map((account,i)=>[account,dayCoverage(result[i]!.results[0]!.observed_days,periodDays(from,to),to<=cairoToday(now))]));
  return out as Record<Account,ReturnType<typeof dayCoverage>>;
}
