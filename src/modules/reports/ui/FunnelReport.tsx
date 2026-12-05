import { useState } from 'react';
import type { Me } from '../../../web/api';
import { can } from '../../../web/access';
import { STAGE_KEYS, type StageKey } from '../../../contracts/types';
import { loadLabels } from '../../../web/labels';
import { useResource } from '../../../web/useResource';
import { loadFunnel, loadFunnelFamilies, reportGaps, type FunnelBasis } from './client';
import { FunnelChart } from './OwnerCharts';
import { Bars, defaultRange, GapPanel, Metric, numberText, Period, RangeFilter, ReportEmpty, ReportResult } from './ReportComponents';
// Match Core's STAGE_DEFAULT_LABELS (core/labels.ts) without importing its worker dependencies.
export const STAGE_DEFAULT_LABELS: Record<StageKey, string> = {
  new_conversation: 'محادثة جديدة',
  qualified: 'عميل مؤهل',
  trial_booked: 'تجربة محجوزة',
  trial_attended: 'تجربة حضرت',
  offer_sent: 'عرض اتقدم',
  subscribed_unpaid: 'مشترك (مستني الدفع)',
  paid: 'مدفوع',
  active: 'مستمر',
  lost: 'خسارة',
  disqualified: 'غير مؤهل',
};
export function FunnelReport({me,initialBasis}:{me:Me;initialBasis?:string}){
  // قرار 4 Dec 2026: من غير تحديد صريح، الأساس الافتراضي «بتاريخ أول محادثة» (نفس أرقام الرئيسية).
  const [range,setRange]=useState(defaultRange),[basis,setBasis]=useState<FunnelBasis>(initialBasis==='event_date'?'event_date':'first_conversation'),[openStage,setOpenStage]=useState<StageKey|null>(null),data=useResource(JSON.stringify([range,basis]),s=>loadFunnel(me,range.from,range.to,s,basis)),labels=useResource(can(me,'account.self')?'report-stage-labels':null,s=>loadLabels('stages',s));
  const dflt=defaultRange(),isDefaultRange=range.from===dflt.from&&range.to===dflt.to;
  const stageName=(key:StageKey)=>(labels.resource.status==='ready'?labels.resource.data.find(l=>l.key===key)?.label:undefined)??STAGE_DEFAULT_LABELS[key]??key;
  return <><header className="reports-panel-heading"><h3>مراحل التحويل</h3><p>{basis==='event_date'?'عدد الأسر المختلفة التي دخلت كل مرحلة خلال الفترة، بناءً على تاريخ الحدث (مش نفس أساس «أول محادثة» اللي في الرئيسية، فالأرقام ممكن تختلف).':'الأسر اللي أول محادثة ليها في الفترة، ووصلت لحد فين (بيحكم على الإعلانات).'}</p></header>
    <fieldset className="reports-basis"><legend>طريقة الحساب</legend><label><input type="radio" name="funnel-basis" checked={basis==='event_date'} onChange={()=>setBasis('event_date')}/> بتاريخ الحدث</label><label><input type="radio" name="funnel-basis" checked={basis==='first_conversation'} onChange={()=>setBasis('first_conversation')}/> بتاريخ أول محادثة</label></fieldset>
    <RangeFilter range={range} onApply={setRange} onRefresh={()=>{data.reload();labels.reload();}}/>
    <ReportResult resource={data.resource} reload={data.reload}>{r=><><Period from={r.from} to={r.to}/>{isDefaultRange&&<p className="reports-note" data-default-range>دي الفترة الافتراضية (آخر ٣٠ يوم). بتتغير لما تختار فترة وتدوس «عرض التقرير».</p>}{!r.available&&<p className="reports-notice" role="status">ملخص الفترة دي لسه بيتحسب. جرّب تاني بعد شوية؛ الأرقام مش صفر، هي غير متاحة.</p>}{r.available&&<><div className="reports-metric-grid"><Metric label="أسر دخلت مدفوع أو نشط" value={r.converted} unit="أسرة" sample={r.convertedSample} tone="positive"/>{r.basis==='first_conversation'&&<><Metric label="أسر أول محادثة في الفترة" value={r.cohortSize} unit="أسرة" sample={r.cohortSample}/><Metric label="نسبة اللي دفعوا من الفوج" value={r.conversionPercent} unit="%" sample={r.cohortSample} tone="positive"/></>}</div><p className="reports-notice">{r.basis==='first_conversation'?'الرقم مش عدد أول دفعة فعلية: الأسرة ممكن تتكرر في فترة تانية، وإنشاء كارت بدون انتقال لا يدخل في الحساب. النسبة محسوبة على فوج الأسر اللي أول محادثة ليها في الفترة.':'الرقم مش عدد أول دفعة فعلية: الأسرة ممكن تتكرر في فترة تانية، وإنشاء كارت بدون انتقال لا يدخل في الحساب. الأعداد ليست فوجًا واحدًا ولا نسب تحويل.'}</p>
      {STAGE_KEYS.every(k=>r.entered[k]===0)&&r.converted===0&&<ReportEmpty message="مفيش انتقالات مراحل مسجلة خلال الفترة."/>}
      <section className="reports-subsection"><h3>الأسر الداخلة في كل مرحلة</h3>{r.basis==='first_conversation'?<><FunnelChart funnel={r} stageName={stageName} onStage={setOpenStage}/>{openStage&&<StageFamiliesPanel me={me} from={range.from} to={range.to} stage={openStage} stageName={stageName} onClose={()=>setOpenStage(null)}/>}</>:<Bars label="عدد الأسر في كل مرحلة" items={STAGE_KEYS.map(k=>({label:stageName(k),value:r.entered[k],sample:r.stageSamples[k]}))}/>}</section></>}</>}</ReportResult>
    <GapPanel items={[{label:'التحويل لأول دفعة فعلية',value:reportGaps.firstPayment,why:'التمييز بين أول دفعة والتجديد غير متوفر.'},{label:'نسب التحويل بتاريخ الحدث',value:reportGaps.conversionRate,why:'مفيش مقام فوج بتاريخ الحدث؛ النسبة متاحة بطريقة أول محادثة بس.'}]}/>
  </>;
}

// قايمة الأسر ورا الرقم (قرار الأربعة ٣:٤٤ م): العدد من السيرفر من نفس استعلام الرقم، والقايمة بتوريه.
const SOURCE_LABELS: Record<'event' | 'direct' | 'import', string> = { event: 'حدث', direct: 'مباشر', import: 'استيراد' };
export function StageFamiliesPanel({ me, from, to, stage, stageName, onClose }: { me: Me; from: string; to: string; stage: StageKey; stageName: (k: StageKey) => string; onClose: () => void }) {
  const res = useResource(JSON.stringify([from, to, stage]), (s) => loadFunnelFamilies(me, from, to, stage, s));
  return <section className="reports-subsection" aria-label={'أسر مرحلة ' + stageName(stage)}>
    <header className="reports-panel-heading"><h4>أسر «{stageName(stage)}»</h4><button type="button" className="link" onClick={onClose}>إغلاق القايمة</button></header>
    <ReportResult resource={res.resource} reload={res.reload}>{d => <>
      <p className="reports-note">نفس رقم المرحلة من نفس الاستعلام: {numberText(d.count)} أسرة.{d.returned < d.count ? ' بنعرض أول ' + numberText(d.returned) + ' بس، والباقي بنفس الترتيب.' : ''}</p>
      {d.families.length === 0 ? <p role="status" className="reports-notice">مفيش أسر في المرحلة دي خلال الفترة.</p> :
        <div className="reports-table-scroll"><table aria-label="أسر المرحلة"><thead><tr><th>الأسرة</th><th>المرحلة الحالية</th><th>مصدر الدخول</th></tr></thead>
          <tbody>{d.families.map(f => <tr key={f.id}><td>{f.name ? <bdi dir="auto">{f.name}</bdi> : <>أسرة بدون اسم <span className="reports-note" dir="ltr">{f.id.slice(-4)}</span></>}</td><td>{stageName(f.current_stage)}</td><td>{SOURCE_LABELS[f.entry_source]}</td></tr>)}</tbody></table></div>}
    </>}</ReportResult>
  </section>;
}
