// Shared subscription booking operations — extracted from service.ts without behavior changes.
import { ApiError, type ApiErrorReason, type Authorization } from '../../contracts/api';
import type { Tx } from '../../contracts/module';
import { ulid } from '../../shared/ulid';
import { addDays, isLocalTime, localDate, zonedToUtc } from '../../shared/time';
import { exactConflicts, fromRange, occurrencesIn, offsetRegimes, outsideAvailability, recurringConflicts, selfConflicts, transitionWindows, type DatedRecurring } from '../../shared/recurring';
import { settingNumber } from '../core/queries';
import { CANONICAL_FAMILY_SQL, CHILD_IN_FAMILY_SQL, getFamily } from '../families/queries';
import { computeStage, NOT_DISQUALIFIED_SQL } from '../pipeline/queries';
import { AVAILABILITY_SNAPSHOT_SQL, availabilityOf, availabilitySnapshot, BOOKABLE_TEACHER_SQL, expandAvailability, getTeacher, TEACHER_MAX_UNCHANGED_SQL } from '../teachers/queries';
import { bookedSnapshot, CHILD_UPCOMING_SNAPSHOT_SQL, upcomingBookedTrials, upcomingChildTrials, UPCOMING_BOOKED_SNAPSHOT_SQL } from '../trials/queries';
import { CAPACITY_OVERRIDE_KEYS, CAPACITY_WARN_PERCENT_DEFAULT, CAPACITY_WARN_PERCENT_SETTING } from './keys';
import { CHILD_RESERVING_SNAPSHOT_SQL, CHILD_UPCOMING_LESSONS_SNAPSHOT_SQL, lessonsSnapshot, reservingRecurring, TEACHER_RESERVING_SNAPSHOT_SQL, upcomingChildLessons, upcomingLessons, UPCOMING_LESSONS_SNAPSHOT_SQL, usedWeeklyMinutes, USED_WEEKLY_MINUTES_UNCHANGED_SQL, type PackageRow, type ScheduleRow, type SubscriptionRow } from './queries';

// Stable domain reason independent of the public API message. ApiError status/message stay unchanged.
export type BookingReason = 'teacher_at_capacity' | 'teacher_unavailable' | 'schedule_conflict' | 'teacher_not_bookable' | 'family_or_child_invalid';
export class BookingError extends ApiError {
  /** `reason` = سبب الحجز اللي مسارات الاستيراد بتقراه ويترجم لمفتاح رفض الصف. `publicReason` = كود السبب اللي بيوصل
   *  للواجهة في جسم الخطأ (E-1) — لما يفضل فاضي، الجسم بيرجع الرسالة الإنجليزية زي الأول. */
  constructor(code: ApiError['code'], message: string, readonly reason: BookingReason, publicReason?: ApiErrorReason) { super(code,message,publicReason); }
}
export type Input = Record<string, unknown>;
export interface Ctx {
  db: D1Database;
  tx: Tx;
  auth: Authorization;
  now: Date;
}

export const fail = (m: string): never => {
  throw new ApiError('validation', m);
};
const isAdmin = (auth: Authorization) => auth.principal.kind === 'user' && (auth.principal.role === 'owner' || auth.principal.role === 'admin');

export function oneOf<T extends string>(v: unknown, keys: readonly T[], field: string): T {
  if (!(keys as readonly unknown[]).includes(v)) fail(`${field}: one of ${keys.join(', ')}`);
  return v as T;
}
export async function warnPercent(db: D1Database) {
  return Math.min(100, await settingNumber(db, CAPACITY_WARN_PERCENT_SETTING, CAPACITY_WARN_PERCENT_DEFAULT));
}
export function capacityView(used: number, max: number, warn: number) {
  return { used_minutes: used, max_minutes: max, percent: Math.round((used * 1000) / max) / 10, warn_percent: warn, near_limit: used * 100 >= warn * max, at_limit: used >= max };
}

/**
 * تنبيه/منع حد الساعات (CLAUDE.md §٦ teachers + TASKS معيار ٧):
 * - الحدث teacher.nearCapacity بيطلع بس وقت **العبور** (قبل الكتابة تحت نسبة التحذير وبعدها فوقها — M-05/(٦)): التحذير
 *   مبيتكررش غير لما الاستهلاك ينزل تحت النسبة ويرجع يعدّيها. القبل والبعد بيتأكد منهم جوه نفس الـ batch.
 * - عدّى الحد ← ممنوع إلا للإدارة/المالك بمفتاح سبب ثابت (L-02 — مفيش نص حر في audit).
 * `replacing`: الاشتراك اللي بيتقفل في نفس الـ batch (التغيير) — بيتشال من «بعد» بس لو على نفس المدرس.
 */
export async function checkCapacity(ctx: Ctx, teacherId: string, addMinutes: number, replacing: string, input: Input) {
  const t = (await getTeacher(ctx.db, teacherId))!;
  const [before, used] = await Promise.all([usedWeeklyMinutes(ctx.db, teacherId, ''), usedWeeklyMinutes(ctx.db, teacherId, replacing)]);
  const total = used + addMinutes;
  const warn = await warnPercent(ctx.db);
  ctx.tx.assert(USED_WEEKLY_MINUTES_UNCHANGED_SQL, [teacherId, '', before]);
  ctx.tx.assert(USED_WEEKLY_MINUTES_UNCHANGED_SQL, [teacherId, replacing, used]);
  ctx.tx.assert(TEACHER_MAX_UNCHANGED_SQL, [teacherId, t.max_weekly_minutes]);
  let override: string | null = null;
  if (total > t.max_weekly_minutes && total > before) {
    if (!isAdmin(ctx.auth) || input.capacity_override_reason_key === undefined) {
      throw new BookingError('conflict', `teacher_at_capacity: ${total}/${t.max_weekly_minutes} weekly minutes; only admin can override with capacity_override_reason_key`, 'teacher_at_capacity');
    }
    override = oneOf(input.capacity_override_reason_key, CAPACITY_OVERRIDE_KEYS, 'capacity_override_reason_key');
  }
  const crossed = before * 100 < warn * t.max_weekly_minutes && total * 100 >= warn * t.max_weekly_minutes;
  return { view: capacityView(total, t.max_weekly_minutes, warn), override, crossed, max: t.max_weekly_minutes, total };
}

// ---------- الجدول: التحقق والتضارب ----------

interface SchedIn {
  weekday: number;
  start_local: string;
}
export function schedulesInput(v: unknown, perWeek: number): SchedIn[] {
  if (!Array.isArray(v)) fail('schedules must be a list of { weekday, start_local }');
  const list = v as unknown[];
  if (list.length !== perWeek) fail(`schedules must have exactly ${perWeek} entries (lessons_per_week of the package)`);
  return list.map((x, i) => {
    const o = (x ?? {}) as Input;
    if (!Number.isInteger(o.weekday) || (o.weekday as number) < 0 || (o.weekday as number) > 6) fail(`schedules[${i}].weekday must be 0..6 (0 = Sunday)`);
    if (!isLocalTime(o.start_local)) fail(`schedules[${i}].start_local must be HH:MM`);
    return { weekday: o.weekday as number, start_local: o.start_local as string };
  });
}

export interface Plan {
  childId: string;
  familyId: string;
  teacherId: string;
  pkg: PackageRow;
  tz: string;
  startDate: string;
  schedules: SchedIn[];
  /** تغيير: الاشتراك القديم (مواعيده بتتشال من الفحص — بيتقفل في نفس الـ batch). */
  replaces?: SubscriptionRow;
}

/**
 * كل الشروط على جدول جديد — قبل الكتابة (409 واضح) وتاني جوه نفس الـ batch (tx.assert):
 * الكارت نهائي ومش disqualified والطفل تابع له · المدرس نشط ومربوط · الجدول جوه إتاحة المدرس في كل فترات التوقيت ·
 * مفيش تضارب مع جداول المدرس ولا جداول الطفل (أي مدرس) في أي فترة · مفيش تضارب مع تجارب أو حصص متأجلة جاية (لكل تاريخ).
 */
export async function checkPlan(ctx: Ctx, p: Plan) {
  const { db, tx, now } = ctx;
  const family = await getFamily(db, p.familyId);
  if (!family || family.merged_into_id) throw new BookingError('conflict', 'family was merged; reload', 'family_or_child_invalid');
  if (family.anonymized_at) throw new BookingError('conflict', 'family was anonymized', 'family_or_child_invalid');
  if ((await computeStage(db, p.familyId)).stage_key === 'disqualified') throw new BookingError('conflict', 'family is disqualified', 'family_or_child_invalid', 'family_disqualified');
  tx.assert(CANONICAL_FAMILY_SQL, [p.familyId]);
  tx.assert(CHILD_IN_FAMILY_SQL, [p.childId, p.familyId]);
  tx.assert(NOT_DISQUALIFIED_SQL, [p.familyId]);

  const t = await getTeacher(db, p.teacherId);
  if (!t) throw new BookingError('not_found', 'teacher not found', 'teacher_not_bookable', 'teacher_unavailable');
  if (!(await db.prepare(BOOKABLE_TEACHER_SQL).bind(t.id).first())) throw new BookingError('conflict', 'teacher is inactive or has no linked active teacher account', 'teacher_not_bookable', 'teacher_unavailable');
  tx.assert(BOOKABLE_TEACHER_SQL, [t.id]);

  const items: DatedRecurring[] = p.schedules.map((s, i) => ({
    ref: `new:${i}`, weekday: s.weekday, start: s.start_local, minutes: p.pkg.lesson_minutes, tz: p.tz, reserved: (d: string) => d >= p.startDate,
  }));
  const slotRows = await availabilityOf(db, t.id);
  const slots = slotRows.map((s) => fromRange(s.id, s.weekday, s.start_local, s.end_local, s.tz));
  const excl = p.replaces?.id;
  // H-01: اللقطة من نفس الصفوف اللي اتفحصت (مش query تاني).
  const [teacherRec, childRec] = await Promise.all([reservingRecurring(db, { teacherId: t.id }, excl), reservingRecurring(db, { childId: p.childId }, excl)]);
  tx.assert(AVAILABILITY_SNAPSHOT_SQL, [t.id, availabilitySnapshot(slotRows)]);
  tx.assert(TEACHER_RESERVING_SNAPSHOT_SQL, [t.id, teacherRec.snapshot]);
  tx.assert(CHILD_RESERVING_SNAPSHOT_SQL, [p.childId, childRec.snapshot]);
  const zones = [p.tz, ...slots.map((s) => s.tz), ...teacherRec.items.map((r) => r.tz), ...childRec.items.map((r) => r.tz)];
  const fromDate = new Date(Math.max(now.getTime(), zonedToUtc(p.startDate, '00:00', p.tz).getTime()));
  const regimes = offsetRegimes(zones, fromDate);
  // H-02: حوالين كل تغيير توقيت في السنة (±٨ أيام) — كل تاريخ بالتحويل الفعلي (الساعة اللي مش موجودة بتتأخر لقدام، زي التوليد).
  const windows = transitionWindows(zones, fromDate);
  const dstNote = ' (in at least one DST period of the year)';

  if (selfConflicts(items, regimes).length || items.some((it, i) => exactConflicts([it], items.slice(i + 1), windows).length)) {
    throw new BookingError('validation', 'schedule entries overlap each other', 'schedule_conflict');
  }
  if (outsideAvailability(items, slots, regimes).length || exactAvailabilityMisses(items, slotRows, windows).length) {
    throw new BookingError('conflict', `schedule is outside the teacher's availability${dstNote}`, 'teacher_unavailable', 'teacher_unavailable');
  }
  if (recurringConflicts(items, teacherRec.items, regimes).length || exactConflicts(items, teacherRec.items, windows).length) {
    throw new BookingError('conflict', `schedule overlaps another subscription of this teacher${dstNote}`, 'schedule_conflict');
  }
  if (recurringConflicts(items, childRec.items, regimes).length || exactConflicts(items, childRec.items, windows).length) {
    throw new BookingError('conflict', 'schedule overlaps another subscription of this child', 'schedule_conflict', 'child_booking_conflict');
  }

  // مواعيد محددة جاية لكل تاريخ لوحده: التجارب + الحصص المتأجلة/التعويض + (M-01) الحصص المتولدة اللي بيدّيها المدرس ده كبديل
  // (الجدول بتاعها عند مدرس تاني، فمش في teacherRec). المتولدة اللي مدرسها هو مدرس اشتراكها اتفحصت فوق مع الجداول.
  const nowIso = now.toISOString();
  const [tTrials, tLessons, cTrials, cLessons] = await Promise.all([
    upcomingBookedTrials(db, t.id, nowIso), upcomingLessons(db, t.id, nowIso), upcomingChildTrials(db, p.childId, nowIso), upcomingChildLessons(db, p.childId, nowIso),
  ]);
  tx.assert(UPCOMING_BOOKED_SNAPSHOT_SQL, [t.id, nowIso, bookedSnapshot(tTrials)]);
  tx.assert(UPCOMING_LESSONS_SNAPSHOT_SQL, [t.id, nowIso, lessonsSnapshot(tLessons)]);
  tx.assert(CHILD_UPCOMING_SNAPSHOT_SQL, [p.childId, nowIso, bookedSnapshot(cTrials)]);
  tx.assert(CHILD_UPCOMING_LESSONS_SNAPSHOT_SQL, [p.childId, nowIso, lessonsSnapshot(cLessons)]);
  const oneOffs = [
    ...tTrials, ...cTrials,
    // M-09: من الاشتراك القديم (التغيير) بيتشال المتولد بس — المتأجلة والتعويض (من غير schedule_id) بتفضل، فبتتفحص.
    ...tLessons.filter((l) => !l.schedule_id || (l.subscription_id !== excl && l.teacher_id !== l.sub_teacher_id)),
    ...cLessons.filter((l) => !l.schedule_id),
  ];
  for (const o of oneOffs) {
    const os = Date.parse(o.starts_at);
    const oe = os + o.duration_min * 60_000;
    for (const it of items) {
      if (occurrencesIn(it, os - 26 * 3_600_000, oe).some((x) => x.start < oe && os < x.end)) throw new BookingError('conflict', 'schedule overlaps an upcoming trial or lesson', 'schedule_conflict');
    }
  }
}

/** الفحص الفعلي للإتاحة جوه شبابيك تغيير التوقيت: كل ميعاد لازم يبقى جوه موعد إتاحة (متجمع) في نفس التاريخ. */
function exactAvailabilityMisses(items: readonly DatedRecurring[], slotRows: Parameters<typeof expandAvailability>[0], windows: readonly [number, number][]) {
  const misses: string[] = [];
  if (!slotRows.length) return items.map((i) => i.ref);
  const tz = slotRows[0]!.tz;
  for (const [a, b] of windows) {
    const from = addDays(localDate(new Date(a), tz), -1);
    const days = Math.ceil((b - a) / 86_400_000) + 3;
    const occ = expandAvailability(slotRows, from, days, null).map((o) => [Date.parse(o.starts_at), Date.parse(o.ends_at)] as const);
    for (const it of items) {
      for (const x of occurrencesIn(it, a, b)) if (!occ.some(([s, e]) => s <= x.start && x.end <= e)) misses.push(`${it.ref}@${x.date}`);
    }
  }
  return misses;
}
export { exactAvailabilityMisses };

export function insertSchedules(tx: Tx, subId: string, p: Plan, at: string): ScheduleRow[] {
  return p.schedules.map((s) => {
    const sid = ulid();
    tx.run(
      `INSERT INTO schedules (id, subscription_id, weekday, start_local, tz, created_at, created_by, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?6)`,
      [sid, subId, s.weekday, s.start_local, p.tz, at, tx.actor],
      { entity: 'schedules', entityId: sid, action: 'create', after: { subscription_id: subId, weekday: s.weekday, start_local: s.start_local, tz: p.tz } },
    );
    return { id: sid, subscription_id: subId, weekday: s.weekday, start_local: s.start_local, tz: p.tz };
  });
}

