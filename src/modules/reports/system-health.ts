// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
import { ApiError } from '../../contracts/api';
import { scopeFor } from '../../contracts/permissions';
import { addDays,CAIRO_TZ,cairoToday,zonedToUtc } from '../../shared/time';
import { MAX_EVENT_ATTEMPTS } from '../../contracts/events';
import { CRON_STALE_AFTER_MS } from '../../worker/cron-health-policy';
import { getUserRef } from '../core/queries';
import { countDeadEvents } from '../core/dead-events';
import { countRetryableFailedEvents,readCronHealth,readJobHealthCounts } from '../core/health-queries';
import { countOpenSystemAlertBuckets, countOpenSystemAlerts } from '../tasks/queries';
import { readCurrentFunnelFreshness } from './daily-stats';
import type { Ctx } from './service';

export type HealthStatus='ok'|'stale'|'failed'|'unknown';
/** عتبة تحذير التنبيهات المفتوحة (مهام تشغيلية مفتوحة مش فشل نظام). */
export const ALERT_WARN_COUNT=50;
type CronName=keyof typeof CRON_STALE_AFTER_MS;
type CronReading=Awaited<ReturnType<typeof readCronHealth>>[CronName];

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Human-only operational diagnostics; never broaden the existing permission matrix.
async function requireHealthAccess({db,auth}:Ctx){
  const p=auth.principal;
  if(auth.permission!=='system.health'||auth.scope!=='all'||p.kind!=='user'||(p.role!=='owner'&&p.role!=='admin')||scopeFor(p.role,'system.health')!=='all')
    throw new ApiError('forbidden','system health is not available for this role');
  const user=await getUserRef(db,p.userId);
  if(!user?.active||user.role!==p.role)throw new ApiError('forbidden','system health is not available for this role');
}

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Compare exact elapsed milliseconds; latest failure and stale last success are independent.
function cronSignal(name:CronName,h:CronReading,now:Date){
  const threshold_ms=CRON_STALE_AFTER_MS[name],clock=now.getTime();
  const at=h.at===null?null:Date.parse(h.at),last=h.last_success_at===null?null:Date.parse(h.last_success_at);
  const valid=at!==null&&Number.isFinite(at)&&at<=clock&&(last===null||(Number.isFinite(last)&&last<=at));
  const last_success_age_ms=valid&&last!==null?clock-last:null;
  const stale=last_success_age_ms===null?null:last_success_age_ms>threshold_ms;
  const status:HealthStatus=!valid?'unknown':h.result==='failed'?'failed':stale===true?'stale':h.result==='success'&&last_success_age_ms!==null?'ok':'unknown';
  return {status,at:h.at,last_success_at:h.last_success_at,duration_ms:h.duration_ms,last_success_age_ms,threshold_ms,stale};
}

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// GET is observational only. It never writes, refreshes caches, creates alerts or dispatches work.
export async function readSystemHealth(ctx:Ctx,q:URLSearchParams,now=new Date()){
  await requireHealthAccess(ctx);
  if(q.toString()!=='')throw new ApiError('validation','invalid system health query');
  const {db}=ctx,today=cairoToday(now);
  // قرار 4 Dec 2026 (Odoo): «غير معروف» اتشالت من التنبيهات المفتوحة — الحالة بتتحسب من تاريخ الاستحقاق
  // بتوقيت القاهرة: المتأخر + المستحق النهارده = «يحتاج انتباه»، والمخطط بيتعرض لوحده.
  const dayStart=zonedToUtc(today,'00:00',CAIRO_TZ).toISOString(),nextDayStart=zonedToUtc(addDays(today,1),'00:00',CAIRO_TZ).toISOString();
  const [heartbeat,failed_count,retryable_failed_count,jobs,stats,open_count,buckets]=await Promise.all([
    readCronHealth(db,now),countDeadEvents(db),countRetryableFailedEvents(db),readJobHealthCounts(db),readCurrentFunnelFreshness(db,today),countOpenSystemAlerts(db),countOpenSystemAlertBuckets(db,dayStart,nextDayStart)
  ]);
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  const eventStatus:HealthStatus=failed_count>0?'failed':retryable_failed_count>0?'unknown':'ok';
  // QA 4 Dec 2026: مهمة «قيد التشغيل» مش تكتّل — كانت بتخلّي الحالة «غير معروف» والطابور فاضي.
  // التكتّل بقى بمعنى «فيه مهام مستنية في الطابور» (queued)؛ التشغيل نفسه مش مشكلة.
  // TODO(owner): define abnormal backlog age/count. A nonempty queue is not itself a failure.
  const backlog_status:HealthStatus=jobs.queued_count===0?'ok':'unknown';
  const failed_status:HealthStatus=jobs.failed_count>0?'failed':'ok';
  const jobStatus:HealthStatus=failed_status==='failed'?'failed':backlog_status;
  // TODO(owner): confirm post-midnight freshness grace. This is calendar/source freshness, not a new alert threshold.
  const metrics=stats.metrics.map(m=>{
    const status:HealthStatus=m.last_stat_date===null?'unknown':m.last_stat_date!==today||m.source_current!==true?'stale':'ok';
    return {...m,status};
  });
  const statsStatus:HealthStatus=metrics.some(m=>m.status==='stale')?'stale':metrics.length===0||metrics.some(m=>m.status==='unknown')?'unknown':'ok';
  // مستحق النهارده أو متأخر ← «يحتاج انتباه»؛ المخطط لوحده مش مشكلة.
  const due_total=buckets.overdue+buckets.due_today;
  const alertStatus:HealthStatus=due_total===0?'ok':'stale';
  return {
    source:'system' as const,timezone:CAIRO_TZ,as_of:now.toISOString(),today,
    cron:{every5m:cronSignal('every5m',heartbeat.every5m,now),daily:cronSignal('daily',heartbeat.daily,now)},
    events:{status:eventStatus,failed_count,retryable_failed_count,max_attempts:MAX_EVENT_ATTEMPTS},
    jobs:{status:jobStatus,...jobs,backlog_status,failed_status},
    daily_stats:{status:statsStatus,window:'current_month_to_date' as const,window_days:stats.window_days,metrics},
    system_alerts:{status:alertStatus,open_count,due_today:buckets.due_today,overdue:buckets.overdue,planned:buckets.planned,undated:buckets.undated,due_total}
  };
}

export type SystemHealthDto=Awaited<ReturnType<typeof readSystemHealth>>;
