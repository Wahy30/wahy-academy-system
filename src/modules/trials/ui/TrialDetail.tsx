// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
import { NamedId, NameText, StatusBadge } from '../../../web/components';
import { labelFor } from '../../../web/labels';
import { formatInstant } from '../../../web/format';
import type { Me } from '../../../web/api';
import type { Teacher } from '../../teachers/ui/client';
import { inFamilyScope } from '../../families/ui/client';
import { canReadTrialFamily, canSeeReport, type TrialLabels } from './client';
import type { Action, BookingFamily, Trial } from './validation';
import { TimeSide } from './TrialSlots';
import { TrialActions } from './TrialActions';
export function GroupStatus({trial}:{trial:Trial}){
  return <>{trial.group_stage==='link_pending'&&<StatusBadge>الرابط لسه متبعتش</StatusBadge>}{trial.group_stage==='join_pending'&&<StatusBadge>الرابط اتبعت، مستني دخول جروب واتساب التجربة</StatusBadge>}{trial.group_stage==='joined'&&<StatusBadge>دخل جروب واتساب التجربة</StatusBadge>}{trial.waiting_group_link&&trial.group_link_deadline_at&&<p className="hint">مهلة جروب واتساب التجربة: {formatInstant(trial.group_link_deadline_at)}</p>}</>;
}
export function TrialDetail({me,trial,own,known,family,teachers,labels,busy,onAction,onRebook}:{me:Me;trial:Trial;own:Teacher|null;known:readonly Trial[];family:BookingFamily|null;teachers:readonly Teacher[];labels:TrialLabels;busy:boolean;onAction:(a:Action)=>void;onRebook:()=>void}){
  const visibleFamily=family&&family.id===trial.family_id&&canReadTrialFamily(me)&&inFamilyScope(me,family)?family:null;
  return <><section className="card"><div className="screen-heading"><h3>تفاصيل التجربة</h3><StatusBadge>{labelFor(labels.trial_statuses,trial.status)}</StatusBadge></div><dl className="trial-details">
    <dt>الأسرة</dt><dd><NameText>{visibleFamily ? (visibleFamily.parent_name??'بدون اسم') : <NamedId id={trial.family_id}/>}</NameText></dd><dt>الطفل</dt><dd><NameText>{visibleFamily?.children.find(c=>c.id===trial.child_id)?.name??trial.child_id}</NameText></dd><dt>المدرس</dt><dd><NameText>{teachers.find(t=>t.id===trial.teacher_id)?.name??(own?.id===trial.teacher_id?own.name:trial.teacher_id)}</NameText></dd>
    <dt>القاهرة</dt><dd><TimeSide side={trial.cairo}/></dd><dt>العميل</dt><dd><TimeSide side={trial.client}/></dd><dt>المدة</dt><dd>{trial.duration_min} دقيقة</dd><dt>جروب واتساب التجربة</dt><dd><GroupStatus trial={trial}/></dd><dt>إرسال العرض</dt><dd>{trial.offer_sent_at?formatInstant(trial.offer_sent_at):'لسه متسجلش'}</dd>
    {trial.rescheduled_from_id&&<><dt>إعادة حجز من</dt><dd><NamedId id={trial.rescheduled_from_id}/></dd></>}
  </dl>{visibleFamily?.contact_opt_out&&<p className="hint">الأسرة طلبت عدم التواصل. متبعتش رسايل تواصل جديدة.</p>}{me.user.role==='sales'&&!visibleFamily&&<p className="hint">صلاحية التجارب تشمل كل الأسر حاليًا، لكن تفاصيل الأسر محدودة بنطاق حسابك. الإجراءات المسموحة من السيستم تفضل متاحة.</p>}</section>
  <section className="card"><h3>التقرير</h3><StatusBadge>{trial.report?'التقرير مسجل':'التقرير لسه متسجلش'}</StatusBadge>
    {canSeeReport(me)&&trial.report&&<dl className="trial-details"><dt>المستوى</dt><dd>{labelFor(labels.child_levels,trial.report.level_key)}</dd>{trial.report.lessons_per_week!=null&&<><dt>الحصص الأسبوعية</dt><dd>{trial.report.lessons_per_week}</dd></>}<dt>الخطة</dt><dd className="trial-plan">{trial.report.plan??'النص مش متاح'}</dd><dt>تاريخ التسجيل</dt><dd>{formatInstant(trial.report.submitted_at,undefined,'مش محدد')}</dd></dl>}
  </section><TrialActions me={me} trial={trial} own={own} known={known} family={visibleFamily} labels={labels} busy={busy} onAction={onAction} onRebook={onRebook}/></>;
}
