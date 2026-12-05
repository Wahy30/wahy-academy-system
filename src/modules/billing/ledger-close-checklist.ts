// Advisory global close checklist; existing owner-only atomic close/reopen remains authoritative.
import type { Ctx } from './service';
import { fields,ledgerAuth } from './ledger-common';
import { conflict } from './validation';
import { readPeriodState } from './ledger-periods';
import { RECONCILIATION_VIEWS,reconcileLedger } from './ledger-reconciliation';
export async function readPeriodCloseChecklist(ctx:Ctx,input:unknown){
  await ledgerAuth(ctx,false,false,true);const v=fields(input,['period','limit','after']),state=await readPeriodState(ctx,v.period);
  const page=await reconcileLedger(ctx,{limit:v.limit,after:v.after});
  // أداء: كل العدّادات + المسودات في batch واحد (رحلة D1 واحدة) بدل ١٥ رحلة.
  const batched=await ctx.db.batch([
    ...RECONCILIATION_VIEWS.map(view=>ctx.db.prepare('SELECT COUNT(*) AS count FROM '+view)),
    ctx.db.prepare("SELECT COUNT(*) AS count FROM journal_entries WHERE status='draft'"),
    ctx.db.prepare("SELECT id FROM journal_entries WHERE status='draft' ORDER BY id LIMIT 100"),
  ]);
  const countRows=batched.slice(0,RECONCILIATION_VIEWS.length).map(r=>(r.results?.[0]??null) as {count:number}|null);
  const counts=RECONCILIATION_VIEWS.map((view,i)=>{
    const r=countRows[i];
    if(!r||!Number.isSafeInteger(r.count)||r.count<0)throw conflict('reconciliation count unavailable');
    return {view,count:r.count};
  });
  let issue_count=0;for(const c of counts){issue_count+=c.count;if(!Number.isSafeInteger(issue_count))return conflict('reconciliation count exceeds safe integer');}
  const drafts=(batched[RECONCILIATION_VIEWS.length]?.results?.[0]??null) as {count:number}|null;
  if(!drafts||!Number.isSafeInteger(drafts.count)||drafts.count<0)return conflict('draft journal count unavailable');
  const draft_journal_ids=((batched[RECONCILIATION_VIEWS.length+1]?.results??[]) as {id:string}[]).map(j=>j.id);
  return {...state,scope:'global' as const,issue_count,counts,draft_journal_count:drafts.count,draft_journal_ids,draft_journal_ids_truncated:drafts.count>100,ready:issue_count===0&&drafts.count===0&&page.issues.length===0,can_close:!state.locked&&ctx.auth.principal.kind==='user'&&ctx.auth.principal.role==='owner'&&issue_count===0&&drafts.count===0&&page.issues.length===0,can_reopen:state.locked&&ctx.auth.principal.kind==='user'&&ctx.auth.principal.role==='owner',...page};
}
