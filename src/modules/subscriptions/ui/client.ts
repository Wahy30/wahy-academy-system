import { api, HttpError, type Me } from '../../../web/api';
import { permissionScope } from '../../../web/access';
import { loadLabels } from '../../../web/labels';
import type { Teacher } from '../../teachers/ui/client';
import { getFamily, listFamilies } from '../../families/ui/client';
import { getHistory } from '../../pipeline/ui/client';
import { STAGE_KEYS } from '../../../contracts/types';
import { getMyTeacher, listTeachers } from '../../teachers/ui/client';
import { LIST_LIMIT_MAX, NOTE_MAX, STOP_REASON_KEYS, SUBSCRIPTION_STATUS_KEYS } from '../keys';
import { addDays, CAIRO_TZ, isIanaZone, isIsoDate, localDate } from '../../../shared/time';
import { assertConflictAck, assertConflictLesson, conflictRequest, CONFLICT_STATUSES, orderedConflicts, parseConflict, sameConflict, validConflictQuery, lifecycleState, lifecycleRequest, sameSlots, bookingPlan, bookingBody, matchesBooking, matchesBookingMoney, parseCapacity, validBookingTeacher, defaultSubscriptions, lessonActionBody, lessonIntent, instant, malformed, nonempty, nullableDate, nullableId, nullableInstant, oneOf, orderedLessons, orderedPackages, orderedSchedules, orderedSubscriptions, parseLesson, parsePackageRef, parsePrice, parseSchedule, record, unique, validCurrency, validLessonQuery, validMoney, validSubscriptionQuery } from './validation';
import type { ConflictAction, ConflictIntent, ConflictQuery, ConflictResult, ConflictSubscription, LessonConflict, LifecycleAction, LifecycleIntent, LifecycleKind, LifecycleResult, BookingCapacity, BookingDraft, BookingFamily, BookingFamilyChoice, BookingPlan, BookingResult, LessonAction, LessonIntent, LessonWriteResult, FamilyNames, Lesson, LessonLabels, LessonQuery, Limited, Package, Subscription, SubscriptionLabels, SubscriptionQuery } from './types';
const denied=()=>new HttpError(403,'forbidden'),invalid=()=>new HttpError(400,'validation'),notFound=()=>new HttpError(404,'not_found');
export const readSubscriptions=(me:Me)=>permissionScope(me,'subscriptions.read')==='all';
export const readLessons=(me:Me)=>{const s=permissionScope(me,'subscriptions.read');return s==='all'||s==='own';};
export const seeMoney=(me:Me)=>permissionScope(me,'billing.read')==='all';
export const seeNotes=(me:Me)=>permissionScope(me,'subscriptions.write')==='all';
export const readFamilyNames=(me:Me)=>readSubscriptions(me)&&!!permissionScope(me,'families.read');
export const inFamilyNamesScope=(me:Me,f:FamilyNames)=>permissionScope(me,'families.read')==='all'||(permissionScope(me,'families.read')==='own'&&f.assignee_id===me.user.id);
const ownProfile=(me:Me,t:Teacher|null)=>t!==null&&t.user_id===me.user.id;
export const inLessonScope=(me:Me,l:Pick<Lesson,'teacher_id'>,own:Teacher|null)=>permissionScope(me,'subscriptions.read')==='all'||(permissionScope(me,'subscriptions.read')==='own'&&ownProfile(me,own)&&own?.id===l.teacher_id);
export async function ownLessonTeacher(me:Me,signal:AbortSignal):Promise<Teacher>{
  if(permissionScope(me,'subscriptions.read')!=='own')throw denied();
  return (await getMyTeacher(me,signal)).teacher;
}
export async function subscriptionLabels(me:Me,signal:AbortSignal):Promise<SubscriptionLabels>{
  if(!readSubscriptions(me))throw denied();
  const [packages,subscription_statuses,stop_reasons]=await Promise.all([loadLabels('packages',signal),loadLabels('subscription_statuses',signal),loadLabels('stop_reasons',signal)]);
  return {packages,subscription_statuses,stop_reasons};
}
export async function lessonLabels(me:Me,signal:AbortSignal):Promise<LessonLabels>{
  if(!readLessons(me))throw denied();
  const [lesson_statuses,changed_by_parties]=await Promise.all([loadLabels('lesson_statuses',signal),loadLabels('changed_by_parties',signal)]);
  return {lesson_statuses,changed_by_parties};
}
function parseSubscription(v:unknown,me:Me):Subscription{
  if(!record(v)||!nonempty(v.id)||!nonempty(v.child_id)||!nonempty(v.family_id)||!nonempty(v.teacher_id)||!oneOf(v.status,SUBSCRIPTION_STATUS_KEYS)||!oneOf(v.source,['manual','import'] as const)||!isIsoDate(v.start_date)||!nullableDate(v.end_date)||!nullableInstant(v.paused_at)||!nullableDate(v.pause_return_date)||!(v.pause_reservation_state===null||oneOf(v.pause_reservation_state,['held','released'] as const))||!nullableDate(v.pause_hold_until)||!nullableDate(v.pause_warning_on)||!nullableDate(v.pause_released_on)||!(v.stop_reason_key===null||oneOf(v.stop_reason_key,STOP_REASON_KEYS))||!nullableId(v.replaces_subscription_id)||!isIanaZone(v.schedule_tz)||!nullableDate(v.lessons_generated_until)||!Array.isArray(v.schedules)||!instant(v.created_at)||!instant(v.updated_at))throw malformed();
  const schedules=v.schedules.map(parseSchedule);if(!unique(schedules))throw malformed();
  const out:Subscription={id:v.id,child_id:v.child_id,family_id:v.family_id,teacher_id:v.teacher_id,package:v.package===null?null:parsePackageRef(v.package),status:v.status,source:v.source,start_date:v.start_date,end_date:v.end_date,paused_at:v.paused_at,pause_return_date:v.pause_return_date,pause_reservation_state:v.pause_reservation_state,pause_hold_until:v.pause_hold_until,pause_warning_on:v.pause_warning_on,pause_released_on:v.pause_released_on,stop_reason_key:v.stop_reason_key,replaces_subscription_id:v.replaces_subscription_id,schedule_tz:v.schedule_tz,lessons_generated_until:v.lessons_generated_until,schedules:orderedSchedules(schedules),created_at:v.created_at,updated_at:v.updated_at};
  if(seeMoney(me)){
    if(v.agreed_amount!==undefined&&v.agreed_amount!==null){if(!validMoney(v.agreed_amount))throw malformed();out.agreed_amount=v.agreed_amount;}
    if(v.currency!==undefined&&v.currency!==null){if(!validCurrency(v.currency))throw malformed();out.currency=v.currency;}
    if(v.price_list_id!==undefined){if(!nullableId(v.price_list_id))throw malformed();out.price_list_id=v.price_list_id;}
  }
  if(seeNotes(me))for(const k of ['stop_note','pause_note'] as const){const n=v[k];if(n!==undefined){if(n!==null&&(typeof n!=='string'||n.length>NOTE_MAX))throw malformed();out[k]=n as string|null;}}
  return out;
}
function parsePackage(v:unknown,me:Me):Package{
  if(!record(v)||typeof v.active!=='boolean')throw malformed();
  const out:Package={...parsePackageRef(v),active:v.active};
  if(seeMoney(me)&&v.prices!==undefined){if(!Array.isArray(v.prices))throw malformed();const prices=v.prices.map(parsePrice);if(!unique(prices))throw malformed();out.prices=prices;}
  return out;
}
function array(data:unknown,key:string):unknown[]{if(!record(data)||!Array.isArray(data[key]))throw malformed();return data[key] as unknown[];}
export async function listSubscriptions(me:Me,q:SubscriptionQuery,signal:AbortSignal):Promise<Limited<Subscription>>{
  if(!readSubscriptions(me))throw denied();
  if(!validSubscriptionQuery(q))throw invalid();
  const p=new URLSearchParams({limit:String(q.limit)});for(const k of ['status','teacher_id','child_id','family_id','pause_reservation_state'] as const)if(q[k])p.set(k,q[k]);
  const body=await api<{subscriptions?:unknown[];total?:unknown}>('GET','/subscriptions?'+p,undefined,signal);
  const rows=array(body,'subscriptions').map(v=>parseSubscription(v,me));
  const total=typeof body.total==='number'?body.total:undefined;
  if(!unique(rows))throw malformed();
  // family_id is canonicalized by server; do not discard a canonical replacement.
  return {rows:orderedSubscriptions(rows.filter(r=>(!q.status||r.status===q.status)&&(!q.teacher_id||r.teacher_id===q.teacher_id)&&(!q.child_id||r.child_id===q.child_id)&&(!q.pause_reservation_state||r.status==='paused'&&r.pause_reservation_state===q.pause_reservation_state))),limitReached:rows.length>=q.limit,...(total===undefined?{}:{total})};
}
export async function getSubscription(me:Me,id:string,signal:AbortSignal):Promise<Subscription>{
  if(!readSubscriptions(me))throw denied();
  if(!nonempty(id))throw invalid();
  const v=await api<unknown>('GET','/subscriptions/'+encodeURIComponent(id),undefined,signal);
  if(!record(v))throw malformed();const s=parseSubscription(v.subscription,me);
  if(s.id!==id)throw notFound();return s;
}
export async function listPackages(me:Me,signal:AbortSignal):Promise<Package[]>{
  if(!readSubscriptions(me))throw denied();
  const rows=array(await api<unknown>('GET','/subscriptions/packages',undefined,signal),'packages').map(v=>parsePackage(v,me));
  if(!unique(rows))throw malformed();return orderedPackages(rows);
}
export async function listLessons(me:Me,q:LessonQuery,own:Teacher|null,signal:AbortSignal,after?:{starts_at:string;id:string}):Promise<Limited<Lesson>>{
  if(!readLessons(me))throw denied();
  if(permissionScope(me,'subscriptions.read')==='own'&&!ownProfile(me,own))throw denied();
  if(!validLessonQuery(q))throw invalid();
  if(q.teacher_id&&!inLessonScope(me,{teacher_id:q.teacher_id},own))throw denied();
  const p=new URLSearchParams({from:q.from,to:q.to,limit:String(q.limit)});for(const k of ['status','teacher_id','subscription_id'] as const)if(q[k])p.set(k,q[k]);
  if(after)p.set('after',after.starts_at+'|'+after.id);
  const body=await api<{lessons?:unknown[];total?:unknown}>('GET','/lessons?'+p,undefined,signal);
  const rows=array(body,'lessons').map(parseLesson);
  const total=typeof body.total==='number'?body.total:undefined;
  if(!unique(rows))throw malformed();
  return {rows:orderedLessons(rows.filter(r=>inLessonScope(me,r,own)&&(!q.teacher_id||q.teacher_id===r.teacher_id)&&(!q.status||q.status===r.status)&&(!q.subscription_id||q.subscription_id===r.subscription_id)&&r.cairo.date>=q.from&&r.cairo.date<q.to)),limitReached:rows.length>=q.limit,...(rows.length>=q.limit?{next:{starts_at:rows[rows.length-1]!.starts_at,id:rows[rows.length-1]!.id}}:{}),...(total===undefined?{}:{total})};
}
// The server scopes family detail; never keep the full family payload or contacts.
export async function familyNames(me:Me,id:string,signal:AbortSignal):Promise<FamilyNames>{
  if(!readFamilyNames(me))throw denied();
  if(!nonempty(id))throw invalid();
  const v=await api<unknown>('GET','/families/'+encodeURIComponent(id),undefined,signal);
  if(!record(v)||!record(v.family)||!nonempty(v.family.id)||!nonempty(v.family.assignee_id)||!(v.family.parent_name===null||typeof v.family.parent_name==='string')||!Array.isArray(v.children))throw malformed();
  const f=v.family,children=v.children.map(c=>{if(!record(c)||!nonempty(c.id)||!nonempty(c.name))throw malformed();return {id:c.id,name:c.name};});
  if(!unique(children))throw malformed();
  const out:FamilyNames={id:f.id as string,assignee_id:f.assignee_id as string,parent_name:f.parent_name as string|null,children};
  if(out.id!==id||!inFamilyNamesScope(me,out))throw notFound();return out;
}

export const canManageLessons=(me:Me)=>readLessons(me)&&permissionScope(me,'subscriptions.write')==='all';
export const canAttendLesson=(me:Me,row:Lesson,own:Teacher|null)=>{
  if(!readLessons(me))return false;
  const s=permissionScope(me,'subscriptions.attendance');
  return s==='all'||(s==='own'&&own!==null&&own.active&&own.user_id===me.user.id&&own.id===row.teacher_id);
};
export function canLessonAction(me:Me,row:Lesson,own:Teacher|null,kind:LessonAction['kind'],now=new Date()){
  if(row.status!=='scheduled')return false;
  if(kind==='attendance')return canAttendLesson(me,row,own)&&Date.parse(row.starts_at)<=now.getTime();
  if(!canManageLessons(me))return false;
  if(kind==='substitute')return Date.parse(row.starts_at)>now.getTime();
  return kind==='cancel'||kind==='reschedule';
}
export async function listActionTeachers(me:Me,signal:AbortSignal):Promise<Teacher[]>{
  if(!canManageLessons(me)||permissionScope(me,'teachers.read')!=='all')throw denied();
  return (await listTeachers(me,'true',signal)).filter(t=>t.active&&t.user_id!==null);
}
function ackLesson(data:unknown):Lesson{if(!record(data))throw malformed();return parseLesson(data.lesson);}
function assertSameLesson(row:Lesson,ack:Lesson,teacher:string,status:Lesson['status'],party:Lesson['changed_by_party']){
  if(ack.id!==row.id||ack.subscription_id!==row.subscription_id||ack.family_id!==row.family_id||ack.teacher_id!==teacher||ack.status!==status||ack.starts_at!==row.starts_at||ack.duration_min!==row.duration_min||ack.changed_by_party!==party||ack.updated_at<=row.updated_at)throw malformed();
}
function assertReplacement(row:Lesson,ack:Lesson,a:Extract<LessonIntent,{kind:'reschedule'}>){
  if(ack.id===row.id||ack.subscription_id!==row.subscription_id||ack.family_id!==row.family_id||ack.teacher_id!==(a.teacher_id??row.teacher_id)||ack.status!=='scheduled'||ack.starts_at!==a.starts_at||ack.duration_min!==row.duration_min||ack.changed_by_party!==null||ack.updated_at<=row.updated_at)throw malformed();
}
/** No lesson detail endpoint or cursor. Read the original Cairo day and subscription; absence is not proof. */
export async function reviewLesson(me:Me,row:Lesson,own:Teacher|null,signal:AbortSignal):Promise<Lesson>{
  const result=await listLessons(me,{status:'',teacher_id:'',subscription_id:row.subscription_id,from:row.cairo.date,to:addDays(row.cairo.date,1),limit:200},own,signal);
  const found=result.rows.find(l=>l.id===row.id);
  if(!found||found.family_id!==row.family_id||found.updated_at<row.updated_at)throw malformed();
  return found;
}
export function verifyLessonChange(row:Lesson,ack:Lesson,a:Exclude<LessonIntent,{kind:'reschedule'}>){
  if(a.kind==='attendance')assertSameLesson(row,ack,row.teacher_id,a.status,row.changed_by_party);
  else if(a.kind==='substitute')assertSameLesson(row,ack,a.teacher_id,row.status,row.changed_by_party);
  else assertSameLesson(row,ack,row.teacher_id,'cancelled',a.changed_by_party);
}
function verifyRescheduledOld(row:Lesson,old:Lesson,a:Extract<LessonIntent,{kind:'reschedule'}>,replacementId:string){
  assertSameLesson(row,old,row.teacher_id,'rescheduled',a.changed_by_party);
  if(old.rescheduled_to_id!==replacementId)throw malformed();
}
export class UnverifiedLessonWrite extends Error{constructor(readonly replacementId:string){super('Unverified lesson write');}}
export async function reviewLessonWrite(me:Me,row:Lesson,own:Teacher|null,a:LessonIntent,signal:AbortSignal,expectedReplacementId?:string):Promise<LessonWriteResult>{
  const old=await reviewLesson(me,row,own,signal);
  if(a.kind!=='reschedule'){verifyLessonChange(row,old,a);return {lesson:old};}
  if(!old.rescheduled_to_id||old.rescheduled_to_id===row.id||(expectedReplacementId!==undefined&&old.rescheduled_to_id!==expectedReplacementId))throw malformed();
  verifyRescheduledOld(row,old,a,old.rescheduled_to_id);
  // Use the requested UTC instant converted to Cairo, not a guessed browser-local day.
  const date=localDate(new Date(a.starts_at),CAIRO_TZ);
  const result=await listLessons(me,{status:'',teacher_id:'',subscription_id:row.subscription_id,from:date,to:addDays(date,1),limit:200},own,signal);
  const replacement=result.rows.find(l=>l.id===old.rescheduled_to_id);
  if(!replacement)throw malformed();
  assertReplacement(row,replacement,a);
  return {lesson:old,replacement};
}
const BUSY_SETS=['trials','lessons','schedules','trials, lessons','trials, schedules','lessons, schedules','trials, lessons, schedules'];
/** نصوص 409 المعروفة من السيرفر للحصص (تأجيل/بديل) بالعربي؛ أي نص تاني بيفضل الرسالة العامة. */
export const LESSON_CONFLICTS:Readonly<Record<string,string>>=Object.fromEntries([
  ['المدرس مشغول في الموعد ده','المدرس مشغول في الموعد ده (عنده حصة أو تجربة أو جدول تاني).'],
  ["outside the teacher's availability",'الموعد برا مواعيد إتاحة المدرس. اختار ميعاد جوه أوقات التدريس المتاحة.'],
  ['lesson already started','الحصة بدأت بالفعل.'],
  ['lesson has not started yet','الحصة لسه ما بدأتش.'],
  ['teacher is inactive or has no linked active teacher account','المدرس غير نشط أو مالوش حساب مدرس نشط مربوط.'],
  ['subscription is stopped','الاشتراك موقوف نهائيًا ومينفعش يتعدل.'],
  ['family is being merged; retry','الأسرة بتتدمج دلوقتي. جرّب بعد شوية.'],
  ...['teacher','child'].flatMap(w=>BUSY_SETS.map(s=>[w+' is busy in this period ('+s+')',(w==='teacher'?'المدرس':'الطفل')+' مشغول في الموعد ده (عنده حصة أو تجربة أو جدول تاني).'])),
]);
export async function writeLesson(me:Me,row:Lesson,own:Teacher|null,a:LessonAction,signal:AbortSignal,now=new Date()):Promise<LessonWriteResult>{
  if(!canLessonAction(me,row,own,a.kind,now))throw denied();
  const body=lessonActionBody(row,a,now);
  if(!body)throw invalid();
  const ack=ackLesson(await api<unknown>('POST','/lessons/'+encodeURIComponent(row.id)+'/'+a.kind,body,signal,LESSON_CONFLICTS)),intent=lessonIntent(a);
  if(intent.kind!=='reschedule'){verifyLessonChange(row,ack,intent);return {lesson:ack};}
  assertReplacement(row,ack,intent);
  // POST succeeded; a failed or incomplete verification (even HTTP 4xx) is uncertain, never a retryable write.
  try{
    const old=await reviewLesson(me,row,own,signal);
    verifyRescheduledOld(row,old,intent,ack.id);
    return {lesson:old,replacement:ack};
  }catch{throw new UnverifiedLessonWrite(ack.id);}
}

export const writeSubscriptions=(me:Me)=>readSubscriptions(me)&&permissionScope(me,'subscriptions.write')==='all';
export const canBookSubscription=(me:Me)=>writeSubscriptions(me)&&permissionScope(me,'families.read')==='all'&&permissionScope(me,'teachers.read')==='all';
export const canChangeSubscription=(me:Me,s:Subscription)=>canBookSubscription(me)&&s.status==='active';
export const canOverrideCapacity=(me:Me)=>writeSubscriptions(me)&&(me.user.role==='owner'||me.user.role==='admin');
export async function bookingFamilies(me:Me,cursor:string|undefined,signal:AbortSignal):Promise<{families:BookingFamilyChoice[];next_cursor:string|null}>{
  if(!canBookSubscription(me))throw denied();
  const v=await listFamilies(me,{stage:'',phone:'',cursor},signal);
  if(!record(v)||!Array.isArray(v.families)||!nullableId(v.next_cursor))throw malformed();
  const rows=v.families.map(f=>{if(!record(f)||!nonempty(f.id)||!(f.parent_name===null||typeof f.parent_name==='string'))throw malformed();return {id:f.id,parent_name:f.parent_name};});
  if(!unique(rows))throw malformed();
  return {families:rows,next_cursor:v.next_cursor};
}
export async function bookingFamily(me:Me,id:string,signal:AbortSignal):Promise<BookingFamily>{
  if(!canBookSubscription(me))throw denied();
  if(!nonempty(id))throw invalid();
  const {family:f,children}=await getFamily(me,id,signal);
  if(!record(f)||f.id!==id||!nonempty(f.assignee_id)||!(f.parent_name===null||typeof f.parent_name==='string')||!(f.timezone===null||isIanaZone(f.timezone))||!nullableInstant(f.deleted_at)||!nullableId(f.merged_into_id)||!nullableInstant(f.anonymized_at)||!Array.isArray(children))throw malformed();
  const kids=children.map(c=>{if(!record(c)||!nonempty(c.id)||!nonempty(c.name))throw malformed();return {id:c.id,name:c.name};});
  if(!unique(kids))throw malformed();
  let stage=f.stage_key;
  if(!f.deleted_at&&!f.merged_into_id&&!f.anonymized_at){
    const h=await getHistory(me,id,signal);if(!record(h)||h.family_id!==id||!record(h.current)||!oneOf(h.current.stage_key,STAGE_KEYS))throw malformed();stage=h.current.stage_key;
  }
  if(!oneOf(stage,STAGE_KEYS))throw malformed();
  return {id,assignee_id:f.assignee_id,parent_name:f.parent_name,timezone:f.timezone,stage_key:stage,deleted_at:f.deleted_at,merged_into_id:f.merged_into_id,anonymized_at:f.anonymized_at,children:kids};
}
export async function bookingTeachers(me:Me,signal:AbortSignal):Promise<Teacher[]>{
  if(!canBookSubscription(me))throw denied();
  return (await listTeachers(me,'true',signal)).filter(validBookingTeacher);
}
export async function bookingPackages(me:Me,signal:AbortSignal,currentPackageId?:string):Promise<Package[]>{
  if(!canBookSubscription(me))throw denied();
  return (await listPackages(me,signal)).filter(p=>p.active||p.id===currentPackageId).map(({id,key,lesson_minutes,lessons_per_week,active})=>({id,key,lesson_minutes,lessons_per_week,active}));
}
export async function getBookingCapacity(me:Me,teacherId:string,signal:AbortSignal):Promise<BookingCapacity>{
  if(!canBookSubscription(me))throw denied();
  if(!nonempty(teacherId))throw invalid();
  const v=await api<unknown>('GET','/subscriptions/capacity?'+new URLSearchParams({teacher_id:teacherId}),undefined,signal);
  if(!record(v)||v.teacher_id!==teacherId)throw malformed();
  return parseCapacity(v);
}
export async function bookingSnapshot(me:Me,childId:string,signal:AbortSignal):Promise<Limited<Subscription>>{
  if(!canBookSubscription(me))throw denied();
  if(!nonempty(childId))throw invalid();
  return listSubscriptions(me,{...defaultSubscriptions(),child_id:childId,limit:200},signal);
}
const DST=' (in at least one DST period of the year)';
/** Exact server conflict texts (booking.ts) mapped to safe Arabic reasons; anything else keeps the generic message. */
export const BOOKING_CONFLICTS:Readonly<Record<string,string>>=Object.fromEntries([
  ["schedule is outside the teacher's availability",'الموعد برا مواعيد إتاحة المدرس (بتوقيت إتاحته). اختار ميعاد جوه أوقات التدريس المتاحة أو عدّل إتاحة المدرس.'],
  ['schedule overlaps another subscription of this teacher','الموعد بيتعارض مع اشتراك تاني للمدرس ده.'],
  ['schedule overlaps another subscription of this child','الموعد بيتعارض مع اشتراك تاني للطفل ده.'],
  ['schedule overlaps an upcoming trial or lesson','الموعد بيتعارض مع تجربة أو حصة جاية.'],
  ['teacher is inactive or has no linked active teacher account','المدرس غير نشط أو مالوش حساب مدرس نشط مربوط.'],
  ['family is disqualified','الأسرة مستبعدة، مينفعش اشتراك جديد ليها.'],
  ['family was merged; reload','الأسرة اتدمجت في أسرة تانية. حدّث الصفحة.'],
  ['family was anonymized','الأسرة اتعمل لها إخفاء بيانات.'],
  ['family is being merged; retry','الأسرة بتتدمج دلوقتي. جرّب بعد شوية.'],
  ['subscription changed since you loaded it; reload','الاشتراك اتغير بعد ما فتحته. حدّث الصفحة.'],
].flatMap(([k,v])=>[[k,v],[k+DST,v]]));
export async function writeSubscription(me:Me,d:BookingDraft,f:BookingFamily,t:Teacher,p:Package,signal:AbortSignal,old?:Subscription,now=new Date()):Promise<BookingResult>{
  if(!canBookSubscription(me)||(old&&!canChangeSubscription(me,old)))throw denied();
  const plan=bookingPlan(d,f,t,p,canOverrideCapacity(me),old,now);
  if(!plan)throw invalid();
  const v=await api<unknown>('POST',old?'/subscriptions/'+encodeURIComponent(old.id)+'/change':'/subscriptions',bookingBody(plan),signal,BOOKING_CONFLICTS);
  if(!record(v))throw malformed();
  const subscription=parseSubscription(v.subscription,me);
  if(!matchesBooking(subscription,plan)||(seeMoney(me)&&((plan.currency!==undefined&&subscription.currency!==plan.currency)||!matchesBookingMoney(subscription,plan))))throw malformed();
  return {subscription,capacity:parseCapacity(v.capacity)};
}
/** Read-only reconciliation. A matching row already present before the write is not proof. */
export async function reviewBooking(me:Me,plan:BookingPlan,before:readonly string[],signal:AbortSignal):Promise<{match:Subscription|null;rows:Subscription[];complete:boolean}>{
  const result=await bookingSnapshot(me,plan.child_id,signal);
  if(result.limitReached)return {match:null,rows:result.rows,complete:false};
  const matches=result.rows.filter(s=>!before.includes(s.id)&&matchesBooking(s,plan)&&(!seeMoney(me)||((plan.currency===undefined||s.currency===plan.currency)&&matchesBookingMoney(s,plan))));
  if(matches.length!==1)return {match:null,rows:result.rows,complete:true};
  if(plan.replaces_subscription_id!==null){
    const old=result.rows.find(s=>s.id===plan.replaces_subscription_id);
    if(!old||old.status!=='stopped'||old.stop_reason_key!=='changed'||old.end_date!==plan.start_date||old.updated_at<=(plan.expected_updated_at??''))return {match:null,rows:result.rows,complete:true};
  }
  return {match:matches[0]!,rows:result.rows,complete:true};
}

export const canLifecycle=(me:Me,s:Subscription,kind:LifecycleKind)=>writeSubscriptions(me)&&lifecycleState(s,kind);
export const canLoadRereserve=(me:Me,s:Subscription)=>canLifecycle(me,s,'rereserve')&&permissionScope(me,'teachers.read')==='all';
export async function rereserveTeachers(me:Me,s:Subscription,signal:AbortSignal):Promise<Teacher[]>{
  if(!canLoadRereserve(me,s))throw denied();
  return (await listTeachers(me,'true',signal)).filter(validBookingTeacher);
}
export async function rereserveCapacity(me:Me,s:Subscription,teacherId:string,signal:AbortSignal):Promise<BookingCapacity>{
  if(!canLoadRereserve(me,s))throw denied();
  if(!nonempty(teacherId))throw invalid();
  const v=await api<unknown>('GET','/subscriptions/capacity?'+new URLSearchParams({teacher_id:teacherId}),undefined,signal);
  if(!record(v)||v.teacher_id!==teacherId)throw malformed();
  return parseCapacity(v);
}
function assertLifecycle(me:Me,old:Subscription,s:Subscription,intent:LifecycleIntent){
  if(intent.kind==='rereserve'){
    if(!matchesBooking(s,intent.plan)||s.paused_at!==null||s.pause_return_date!==null||s.pause_reservation_state!==null||s.pause_hold_until!==null||s.pause_warning_on!==null||s.pause_released_on!==null)throw malformed();
  }else{
    if(s.id!==old.id||s.family_id!==old.family_id||s.child_id!==old.child_id||s.teacher_id!==old.teacher_id||s.package?.id!==old.package?.id||s.start_date!==old.start_date||s.schedule_tz!==old.schedule_tz||s.replaces_subscription_id!==old.replaces_subscription_id||!sameSlots(s.schedules,old.schedules))throw malformed();
    if(intent.kind==='pause'){
      if(s.status!=='paused'||s.pause_return_date!==intent.return_date||s.pause_reservation_state!=='held'||s.paused_at===null||s.pause_hold_until===null||s.pause_warning_on===null||s.pause_released_on!==null)throw malformed();
    }else if(intent.kind==='stop'){
      if(s.status!=='stopped'||s.stop_reason_key!==intent.stop_reason_key||s.end_date!==intent.end_date||s.pause_return_date!==null)throw malformed();
    }else if(s.status!=='active'||s.paused_at!==null||s.pause_return_date!==null||s.pause_reservation_state!==null||s.pause_hold_until!==null||s.pause_warning_on!==null||s.pause_released_on!==null)throw malformed();
  }
  if(s.updated_at<=old.updated_at)throw malformed();
  if(seeMoney(me)&&((old.currency!==undefined&&s.currency!==old.currency)||(old.agreed_amount!==undefined&&s.agreed_amount!==old.agreed_amount)||(old.price_list_id!==undefined&&s.price_list_id!==old.price_list_id)))throw malformed();
}
export async function writeLifecycle(me:Me,s:Subscription,a:LifecycleAction,signal:AbortSignal,teacher?:Teacher,now=new Date()):Promise<LifecycleResult>{
  if(!canLifecycle(me,s,a.kind)||(a.kind==='rereserve'&&!canLoadRereserve(me,s)))throw denied();
  const request=lifecycleRequest(s,a,canOverrideCapacity(me),teacher,now);
  if(!request)throw invalid();
  const v=await api<unknown>('POST','/subscriptions/'+encodeURIComponent(s.id)+'/'+(a.kind==='rereserve'?'resume':a.kind),request.body,signal);
  if(!record(v))throw malformed();
  const subscription=parseSubscription(v.subscription,me);
  assertLifecycle(me,s,subscription,request.intent);
  if(a.kind==='rereserve')return {subscription,capacity:parseCapacity(v.capacity)};
  if(a.kind==='resume'){
    const count=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0;
    if(!count(v.conflicts)||!count(v.regenerated)||typeof v.teacher_unavailable!=='boolean')throw malformed();
    return {subscription,resumeSummary:{conflicts:v.conflicts,regenerated:v.regenerated,teacher_unavailable:v.teacher_unavailable}};
  }
  return {subscription};
}
export async function reviewLifecycle(me:Me,old:Subscription,intent:LifecycleIntent,signal:AbortSignal):Promise<{match:Subscription|null;unchanged:boolean}>{
  if(!canLifecycle(me,old,intent.kind))throw denied();
  const current=await getSubscription(me,old.id,signal);
  const unchanged=current.updated_at===old.updated_at&&current.status===old.status&&current.pause_reservation_state===old.pause_reservation_state;
  if(intent.kind!=='rereserve'){
    try{assertLifecycle(me,old,current,intent);return {match:current,unchanged:false};}catch{return {match:null,unchanged};}
  }
  if(unchanged)return {match:null,unchanged:true};
  if(current.family_id!==old.family_id||current.child_id!==old.child_id||current.status!=='stopped'||current.stop_reason_key!=='changed'||current.end_date!==intent.plan.start_date||current.updated_at<=old.updated_at)return {match:null,unchanged:false};
  const result=await listSubscriptions(me,{...defaultSubscriptions(),child_id:old.child_id,limit:200},signal);
  if(result.limitReached)return {match:null,unchanged:false};
  const candidates=result.rows.filter(r=>r.replaces_subscription_id===old.id);
  if(candidates.length!==1)return {match:null,unchanged:false};
  try{assertLifecycle(me,old,candidates[0]!,intent);return {match:candidates[0]!,unchanged:false};}catch{return {match:null,unchanged:false};}
}

export const readConflicts=(me:Me)=>readSubscriptions(me)&&['owner','admin','coordinator','sales'].includes(me.user.role);
export const canResolveConflict=(me:Me,c:LessonConflict)=>readConflicts(me)&&writeSubscriptions(me)&&c.status==='open';
export const canLoadConflictTeachers=(me:Me,c:LessonConflict)=>canResolveConflict(me,c)&&permissionScope(me,'teachers.read')==='all';
export async function listConflicts(me:Me,q:ConflictQuery,signal:AbortSignal):Promise<Limited<LessonConflict>>{
  if(!readConflicts(me))throw denied();
  if(!validConflictQuery(q))throw invalid();
  const p=new URLSearchParams({status:q.status});if(q.subscription_id)p.set('subscription_id',q.subscription_id);
  const rows=array(await api<unknown>('GET','/lesson-conflicts?'+p,undefined,signal),'conflicts').map(parseConflict);
  if(!unique(rows))throw malformed();
  return {rows:orderedConflicts(rows.filter(c=>c.status===q.status&&(!q.subscription_id||c.subscription_id===q.subscription_id))),limitReached:rows.length>=LIST_LIMIT_MAX};
}
export async function conflictSubscription(me:Me,c:LessonConflict,signal:AbortSignal):Promise<ConflictSubscription>{
  if(!canResolveConflict(me,c))throw denied();
  if(!nonempty(c.subscription_id))throw invalid();
  const v=await api<unknown>('GET','/subscriptions/'+encodeURIComponent(c.subscription_id),undefined,signal);
  if(!record(v)||!record(v.subscription))throw malformed();
  const s=v.subscription;
  if(s.id!==c.subscription_id||s.family_id!==c.family_id||!nonempty(s.teacher_id)||!oneOf(s.status,SUBSCRIPTION_STATUS_KEYS))throw malformed();
  // Only the identity and current default teacher are needed; do not retain the full subscription.
  return {id:c.subscription_id,family_id:c.family_id,teacher_id:s.teacher_id,status:s.status};
}
export async function conflictTeachers(me:Me,c:LessonConflict,signal:AbortSignal):Promise<Teacher[]>{
  if(!canLoadConflictTeachers(me,c))throw denied();
  return (await listTeachers(me,'true',signal)).filter(validBookingTeacher);
}
async function verifiedConflictLesson(me:Me,c:LessonConflict,intent:ConflictIntent,signal:AbortSignal):Promise<Lesson|null>{
  if(intent.action==='dismiss')return null;
  const from=localDate(new Date(intent.starts_at),CAIRO_TZ);
  const result=await listLessons(me,{subscription_id:c.subscription_id,teacher_id:'',status:'',from,to:addDays(from,1),limit:LIST_LIMIT_MAX},null,signal);
  if(result.limitReached)throw malformed();
  const lesson=result.rows.find(l=>l.id===c.resolved_lesson_id);
  if(!lesson)throw malformed();
  assertConflictLesson(c,lesson,intent);return lesson;
}
export async function writeConflict(me:Me,c:LessonConflict,a:ConflictAction,signal:AbortSignal,sub?:ConflictSubscription,teachers:readonly Teacher[]=[],now=new Date()):Promise<ConflictResult>{
  if(!canResolveConflict(me,c)||(a.action==='makeup'&&a.teacher_id!==undefined&&!canLoadConflictTeachers(me,c)))throw denied();
  const request=conflictRequest(c,a,sub,teachers,now);
  if(!request)throw invalid();
  const v=await api<unknown>('POST','/lesson-conflicts/'+encodeURIComponent(c.id)+'/resolve',request.body,signal);
  if(!record(v))throw malformed();
  const conflict=parseConflict(v.conflict);assertConflictAck(c,conflict,request.intent);
  // A secondary GET failure after a successful POST is uncertain, even if that GET returned 4xx.
  try{return {conflict,lesson:await verifiedConflictLesson(me,conflict,request.intent,signal)};}catch{throw malformed();}
}
export async function reviewConflict(me:Me,old:LessonConflict,intent:ConflictIntent,signal:AbortSignal):Promise<{match:ConflictResult|null;unchanged:boolean}>{
  if(!canResolveConflict(me,old))throw denied();
  // The backend has no single-conflict GET; inspect all status-filtered lists for the original subscription.
  const lists=await Promise.all(CONFLICT_STATUSES.map(status=>listConflicts(me,{status,subscription_id:old.subscription_id},signal)));
  if(lists.some(l=>l.limitReached))return {match:null,unchanged:false};
  const matches=lists.flatMap(l=>l.rows).filter(c=>c.id===old.id);
  if(matches.length!==1)return {match:null,unchanged:false};
  const current=matches[0]!;
  if(!sameConflict(old,current))return {match:null,unchanged:false};
  if(current.status==='open'&&current.updated_at===old.updated_at&&current.resolution_key===old.resolution_key&&current.resolved_lesson_id===old.resolved_lesson_id&&current.resolved_at===old.resolved_at)return {match:null,unchanged:true};
  try{assertConflictAck(old,current,intent);return {match:{conflict:current,lesson:await verifiedConflictLesson(me,current,intent,signal)},unchanged:false};}catch{return {match:null,unchanged:false};}
}
