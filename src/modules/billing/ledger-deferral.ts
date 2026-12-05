// Shared next-open-period rule (Phase G), generalized 29 Nov 2026 (Ahmed: closed months stay untouched).
// A late entry keeps its real date on the source row and posts on the first day of the first month after the
// LAST closed month, so no closed month (and no closed month's cumulative balance) changes.
import { cairoToday } from '../../shared/time';
import type { LedgerStageCtx } from './ledger-posting';
import { conflict } from './validation';
export const nextMonth=(d:string)=>{const y=Number(d.slice(0,4)),m=Number(d.slice(5,7));return String(y+(m===12?1:0)).padStart(4,'0')+'-'+String(m===12?1:m+1).padStart(2,'0')+'-01';};
export async function deferralDay(ctx:LedgerStageCtx,day:string){
  const first=day.slice(0,7),today=cairoToday(ctx.now);
  const last=await ctx.db.prepare('SELECT MAX(period) AS period FROM ledger_effective_period_locks WHERE period>=?1').bind(first).first<{period:string|null}>();
  if(!last?.period)return conflict('original ad spend period is open');
  const target=nextMonth(last.period+'-01');
  if(target>today){
    const own=await ctx.db.prepare('SELECT 1 FROM ledger_effective_period_locks WHERE period=?1').bind(first).first();
    // قرار أحمد 4 Dec 2026: أي كتابة بتاريخ جوّه شهر مقفول = period_locked بالعربي المعتمد، قبل أي شرط تاني.
    return conflict(own?'no eligible next open period within review limit':'a later accounting period is closed and no month after it is open yet','period_locked');
  }
  // The batch fails if any month from the target onwards is closed in the meantime, or the last closed month reopens.
  ctx.tx.assert('SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM ledger_effective_period_locks WHERE period>=?1) AND EXISTS(SELECT 1 FROM ledger_effective_period_locks WHERE period=?2)',[target.slice(0,7),last.period]);
  return target;
}
