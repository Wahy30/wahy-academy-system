// «صحة السيستم» (T10-07): owner/admin only. Observational: opening the page never writes or retries anything.
import './reports.css';
import type { Me } from '../../../web/api';
import { PageHeader, StatusBadge } from '../../../web/components';
import { formatInstant } from '../../../web/format';
import { useResource } from '../../../web/useResource';
import { canReadSystemHealth, loadSystemHealth, type CronSignal, type HealthStatus } from './client';
import { NumberValue, ReportResult } from './ReportComponents';

const STATUS_LABEL:Record<HealthStatus,string>={ok:'سليم',stale:'متأخر',failed:'فيه فشل',unknown:'غير معروف'};
const Status=({s,label}:{s:HealthStatus;label?:string})=><span className={'health-status health-'+s}><StatusBadge>{label??STATUS_LABEL[s]}</StatusBadge></span>;
const hours=(ms:number|null)=>ms===null?null:Math.round(ms/36e5*10)/10;
function CronRow({label,c}:{label:string;c:CronSignal}){
  return <tr><th scope="row">{label}</th><td><Status s={c.status}/></td><td>{c.lastSuccessAt?formatInstant(c.lastSuccessAt):'غير متاح'}</td><td><NumberValue value={hours(c.ageMs)} unit="ساعة"/></td><td><NumberValue value={hours(c.thresholdMs)} unit="ساعة"/></td></tr>;
}
export function SystemHealth({me}:{me:Me}){
  if(!canReadSystemHealth(me))return <p role="alert">الصفحة مش متاحة لحسابك.</p>;
  return <Screen me={me}/>;
}
function Screen({me}:{me:Me}){
  const data=useResource('system-health',s=>loadSystemHealth(me,s));
  return <section className="reports-screen" dir="rtl"><PageHeader title="صحة السيستم" action={<button type="button" onClick={data.reload}>تحديث</button>}><p className="reports-intro">المهام الدورية والأحداث والمهام المجدولة والأرقام اليومية. أي فشل بيطلع كمان مهمة تنبيه للإدارة.</p></PageHeader>
    <ReportResult resource={data.resource} reload={data.reload}>{r=><>
      <p className="reports-period">آخر قراءة: {formatInstant(r.asOf)}</p>
      <div className="screen-table-scroll"><table aria-label="المهام الدورية"><thead><tr><th scope="col">الجدول</th><th scope="col">الحالة</th><th scope="col">آخر نجاح</th><th scope="col">من قد إيه</th><th scope="col">الحد</th></tr></thead>
        <tbody><CronRow label="كل 5 دقايق" c={r.cron.every5m}/><CronRow label="اليومي" c={r.cron.daily}/></tbody></table></div>
      <div className="reports-metric-grid">
        <article className="reports-metric"><h4>الأحداث</h4><Status s={r.events.status}/><p>فشلت نهائيًا: <NumberValue value={r.events.failed}/> · مستنية إعادة: <NumberValue value={r.events.retryable}/></p></article>
        <article className="reports-metric"><h4>المهام المجدولة</h4><Status s={r.jobs.status}/><p>في الطابور: <NumberValue value={r.jobs.queued}/> · قيد التشغيل: <NumberValue value={r.jobs.running}/> · فشلت: <NumberValue value={r.jobs.failed}/></p></article>
        <article className="reports-metric"><h4>الأرقام اليومية</h4><Status s={r.dailyStats.status}/><p>مؤشرات مش محدثة: <NumberValue value={r.dailyStats.stale}/> من <NumberValue value={r.dailyStats.total}/></p></article>
        <article className="reports-metric"><h4>تنبيهات النظام المفتوحة</h4><Status s={r.alerts.status} label={r.alerts.status==='ok'?'سليم':'محتاج متابعة'}/><p data-alerts>{r.alerts.status==='ok'?'سليم':'يحتاج انتباه'} · مستحق النهارده: <NumberValue value={r.alerts.dueToday}/> · متأخر: <NumberValue value={r.alerts.overdue}/> · مخطط: <NumberValue value={r.alerts.planned}/></p></article>
      </div></>}</ReportResult>
  </section>;
}
