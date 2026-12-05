import type { Currency } from '../../../contracts/types';
import type { ChangedByParty, ConflictReason, LessonStatus, StopReason, SubscriptionStatus } from '../keys';
import type { Label } from '../../../web/labels';
export interface LocalSide { tz:string; date:string; weekday:number; start:string; end:string; end_date:string }
export interface PackageRef { id:string; key:string; lesson_minutes:number; lessons_per_week:number }
export interface Price { id:string; currency:Currency; amount:number; effective_from:string }
export interface Package extends PackageRef { active:boolean; prices?:Price[] }
export interface Schedule { id:string; weekday:number; start_local:string; tz:string; next:{starts_at:string;local:LocalSide;cairo:LocalSide} }
export interface Subscription {
  id:string; child_id:string; family_id:string; teacher_id:string; package:PackageRef|null; source:'manual'|'import'; status:SubscriptionStatus;
  start_date:string; end_date:string|null; paused_at:string|null; pause_return_date:string|null; pause_reservation_state:'held'|'released'|null;
  pause_hold_until:string|null; pause_warning_on:string|null; pause_released_on:string|null; stop_reason_key:StopReason|null;
  replaces_subscription_id:string|null; schedule_tz:string; lessons_generated_until:string|null; schedules:Schedule[]; created_at:string; updated_at:string;
  agreed_amount?:number; currency?:Currency; price_list_id?:string|null; stop_note?:string|null; pause_note?:string|null;
}
export interface Lesson { id:string; subscription_id:string; family_id:string; teacher_id:string; schedule_id:string|null; local_date:string|null; starts_at:string; ends_at:string; duration_min:number; cairo:LocalSide; client:LocalSide|null; status:LessonStatus; changed_by_party:ChangedByParty|null; rescheduled_to_id:string|null; makeup_of_id:string|null; updated_at:string; /** 0091 — موجود بس للأدوار اللي ليها subscriptions.attendance. */ join_url?:string|null; /** 0092 — مصدر الرابط: الحصة نفسها ولا افتراضي المدرس. */ join_url_source?:'lesson'|'teacher'|null; /** اسم الطفل بس، من الحصة نفسها (المدرس مالوش families.read). */ child_name?:string|null }
export interface SubscriptionQuery { status:string; teacher_id:string; child_id:string; family_id:string; pause_reservation_state:string; limit:number }
export interface LessonQuery { status:string; teacher_id:string; subscription_id:string; from:string; to:string; limit:number }
export interface Limited<T> { rows:T[]; limitReached:boolean; next?:{starts_at:string;id:string}; /** إجمالي المطابق للفلتر على السيرفر (بند 4 Dec 2026) */ total?:number }
export interface FamilyNames { id:string; assignee_id:string; parent_name:string|null; children:{id:string;name:string}[] }
export type SubscriptionLabels=Record<'packages'|'subscription_statuses'|'stop_reasons',Label[]>;
export type LessonLabels=Record<'lesson_statuses'|'changed_by_parties',Label[]>;

export type AttendanceStatus='held'|'student_absent'|'teacher_absent';
export type LessonAction =
  | {kind:'attendance';status:AttendanceStatus;note:string}
  | {kind:'substitute';teacher_id:string}
  | {kind:'cancel';changed_by_party:ChangedByParty;note:string}
  | {kind:'reschedule';changed_by_party:ChangedByParty;starts_at:string;teacher_id?:string;note:string};
export type LessonIntent =
  | {kind:'attendance';status:AttendanceStatus}
  | {kind:'substitute';teacher_id:string}
  | {kind:'cancel';changed_by_party:ChangedByParty}
  | {kind:'reschedule';changed_by_party:ChangedByParty;starts_at:string;teacher_id?:string};
export interface LessonWriteResult { lesson:Lesson; replacement?:Lesson }

export interface BookingFamily extends FamilyNames { timezone:string|null; stage_key:string; deleted_at:string|null; merged_into_id:string|null; anonymized_at:string|null }
export interface BookingFamilyChoice {id:string;parent_name:string|null}
export interface BookingSlot {weekday:number;start_local:string}
export interface BookingDraft {family_id:string;child_id:string;teacher_id:string;package_id:string;currency:string;start_date:string;tz:string;schedules:BookingSlot[];override_reason:string}
export interface BookingCapacity {used_minutes:number;max_minutes:number;percent:number;warn_percent:number;near_limit:boolean;at_limit:boolean}
export interface BookingPlan {family_id:string;child_id:string;teacher_id:string;package:PackageRef;start_date:string;tz:string;schedules:BookingSlot[];currency?:Currency;replaces_subscription_id:string|null;expected_updated_at?:string;override_reason?:string;keptMoney?:Pick<Subscription,'agreed_amount'|'price_list_id'>}
export interface BookingResult {subscription:Subscription;capacity:BookingCapacity}

export type LifecycleKind='pause'|'resume'|'rereserve'|'stop';
export type LifecycleAction={kind:'pause';return_date:string;note:string;hold_until?:string}|{kind:'stop';stop_reason_key:string;note:string}|{kind:'resume'}|{kind:'rereserve';teacher_id:string;tz:string;schedules:BookingSlot[];override_reason:string};
export type LifecycleIntent={kind:'pause';return_date:string}|{kind:'stop';stop_reason_key:StopReason;end_date:string}|{kind:'resume'}|{kind:'rereserve';plan:BookingPlan};
export interface LifecycleResult {subscription:Subscription;capacity?:BookingCapacity;resumeSummary?:{conflicts:number;regenerated:number;teacher_unavailable:boolean}}

export type ConflictStatus='open'|'resolved'|'cancelled';
export type ConflictResolution='makeup'|'regenerated'|'dismissed'|'subscription_closed'|'family_anonymized';
export interface LessonConflict {id:string;subscription_id:string;family_id:string;schedule_id:string;local_date:string;teacher_id:string;starts_at:string;duration_min:number;reason_key:ConflictReason;status:ConflictStatus;opened_at:string;resolution_key:ConflictResolution|null;resolved_lesson_id:string|null;resolved_at:string|null;updated_at:string;cairo:LocalSide}
export interface ConflictQuery {status:ConflictStatus;subscription_id:string}
export type ConflictAction={action:'makeup';starts_at:string;teacher_id?:string}|{action:'regenerate'}|{action:'dismiss';note:string};
export interface ConflictSubscription {id:string;family_id:string;teacher_id:string;status:SubscriptionStatus}
export type ConflictIntent={action:'dismiss'}|{action:'makeup'|'regenerate';starts_at:string;teacher_id:string};
export interface ConflictResult {conflict:LessonConflict;lesson:Lesson|null}
