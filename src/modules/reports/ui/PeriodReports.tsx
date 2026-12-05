// Weekly and owner monthly reports (T10-06). Read-only views of existing server composites.
import { useState } from 'react';
import type { Me } from '../../../web/api';
import { can } from '../../../web/access';
import { todayInCairo } from '../../../web/format';
import { loadLabels, labelFor } from '../../../web/labels';
import { useResource } from '../../../web/useResource';
import { loadMonthly, loadWeekly, previousMonth, type PeriodFunnel, type Ratio } from './client';
import { Metric, MonthFilter, NumberValue, Period, ReportResult, SampleView } from './ReportComponents';

/** العينة صغيرة؟ (نفس القاعدة في شاشة التقارير وكارت الرئيسية — الرقم لازم يبقى واحد في الاتنين). */
export const isSmallRatio=(r:{denominator:number|null;smallSample:boolean|null})=>r.smallSample===true||(r.denominator!==null&&r.denominator<5);
export const SMALL_SAMPLE_TEXT='عينة صغيرة جداً';
function RatioMetric({label,r}:{label:string;r:Ratio}){
  const sample=r.denominator===null||r.smallSample===null?null:{count:r.denominator,small_sample:r.smallSample};
  // QA 4 Dec 2026: نسبة على عينة ١ طلعت «4,200%» — رقم مش مفهوم. العينة الصغيرة بتتكتب صريحة بدل نسبة.
  if(isSmallRatio(r))
    return <article className="reports-metric reports-tone-neutral"><h4>{label}</h4><div className="reports-metric-value">{SMALL_SAMPLE_TEXT}</div><SampleView sample={sample}/></article>;
  return <Metric label={label} value={r.percent} unit="%" sample={sample}/>;
}
function FunnelSummary({p}:{p:PeriodFunnel}){
  const f=p.funnel;
  return <>{!f.available&&<p className="reports-notice" role="status">ملخص الفترة لسه بيتحسب؛ الأرقام غير متاحة مش صفر.</p>}
    <div className="reports-metric-grid">
      <Metric label="أسر دخلت مرحلة تجربة محجوزة" value={f.entered.trial_booked} unit="أسرة" sample={f.stageSamples.trial_booked}/>
      <Metric label="أسر حضرت التجربة" value={f.entered.trial_attended} unit="أسرة" sample={f.stageSamples.trial_attended}/>
      <Metric label="أسر دخلت مدفوع أو نشط" value={f.converted} unit="أسرة" sample={f.convertedSample} tone="positive"/>
      <RatioMetric label="اتحوّلوا ÷ حضروا التجربة" r={p.perAttended}/>
      <RatioMetric label="المدفوع ÷ المحادثات الجديدة" r={p.perNewConversation}/>
    </div>
    <p className="reports-note">نسب حركة الفترة بتاريخ الحدث، مش فوج متطابق؛ ممكن تعدي 100%. التجديد ممكن يتحسب في المدفوع.</p></>;
}
export function WeeklyReport({me}:{me:Me}){
  const data=useResource('weekly',s=>loadWeekly(me,s));
  return <><header className="reports-panel-heading"><h3>التقرير الأسبوعي</h3><p>آخر 7 أيام كاملة بتوقيت القاهرة.</p></header>
    <button type="button" onClick={data.reload}>تحديث</button>
    <ReportResult resource={data.resource} reload={data.reload}>{r=><><Period from={r.from} to={r.to}/><FunnelSummary p={r.current}/></>}</ReportResult></>;
}
export function MonthlyReport({me}:{me:Me}){
  const [month,setMonth]=useState(()=>previousMonth(todayInCairo().slice(0,7))),data=useResource(month,s=>loadMonthly(me,month,s)),
    labels=useResource(can(me,'account.self')?'report-stop-labels':null,s=>loadLabels('stop_reasons',s));
  const name=(key:string)=>labels.resource.status==='ready'&&labels.resource.data.some(l=>l.key===key)?labelFor(labels.resource.data,key):key;
  return <><header className="reports-panel-heading"><h3>تقرير المالك الشهري</h3><p>شهر كامل مقارنة بالشهر اللي قبله: الفانل والساعات وأسباب التوقف.</p></header><MonthFilter month={month} onApply={setMonth} onRefresh={data.reload}/>
    <ReportResult resource={data.resource} reload={data.reload}>{r=><><Period month={r.month}/>
      <section className="reports-subsection"><h3>الفانل — <bdi>{r.month}</bdi></h3><FunnelSummary p={r.current}/></section>
      <section className="reports-subsection"><h3>الفانل — الشهر اللي فات <bdi>{r.previousMonth}</bdi></h3><FunnelSummary p={r.previous}/></section>
      <section className="reports-subsection"><h3>الساعات</h3>{r.current.hours===null?<p className="reports-notice">بيانات الساعات أكبر من حد القراءة الآمن؛ غير متاحة.</p>:
        <div className="reports-metric-grid">
          <Metric label="الساعات المضافة" value={r.current.hours.metrics.added_hours} unit="ساعة" tone="positive"/>
          <Metric label="الساعات الواقفة" value={r.current.hours.metrics.stopped_hours} unit="ساعة" tone="warning"/>
          <Metric label="الساعات آخر الشهر" value={r.current.hours.metrics.closing_hours} unit="ساعة"/>
          <Metric label="نسبة التوقف بالساعات" value={r.current.hours.metrics.hours_churn_percent} unit="%" tone="warning"/>
          <Metric label="نسبة التوقف بعدد الطلاب" value={r.current.hours.metrics.student_churn_percent} unit="%"/>
          <Metric label="عدد التغييرات" value={r.current.hours.changes}/>
          <Metric label="الساعات الواقفة الشهر اللي فات" value={r.previous.hours?.metrics.stopped_hours??null} unit="ساعة"/>
        </div>}</section>
      <section className="reports-subsection"><h3>أكتر أسباب التوقف</h3>{r.stopReasons===null?<p className="reports-notice">غير متاح.</p>:!r.stopReasons.reasons.length?<p>مفيش توقف مسجل في الشهرين.</p>:
        <ol className="reports-reason-list">{r.stopReasons.reasons.map(a=><li key={a.key}><strong>{name(a.key)}</strong>: <NumberValue value={a.count}/> حالة · <NumberValue value={a.hours}/> ساعة (الشهر اللي فات <NumberValue value={a.previousCount}/>)</li>)}</ol>}
        {r.stopReasons&&<SampleView sample={r.stopReasons.currentSample}/>}</section></>}</ReportResult></>;
}
