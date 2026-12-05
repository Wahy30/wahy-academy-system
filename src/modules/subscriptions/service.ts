// منطق وحدة subscriptions — الكاتب الوحيد لـ packages و subscriptions و schedules و lessons.
// - الاشتراك على مستوى الطفل، بسعر **متنسخ** من price_list وقت الاشتراك (agreed_amount) — تغيير القائمة بعد كده مبيغيرهوش.
// - الجدول متكرر (وقت محلي + IANA): التضارب والاحتواء في الإتاحة بيتفحصوا على كل فترات التوقيت الصيفي في السنة
//   (src/shared/recurring.ts)، والمواعيد المحددة (تجارب، حصص متأجلة) لكل تاريخ لوحده.
// - الحصص بتتولد لأسبوعين قدام (وقت الاشتراك + job يومي) — idempotent: UNIQUE(schedule_id, local_date).
// - «المدرس/الطفل مشغول» من الواجهة المشتركة src/worker/teacher-busy.ts (قبل الكتابة + tx.assert جوه نفس الـ batch).
// - قاعدة الـ race: أي UPDATE بيعتمد على قيمة اتقرت ← tx.expect + `WHERE updated_at = ?`.
// - مفيش مهام هنا (tasks بتعملها من الأحداث). مفيش log لأي بيانات شخصية.
import { REASON_TEXT } from '../../shared/reason-text';
import { normalizedText } from '../../shared/text';
import { ApiError, type Authorization } from '../../contracts/api';
import type { Tx } from '../../contracts/module';
import { CURRENCIES } from '../../contracts/types';
import { ulid } from '../../shared/ulid';
import { parseLimit } from '../../shared/limit';
import { addDays, CAIRO_TZ, cairoToday, canonicalZone, isIanaZone, isIsoDate, localDate, utcToZoned, weekdayOf, zonedToUtc } from '../../shared/time';
import { assertChildFree, assertTeacherFree } from '../../worker/teacher-busy';
import { scopeFor } from '../../contracts/permissions';
import { canonicalFamilyId, CANONICAL_FAMILY_SQL, familyTimezones, getChildRef, getFamily, nonAnonymizedFamilyIds } from '../families/queries';
import { availabilityOf, BOOKABLE_TEACHER_SQL, expandAvailability, getTeacher, OWN_ACTIVE_TEACHER_SQL, SLOT_UNCHANGED_SQL, teacherDefaultJoinUrls, teacherIdByUser } from '../teachers/queries';
import { CHANGED_BY_PARTY_KEYS, CONFLICT_RESOLVE_ACTIONS, LESSON_STATUS_KEYS, LIST_LIMIT_MAX, NOTE_MAX, hasPhoneLike, validJoinUrl, STOP_REASON_KEYS, SYSTEM_STOP_REASON, SYSTEM_STOP_REASONS, type ChangedByParty } from './keys';
import { currentPrice, currentPrices, getConflict, getPackage, hoursReport, lessonScopeWhere, LESSON_UNCHANGED_SQL, listPackages, PRICE_CURRENT_SQL, schedulesOf, subscriptionScopeWhere, type ConflictRow, SUBSCRIPTION_UNCHANGED_SQL, usedWeeklyMinutes, type LessonRow, type PackageRow, type ScheduleRow, type SubscriptionRow } from './queries';
import { agreedPauseDates, assertPauseSnapshot, endPauseHold, pauseDates, pausePolicy } from './pause-policy';
import { readConfig } from '../../config/read';
import { cancelConflicts, dropFutureLessons } from './lesson-ops';
import { capacityView, checkPlan, fail, oneOf, schedulesInput, warnPercent, type Ctx, type Input, type Plan } from './booking';
import { generate, horizonDays } from './lesson-generation';
import { insertSubscription } from './create-ops';
export { exactAvailabilityMisses } from './booking';
export type { Ctx } from './booking';
export { horizonDays, generateBatch } from './lesson-generation';
export type { BatchSeen } from './lesson-generation';

// ---------- تحقق المدخلات ----------

const has = (o: Input, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const me = (auth: Authorization): string | null => (auth.principal.kind === 'user' ? auth.principal.userId : null);
const isTeacherOwn = (auth: Authorization) => auth.scope === 'own' && auth.principal.kind === 'user' && auth.principal.role === 'teacher';
function id(v: unknown, field: string): string {
  if (typeof v !== 'string' || !v) fail(`${field} required`);
  return v as string;
}
function expected(v: unknown): string {
  if (typeof v !== 'string' || !v) fail('expected_updated_at required (reload)');
  return v as string;
}
function utcInstant(v: unknown, field: string): Date {
  if (typeof v !== 'string') fail(`${field} must be an ISO UTC time (e.g. 2026-12-01T18:00:00.000Z)`);
  const d = new Date(v as string);
  if (Number.isNaN(d.getTime()) || d.toISOString() !== v) fail(`${field} must be an ISO UTC time (e.g. 2026-12-01T18:00:00.000Z)`);
  if (d.getUTCSeconds() || d.getUTCMilliseconds()) fail(`${field} must be on a whole minute`);
  return d;
}
function note(v: unknown): string | null {
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  const text = normalizedText(v,'note',NOTE_MAX,false,false);
  if (text && hasPhoneLike(text)) throw new ApiError('validation', 'phone number in note', 'phone_in_note', 'note');
  return text;
}
const party = (v: unknown): ChangedByParty => oneOf(v, CHANGED_BY_PARTY_KEYS, 'changed_by_party');

async function commit(tx: Tx): Promise<void> {
  try {
    await tx.commit();
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    if (/family_closed|family_anonymized/.test(msg)) throw new ApiError('conflict', 'family was merged or anonymized; reload');
    if (/UNIQUE constraint failed: subscriptions\.replaces_subscription_id/i.test(msg)) throw new ApiError('conflict', 'this subscription was already changed');
    if (/UNIQUE constraint failed: lessons\./i.test(msg)) throw new ApiError('conflict', 'lessons changed at the same time; retry');
    if (/UNIQUE constraint failed: lesson_conflicts\./i.test(msg)) throw new ApiError('conflict', 'conflicts changed at the same time; retry');
    throw e;
  }
}

// ---------- العرض ----------

/** الحقول المالية بتتشال من الرد لو الدور مش مسموحله (CLAUDE.md §١١) — agreed_amount للي معاه billing.read بس. */
const canSeeMoney = (auth: Authorization) =>
  auth.principal.kind === 'user' ? scopeFor(auth.principal.role, 'billing.read') !== null : auth.principal.scopes.includes('billing.read');

function localSide(startIso: string, endIso: string, tz: string) {
  const s = utcToZoned(new Date(startIso), tz);
  const e = utcToZoned(new Date(endIso), tz);
  return { tz, date: s.date, weekday: s.weekday, start: s.time, end: e.time, end_date: e.date };
}

/** L-05: ملاحظات الإيقاف (نص حر شخصي) للإدارة والتنسيق بس (subscriptions.write على الكل) — المدرس والمبيعات والتسويق لأ. */
const canSeeNotes = (auth: Authorization) =>
  auth.principal.kind === 'user' ? scopeFor(auth.principal.role, 'subscriptions.write') === 'all' : auth.principal.scopes.includes('subscriptions.write');

/** L-03: الباقات والجداول لكل القائمة بقراية واحدة (batch) بدل اتنين لكل اشتراك. */
async function subscriptionViews(db: D1Database, auth: Authorization, rows: readonly SubscriptionRow[], now: Date) {
  if (!rows.length) return [];
  const [[pk, sc], visible] = await Promise.all([db.batch([
    db.prepare('SELECT id, key, lesson_minutes, lessons_per_week, active FROM packages WHERE id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify([...new Set(rows.map((r) => r.package_id))])),
    db.prepare(`SELECT id, subscription_id, weekday, start_local, tz FROM schedules WHERE subscription_id IN (SELECT value FROM json_each(?1)) AND deleted_at IS NULL
      ORDER BY weekday, start_local, id`).bind(JSON.stringify(rows.map((r) => r.id))),
  ]), nonAnonymizedFamilyIds(db, canSeeNotes(auth) ? rows.map(r => r.family_id) : [])]);
  const pkgs = new Map((pk!.results as PackageRow[]).map((p) => [p.id, p]));
  const scheds = new Map<string, ScheduleRow[]>();
  for (const r of sc!.results as ScheduleRow[]) scheds.set(r.subscription_id, [...(scheds.get(r.subscription_id) ?? []), r]);
  return rows.map((r) => subscriptionView(auth, r, pkgs.get(r.package_id) ?? null, scheds.get(r.id) ?? [], now, visible.has(r.family_id)));
}

function subscriptionView(auth: Authorization, s: SubscriptionRow, pkg: PackageRow | null, schedules: readonly ScheduleRow[], now: Date, showNotes: boolean) {
  const today = localDate(now, s.schedule_tz);
  return {
    id: s.id,
    child_id: s.child_id,
    family_id: s.family_id,
    teacher_id: s.teacher_id,
    package: pkg ? { id: pkg.id, key: pkg.key, lesson_minutes: pkg.lesson_minutes, lessons_per_week: pkg.lessons_per_week } : null,
    ...(canSeeMoney(auth) ? { price_list_id: s.price_list_id, agreed_amount: s.agreed_amount, currency: s.currency } : {}),
    source: s.source,
    status: s.status,
    start_date: s.start_date,
    end_date: s.end_date,
    paused_at: s.paused_at,
    pause_return_date: s.pause_return_date,
    pause_reservation_state: s.status === 'paused' ? (s.pause_released_on ? 'released' : 'held') : null,
    pause_hold_until: s.pause_hold_until,
    pause_warning_on: s.pause_warning_on,
    pause_released_on: s.pause_released_on,
    stop_reason_key: s.stop_reason_key,
    ...(canSeeNotes(auth) ? { stop_note: showNotes ? s.stop_note : null, pause_note: showNotes ? s.pause_note : null } : {}),
    replaces_subscription_id: s.replaces_subscription_id,
    schedule_tz: s.schedule_tz,
    lessons_generated_until: s.lessons_generated_until,
    // العرض بتوقيت الجدول + مصر جنب بعض (أقرب ميعاد جاي — الفرق بيتغير مع التوقيت الصيفي).
    schedules: schedules.map((sc) => {
      let d = today;
      while (weekdayOf(d) !== sc.weekday) d = addDays(d, 1);
      const st = zonedToUtc(d, sc.start_local, sc.tz).toISOString();
      const en = new Date(Date.parse(st) + (pkg?.lesson_minutes ?? 0) * 60_000).toISOString();
      return { id: sc.id, weekday: sc.weekday, start_local: sc.start_local, tz: sc.tz, next: { starts_at: st, local: localSide(st, en, sc.tz), cairo: localSide(st, en, CAIRO_TZ) } };
    }),
    created_at: s.created_at,
    updated_at: s.updated_at,
  };
}

/** 0091: رابط الحصة لأصحاب subscriptions.attendance بس (المالك، الإدارة، التنسيق، والمدرس لحصصه — الفلترة بالصفوف في lessonScopeWhere).
 * المبيعات والتسويق مبيشوفوهوش. وكارت متخفي ← مفيش رابط. */
const canSeeJoinUrl = (auth: Authorization) =>
  auth.principal.kind === 'user' ? scopeFor(auth.principal.role, 'subscriptions.attendance') !== null : auth.principal.scopes.includes('subscriptions.attendance');

async function lessonViews(db: D1Database, auth: Authorization, rows: LessonRow[]) {
  const showLink = canSeeJoinUrl(auth);
  const ids = rows.map(r => r.family_id);
  // القراءات المستقلة بالتوازي (كل واحدة رحلة لـ D1)؛ اسم الطفل بعد ما نعرف الأسر المسموحة.
  const [tz, visible, defaults] = await Promise.all([familyTimezones(db, ids), nonAnonymizedFamilyIds(db, ids), showLink ? teacherDefaultJoinUrls(db, rows.map(r => r.teacher_id)) : Promise.resolve(new Map<string, string>())]);
  // اسم الطفل بس (مش سجل الأسرة) للحصة المسموح بيها؛ المدرس بيعرف يتعرف على الطالب من غير صلاحية families.read. أسرة مخفية الهوية ← مفيش اسم.
  const childNames = new Map<string, string>();
  const subIds = [...new Set(rows.filter((r) => visible.has(r.family_id)).map((r) => r.subscription_id))];
  for (let i = 0; i < subIds.length; i += 90) {
    const part = subIds.slice(i, i + 90);
    const res = await db.prepare(`SELECT s.id AS id, c.name AS name FROM subscriptions s JOIN children c ON c.id = s.child_id WHERE s.id IN (${part.map((_, k) => '?' + (k + 1)).join(',')})`).bind(...part).all<{ id: string; name: string }>();
    for (const r of res.results) childNames.set(r.id, r.name);
  }
  return rows.map((l) => {
    const link = visible.has(l.family_id) ? (l.join_url ?? defaults.get(l.teacher_id) ?? null) : null;
    const ends = new Date(Date.parse(l.starts_at) + l.duration_min * 60_000).toISOString();
    const clientTz = tz.get(l.family_id) ?? null;
    return {
      id: l.id, subscription_id: l.subscription_id, family_id: l.family_id, teacher_id: l.teacher_id, schedule_id: l.schedule_id, local_date: l.local_date,
      starts_at: l.starts_at, ends_at: ends, duration_min: l.duration_min,
      cairo: localSide(l.starts_at, ends, CAIRO_TZ), client: clientTz ? localSide(l.starts_at, ends, clientTz) : null,
      status: l.status, changed_by_party: l.changed_by_party, rescheduled_to_id: l.rescheduled_to_id, makeup_of_id: l.makeup_of_id, note: visible.has(l.family_id) ? l.note : null,
      ...(showLink ? { join_url: link, join_url_source: link === null ? null : l.join_url ? 'lesson' : 'teacher' } : {}),
      child_name: visible.has(l.family_id) ? (childNames.get(l.subscription_id) ?? null) : null,
      updated_at: l.updated_at,
    };
  });
}

async function getSubscriptionScoped(db: D1Database, auth: Authorization, subId: string): Promise<SubscriptionRow> {
  const s = subscriptionScopeWhere(auth);
  const row = await db.prepare(`SELECT * FROM subscriptions WHERE id = ? AND deleted_at IS NULL AND ${s.sql}`).bind(subId, ...s.params).first<SubscriptionRow>();
  if (!row) throw new ApiError('not_found', 'subscription not found');
  return row;
}
async function getLessonScoped(db: D1Database, auth: Authorization, lessonId: string): Promise<LessonRow> {
  const s = lessonScopeWhere(auth);
  const row = await db.prepare(`SELECT * FROM lessons WHERE id = ? AND deleted_at IS NULL AND ${s.sql}`).bind(lessonId, ...s.params).first<LessonRow>();
  if (!row) throw new ApiError('not_found', 'lesson not found');
  return row;
}

// ---------- القراءة ----------

/** الباقات (المفتاح + المدة)، والأسعار السارية النهارده للي معاه billing.read بس. */
export async function packages(ctx: Ctx) {
  const pk = await listPackages(ctx.db);
  const prices = canSeeMoney(ctx.auth) ? await currentPrices(ctx.db, cairoToday(ctx.now)) : null;
  return {
    packages: pk.map((p) => ({
      id: p.id, key: p.key, lesson_minutes: p.lesson_minutes, lessons_per_week: p.lessons_per_week, active: p.active === 1,
      ...(prices ? { prices: prices.filter((x) => x.package_id === p.id).map((x) => ({ id: x.id, currency: x.currency, amount: x.amount, effective_from: x.effective_from })) } : {}),
    })),
  };
}

export async function getOne(ctx: Ctx, subId: string) {
  const s = await getSubscriptionScoped(ctx.db, ctx.auth, subId);
  return { subscription: (await subscriptionViews(ctx.db, ctx.auth, [s], ctx.now))[0]! };
}

/** القائمة جوه النطاق. فلاتر: child_id، family_id، teacher_id، status. */
export async function list(ctx: Ctx, q: Record<string, string | undefined>) {
  const s = subscriptionScopeWhere(ctx.auth);
  const where = ['deleted_at IS NULL', s.sql];
  const params: unknown[] = [...s.params];
  if (q.child_id) (where.push('child_id = ?'), params.push(q.child_id));
  if (q.family_id) (where.push('family_id = ?'), params.push(await canonicalFamilyId(ctx.db, q.family_id)));
  if (q.teacher_id) (where.push('teacher_id = ?'), params.push(q.teacher_id));
  if (q.status) (where.push('status = ?'), params.push(oneOf(q.status, ['active', 'paused', 'stopped'] as const, 'status')));
  if (q.pause_reservation_state) {
    const state = oneOf(q.pause_reservation_state, ['held', 'released'] as const, 'pause_reservation_state');
    where.push("status = 'paused'", state === 'held' ? 'pause_released_on IS NULL' : 'pause_released_on IS NOT NULL');
  }
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  const limit = parseLimit(q.limit, 100, LIST_LIMIT_MAX);
  const { results } = await ctx.db.prepare(`SELECT * FROM subscriptions WHERE ${where.join(' AND ')} ORDER BY start_date DESC, id LIMIT ?`).bind(...params, limit).all<SubscriptionRow>();
  // بند 4 Dec 2026: الشاشة بتعرف الإجمالي الحقيقي للفلتر الحالي، مش بس عدد المعروض.
  const total = (await ctx.db.prepare(`SELECT COUNT(*) AS n FROM subscriptions WHERE ${where.join(' AND ')}`).bind(...params).first<{ n: number }>())?.n ?? 0;
  return { subscriptions: await subscriptionViews(ctx.db, ctx.auth, results, ctx.now), total };
}

/** الحصص جوه النطاق. فلاتر: subscription_id، teacher_id، status، from/to (تاريخ بتوقيت القاهرة). */
export async function listLessons(ctx: Ctx, q: Record<string, string | undefined>) {
  const s = lessonScopeWhere(ctx.auth);
  const where = ['deleted_at IS NULL', s.sql];
  const params: unknown[] = [...s.params];
  if (q.subscription_id) (where.push('subscription_id = ?'), params.push(q.subscription_id));
  if (q.teacher_id) (where.push('teacher_id = ?'), params.push(q.teacher_id));
  if (q.status) (where.push('status = ?'), params.push(oneOf(q.status, LESSON_STATUS_KEYS, 'status')));
  for (const [k, op] of [['from', '>='], ['to', '<']] as const) {
    const v = q[k];
    if (v === undefined) continue;
    if (!isIsoDate(v)) fail(`${k} must be YYYY-MM-DD (Cairo)`);
    where.push(`starts_at ${op} ?`), params.push(zonedToUtc(v, '00:00', CAIRO_TZ).toISOString());
  }
  // إجمالي المطابق للفلتر (من غير المؤشر) — بيتحسب قبل إضافة شرط after.
  const filterWhere = where.join(' AND '), filterParams = [...params];
  // صفحات بمؤشر (starts_at,id) بنفس ترتيب القايمة: after=<ISO starts_at>|<id>. من غيره السلوك زي ما كان.
  if (q.after !== undefined) {
    const m = /^(\d{4}-\d\d-\d\dT[\d:.]+Z)\|([A-Za-z0-9_-]{1,64})$/.exec(q.after);
    if (!m) fail('after must be <starts_at>|<id>');
    where.push('(starts_at > ? OR (starts_at = ? AND id > ?))'), params.push(m![1], m![1], m![2]);
  }
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  const limit = parseLimit(q.limit, 100, LIST_LIMIT_MAX);
  const { results } = await ctx.db.prepare(`SELECT * FROM lessons WHERE ${where.join(' AND ')} ORDER BY starts_at, id LIMIT ?`).bind(...params, limit).all<LessonRow>();
  const total = (await ctx.db.prepare(`SELECT COUNT(*) AS n FROM lessons WHERE ${filterWhere}`).bind(...filterParams).first<{ n: number }>())?.n ?? 0;
  return { lessons: await lessonViews(ctx.db, ctx.auth, results), total };
}

/** الساعات الشهرية والمضافة والواقفة (subscriptions.aggregate — أرقام مجمعة بس). */
export async function hours(ctx: Ctx, q: Record<string, string | undefined>) {
  if (!q.month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(q.month)) fail('month must be YYYY-MM (Cairo)');
  return hoursReport(ctx.db, q.month!);
}

// ---------- حد ساعات المدرس ----------

/** ضغط المدرس (لشاشة الحجز: التحذير قبل ما الحد يتعدى). المدرس (own) ← نفسه بس. */
export async function capacity(ctx: Ctx, q: Record<string, string | undefined>) {
  const teacherId = id(q.teacher_id, 'teacher_id');
  const t = await getTeacher(ctx.db, teacherId);
  if (!t) throw new ApiError('not_found', 'teacher not found');
  if (isTeacherOwn(ctx.auth) && (await teacherIdByUser(ctx.db, me(ctx.auth)!)) !== teacherId) throw new ApiError('not_found', 'teacher not found');
  return { teacher_id: teacherId, ...capacityView(await usedWeeklyMinutes(ctx.db, teacherId), t.max_weekly_minutes, await warnPercent(ctx.db)) };
}

const DROP_WHERE = `subscription_id = ?1 AND status = 'scheduled' AND deleted_at IS NULL AND schedule_id IS NOT NULL AND starts_at > ?2`;
/** شرط: الحصص المتولدة الجاية للاشتراك ?1 (بعد ?2) هي بالظبط ids ?3 (عددهم ?4). */
const DROP_SET_SQL = `SELECT 1 WHERE (SELECT COUNT(*) FROM lessons WHERE ${DROP_WHERE}) = ?4
  AND (SELECT COUNT(*) FROM lessons WHERE ${DROP_WHERE} AND id IN (SELECT value FROM json_each(?3))) = ?4`;

// ---------- الكتابة: الاشتراك ----------

/**
 * اشتراك جديد لطفل: الباقة + المدرس + الجدول + العملة + تاريخ البداية. السعر بيتنسخ من price_list (الساري يوم البداية)
 * في agreed_amount — تغيير القائمة بعد كده مبيغيرش الاشتراك (Snapshot — CLAUDE.md §٦). مفيش سعر في القائمة ← 409.
 */
export async function create(ctx: Ctx, input: Input) {
  const { db, tx, now } = ctx;
  const child = await getChildRef(db, id(input.child_id, 'child_id'));
  if (!child) throw new ApiError('not_found', 'child not found');
  const familyId = await canonicalFamilyId(db, child.family_id);
  if (familyId !== child.family_id) throw new ApiError('conflict', 'family is being merged; retry');
  const family = await getFamily(db, familyId);
  if (!family) throw new ApiError('not_found', 'family not found');
  const pkg = await getPackage(db, id(input.package_id, 'package_id'));
  if (!pkg || pkg.active !== 1) throw new ApiError('not_found', 'package not found');
  const currency = oneOf(input.currency, CURRENCIES, 'currency');
  const startDate = input.start_date === undefined ? cairoToday(now) : (isIsoDate(input.start_date) ? (input.start_date as string) : fail('start_date must be YYYY-MM-DD'));
  if (startDate < cairoToday(now)) fail('start_date cannot be in the past');
  const tzIn = input.tz === undefined ? family.timezone ?? CAIRO_TZ : input.tz;
  if (!isIanaZone(tzIn)) fail('tz must be an IANA zone');
  const p: Plan = {
    childId: child.id, familyId, teacherId: id(input.teacher_id, 'teacher_id'), pkg, tz: canonicalZone(tzIn as string), startDate,
    schedules: schedulesInput(input.schedules, pkg.lessons_per_week),
  };
  const price = await currentPrice(db, pkg.id, currency, startDate);
  if (!price) throw new ApiError('conflict', REASON_TEXT.price_missing, 'price_missing');
  tx.assert(PRICE_CURRENT_SQL, [price.id, pkg.id, currency, startDate, price.amount]);
  await checkPlan(ctx, p);
  const { subId, capacity: cap } = await insertSubscription(ctx, p, { priceId: price.id, amount: price.amount, currency }, input);
  tx.emit('subscription.created', { subscriptionId: subId, familyId, childId: child.id });
  await commit(tx);
  return { ...(await getOne({ ...ctx, auth: { ...ctx.auth, scope: 'all' } }, subId)), capacity: cap };
}

async function loadSub(ctx: Ctx, subId: string, input: Input, allowed: readonly SubscriptionRow['status'][]) {
  const s = await getSubscriptionScoped(ctx.db, ctx.auth, subId);
  const exp = expected(input.expected_updated_at);
  if (exp !== s.updated_at) throw new ApiError('conflict', 'subscription changed since you loaded it; reload');
  if (!allowed.includes(s.status)) throw new ApiError('conflict', `not allowed on a "${s.status}" subscription`);
  ctx.tx.expect('subscriptions', s.id, exp);
  ctx.tx.assert(SUBSCRIPTION_UNCHANGED_SQL, [s.id, s.status, exp]);
  if (s.status === 'paused') assertPauseSnapshot(ctx.tx, s);
  return { s, exp, at: ctx.now.toISOString() };
}

/**
 * تغيير الباقة أو المدرس أو الجدول = سطر جديد بيقفل القديم (end_date + `changed`) ويشاور عليه (replaces_subscription_id).
 * من النهارده (أو من بداية القديم لو لسه مبدأش). الباقة نفسها ← نفس السعر المتفق عليه (snapshot القديم)؛ باقة تانية ← السعر الساري.
 * حصص القديم المتولدة الجاية بتتشال، والجديد بيتولدله من دلوقتي.
 */
export async function change(ctx: Ctx, subId: string, input: Input, returningReleased = false) {
  const { db, tx, now } = ctx;
  const { s: old, exp, at } = await loadSub(ctx, subId, input, returningReleased ? ['paused'] : ['active']);
  if (returningReleased && !old.pause_released_on) throw new ApiError('conflict', 'pause reservation is not released');
  if (returningReleased && has(input, 'package_id') && input.package_id !== old.package_id) fail('resume preserves the existing package; change it after returning');
  const familyId = await canonicalFamilyId(db, old.family_id);
  if (familyId !== old.family_id) throw new ApiError('conflict', 'family is being merged; retry');
  const pkg = has(input, 'package_id') ? await getPackage(db, id(input.package_id, 'package_id')) : await getPackage(db, old.package_id);
  if (!pkg || (pkg.id !== old.package_id && pkg.active !== 1)) throw new ApiError('not_found', 'package not found');
  const teacherId = has(input, 'teacher_id') ? id(input.teacher_id, 'teacher_id') : old.teacher_id;
  const tzIn = has(input, 'tz') ? input.tz : old.schedule_tz;
  if (!isIanaZone(tzIn)) fail('tz must be an IANA zone');
  const oldScheds = await schedulesOf(db, old.id);
  const schedules = has(input, 'schedules')
    ? schedulesInput(input.schedules, pkg.lessons_per_week)
    : pkg.lessons_per_week === oldScheds.length ? oldScheds.map((x) => ({ weekday: x.weekday, start_local: x.start_local })) : fail(`schedules required (${pkg.lessons_per_week} entries for the new package)`);
  const tz = canonicalZone(tzIn as string);
  const same = pkg.id === old.package_id && teacherId === old.teacher_id && tz === old.schedule_tz
    && JSON.stringify(schedules) === JSON.stringify(oldScheds.map((x) => ({ weekday: x.weekday, start_local: x.start_local })));
  if (same && !returningReleased) fail('nothing to change (package_id, teacher_id, schedules or tz)');
  const today = cairoToday(now);
  const effective = old.start_date > today ? old.start_date : today;
  const p: Plan = { childId: old.child_id, familyId, teacherId, pkg, tz, startDate: effective, schedules, replaces: old };
  let money: { priceId: string | null; amount: number; currency: string };
  if (pkg.id === old.package_id) money = { priceId: old.price_list_id, amount: old.agreed_amount, currency: old.currency };
  else {
    const price = await currentPrice(db, pkg.id, old.currency, effective);
    if (!price) throw new ApiError('conflict', REASON_TEXT.price_missing, 'price_missing');
    tx.assert(PRICE_CURRENT_SQL, [price.id, pkg.id, old.currency, effective, price.amount]);
    money = { priceId: price.id, amount: price.amount, currency: old.currency };
  }
  await checkPlan(ctx, p);
  tx.run(
    `UPDATE subscriptions SET status = 'stopped', stop_reason_key = ?4, end_date = ?5, pause_return_date = NULL, updated_at = ?2 WHERE id = ?1 AND updated_at = ?3`,
    [old.id, at, exp, SYSTEM_STOP_REASON, effective],
    { entity: 'subscriptions', entityId: old.id, action: 'change_close', before: { status: old.status }, after: { status: 'stopped', stop_reason_key: SYSTEM_STOP_REASON, end_date: effective } },
  );
  // (أ-٤) حد التغيير: الحصص `scheduled` المتولدة اللي بتبدأ بعد دلوقتي (= من بداية يوم التغيير بتوقيت الجدول أو بعده) بس.
  // اللي اتعملت/غاب فيها حد/فاتت مبتتلمسش خالص.
  const dropped = (await db
    .prepare(`SELECT id FROM lessons WHERE ${DROP_WHERE}`)
    .bind(old.id, now.toISOString())
    .all<{ id: string }>()).results.map((r) => r.id);
  dropFutureLessons(tx, old.id, now, 'subscription_changed', { generatedOnly: true });
  // H-04: الحصص المستثناة من فحص الجديد = بالظبط اللي الـ UPDATE فوق هيشيلها (لو حصة اتأجلت/اتضافت في النص ← الطلب بيتعاد).
  tx.assert(DROP_SET_SQL, [old.id, now.toISOString(), JSON.stringify(dropped), dropped.length]);
  await cancelConflicts(db, tx, old, now, false);
  const { subId: newId, capacity: cap } = await insertSubscription(ctx, p, money, input, dropped);
  if (returningReleased) tx.emit('subscription.resumed', { subscriptionId: newId, familyId, replacesSubscriptionId: old.id });
  else tx.emit('subscription.changed', { subscriptionId: newId, familyId, replacesSubscriptionId: old.id });
  await commit(tx);
  return { ...(await getOne({ ...ctx, auth: { ...ctx.auth, scope: 'all' } }, newId)), capacity: cap };
}

/**
 * إيقاف مؤقت بتاريخ رجوع (إجباري، بعد النهارده). الحصص المتولدة الجاية + أي حصة قبل الرجوع بتتشال، والمواعيد من تاريخ
 * الرجوع بتفضل محجوزة للمدرس. الرجوع: تلقائي الصبح يوم الرجوع (Cron اليومي) أو يدوي بدري (resume).
 */
export async function pause(ctx: Ctx, subId: string, input: Input) {
  const today = cairoToday(ctx.now);
  const ret = isIsoDate(input.return_date) ? (input.return_date as string) : fail('return_date required (YYYY-MM-DD)');
  if (ret <= today) fail('return_date must be after today');
  if (ret > addDays(today, 366)) fail('return_date must be within a year');
  const n = note(input.note);
  const { s, exp, at } = await loadSub(ctx, subId, input, ['active']);
  const until = addDays(localDate(ctx.now, s.schedule_tz), -1);
  const agreedHold = input.hold_until === undefined || input.hold_until === null ? null
    : isIsoDate(input.hold_until) ? (input.hold_until as string) : fail('hold_until must be YYYY-MM-DD');
  if (agreedHold !== null && agreedHold < addDays(today, 2)) fail('hold_until must be at least two days after today');
  if (agreedHold !== null && agreedHold > addDays(today, 366)) fail('hold_until must be within a year');
  const policy = agreedHold !== null
    ? agreedPauseDates(ctx.now, ret, agreedHold, await readConfig(ctx.db, 'subscription.pause_reminder_days_before'))
    : pauseDates(ctx.now, await pausePolicy(ctx.db));
  const pauseId = ulid();
  ctx.tx.assert(`${CANONICAL_FAMILY_SQL} AND anonymized_at IS NULL`, [s.family_id]);
  ctx.tx.run(
    `UPDATE subscriptions SET status = 'paused', paused_at = ?2, pause_return_date = ?4, lessons_generated_until = ?5, pause_note = ?6,
       pause_id = ?7, pause_hold_until = ?8, pause_warning_on = ?9, pause_warned_at = NULL, pause_released_on = NULL, updated_at = ?2
     WHERE id = ?1 AND updated_at = ?3`,
    [s.id, at, exp, ret, s.lessons_generated_until && s.lessons_generated_until < until ? s.lessons_generated_until : until, n, pauseId, policy.holdUntil, policy.warningOn],
    { entity: 'subscriptions', entityId: s.id, action: 'pause', before: { status: s.status }, after: { status: 'paused', pause_return_date: ret, pause_note: n, pause_id: pauseId, pause_hold_until: policy.holdUntil, pause_warning_on: policy.warningOn } },
  );
  // A return on/after expiry is not an automatic return; no future appointments are retained for it.
  dropFutureLessons(ctx.tx, s.id, ctx.now, 'subscription_paused', ret < policy.holdUntil ? { beforeIso: zonedToUtc(ret, '00:00', s.schedule_tz).toISOString() } : {});
  await cancelConflicts(ctx.db, ctx.tx, s, ctx.now, true);
  ctx.tx.emit('subscription.paused', { subscriptionId: s.id, familyId: s.family_id, returnDate: ret });
  await commit(ctx.tx);
  return getOne(ctx, s.id);
}

/**
 * رجوع بدري (يدوي). M-02: الـ watermark بيرجع لإمبارح **بتوقيت جدول الاشتراك** والتوليد بيبدأ من النهارده — الحصص الموجودة
 * (من تاريخ الرجوع الأصلي) بتفضل (UNIQUE + الموجود بيتخطى)، والفجوة بين النهارده والرجوع بتتملي. اللي وقتها اتحجز في فترة
 * الإيقاف ← تضارب متسجل ومهمة للتنسيق (`conflicts`)، مش بيضيع.
 */
export async function resume(ctx: Ctx, subId: string, input: Input) {
  const { db, tx, now } = ctx;
  const current = await getSubscriptionScoped(db, ctx.auth, subId);
  if (current.status === 'paused' && current.pause_released_on) return change(ctx, subId, input, true);
  const { s, exp, at } = await loadSub(ctx, subId, input, ['paused']);
  if (!s.pause_id || !s.pause_hold_until || s.pause_hold_until <= cairoToday(now)) throw new ApiError('conflict', 'pause hold is awaiting initialization or release; reload after the scheduled check');
  if (has(input, 'teacher_id') || has(input, 'schedules') || has(input, 'tz') || has(input, 'package_id')) fail('schedule changes on resume require a released reservation');
  tx.assert(`${CANONICAL_FAMILY_SQL} AND anonymized_at IS NULL`, [s.family_id]);
  const pkg = (await getPackage(db, s.package_id))!;
  const horizon = await horizonDays(db);
  const yesterday = addDays(localDate(now, s.schedule_tz), -1);
  const g = await generate(db, tx, { ...s, status: 'active', pause_return_date: null, lessons_generated_until: yesterday }, await schedulesOf(db, s.id), pkg.lesson_minutes, now, horizon);
  tx.run(
    `UPDATE subscriptions SET status = 'active', paused_at = NULL, pause_return_date = NULL, pause_id = NULL, pause_hold_until = NULL, pause_warning_on = NULL, pause_warned_at = NULL, pause_released_on = NULL, lessons_generated_until = ?4, updated_at = ?2
     WHERE id = ?1 AND updated_at = ?3`,
    [s.id, at, exp, g.until ?? yesterday],
    { entity: 'subscriptions', entityId: s.id, action: 'resume', before: { status: 'paused', pause_return_date: s.pause_return_date }, after: { status: 'active' } },
  );
  endPauseHold(tx, s);
  tx.emit('subscription.resumed', { subscriptionId: s.id, familyId: s.family_id });
  await commit(tx);
  return { ...(await getOne(ctx, s.id)), conflicts: g.conflicts, regenerated: g.regenerated, teacher_unavailable: g.blocked };
}

/** إيقاف بسبب إجباري (مفتاح من STOP_REASON_KEYS — `changed` للنظام بس). من النهارده، والحصص الجاية بتتشال. */
export async function stop(ctx: Ctx, subId: string, input: Input) {
  const reason = oneOf(input.stop_reason_key, STOP_REASON_KEYS.filter((k) => !SYSTEM_STOP_REASONS.includes(k)), 'stop_reason_key');
  const n = note(input.note);
  const { s, exp, at } = await loadSub(ctx, subId, input, ['active', 'paused']);
  const today = cairoToday(ctx.now);
  const end = s.start_date > today ? s.start_date : today;
  ctx.tx.run(
    `UPDATE subscriptions SET status = 'stopped', stop_reason_key = ?4, end_date = ?5, pause_return_date = NULL, stop_note = ?6, updated_at = ?2 WHERE id = ?1 AND updated_at = ?3`,
    [s.id, at, exp, reason, end, n],
    { entity: 'subscriptions', entityId: s.id, action: 'stop', before: { status: s.status }, after: { status: 'stopped', stop_reason_key: reason, end_date: end, stop_note: n } },
  );
  dropFutureLessons(ctx.tx, s.id, ctx.now, 'subscription_stopped');
  await cancelConflicts(ctx.db, ctx.tx, s, ctx.now, false);
  endPauseHold(ctx.tx, s);
  ctx.tx.emit('subscription.stopped', { subscriptionId: s.id, familyId: s.family_id, stopReasonKey: reason });
  await commit(ctx.tx);
  return getOne(ctx, s.id);
}

// ---------- الكتابة: الحصة ----------

async function loadLesson(ctx: Ctx, lessonId: string, input: Input) {
  const l = await getLessonScoped(ctx.db, ctx.auth, lessonId);
  const exp = expected(input.expected_updated_at);
  if (exp !== l.updated_at) throw new ApiError('conflict', 'lesson changed since you loaded it; reload');
  if (l.status !== 'scheduled') throw new ApiError('conflict', `not allowed on a "${l.status}" lesson`);
  ctx.tx.expect('lessons', l.id, exp);
  ctx.tx.assert(LESSON_UNCHANGED_SQL, [l.id, l.status, exp]);
  return { l, exp, at: ctx.now.toISOString() };
}

/** الحضور على الحصة نفسها (مفيش جدول attendance): اتعملت / الطالب غاب / المدرس غاب — بعد بداية الحصة بس. */
export async function attendance(ctx: Ctx, lessonId: string, input: Input) {
  const status = oneOf(input.status, ['held', 'student_absent', 'teacher_absent'] as const, 'status');
  const n = note(input.note);
  const { l, exp, at } = await loadLesson(ctx, lessonId, input);
  if (Date.parse(l.starts_at) > ctx.now.getTime()) throw new ApiError('conflict', 'lesson has not started yet');
  if (isTeacherOwn(ctx.auth)) {
    // المدرس بيسجل حضور حصصه هو بس، والملف نشط ولسه مربوط بحسابه وقت الـ commit.
    const t = await getTeacher(ctx.db, l.teacher_id);
    if (!t || t.active !== 1) throw new ApiError('forbidden', 'teacher profile is inactive');
    ctx.tx.assert(OWN_ACTIVE_TEACHER_SQL, [l.teacher_id, me(ctx.auth)]);
  }
  ctx.tx.run(`UPDATE lessons SET status = ?4, note = COALESCE(?5, note), updated_at = ?2 WHERE id = ?1 AND updated_at = ?3`, [l.id, at, exp, status, n], {
    entity: 'lessons', entityId: l.id, action: 'attendance', before: { status: l.status }, after: { status, note: n },
  });
  if (status === 'held') ctx.tx.emit('lesson.held', { lessonId: l.id, subscriptionId: l.subscription_id, teacherId: l.teacher_id });
  else ctx.tx.emit('lesson.absent', { lessonId: l.id, subscriptionId: l.subscription_id, party: status === 'student_absent' ? 'student' : 'teacher' });
  await commit(ctx.tx);
  return { lesson: (await lessonViews(ctx.db, ctx.auth, [(await ctx.db.prepare('SELECT * FROM lessons WHERE id = ?1').bind(l.id).first<LessonRow>())!]))[0] };
}

/** الموعد ده جوه إتاحة المدرس (لكل تاريخ لوحده) + الفترات متغيرتش لحد الـ commit. */
async function assertInAvailability(ctx: Ctx, teacherId: string, start: Date, end: Date) {
  const rows = await availabilityOf(ctx.db, teacherId);
  const tz = rows[0]?.tz ?? CAIRO_TZ;
  const occ = expandAvailability(rows, addDays(localDate(start, tz), -1), 3, null);
  const hit = occ.find((o) => Date.parse(o.starts_at) <= start.getTime() && Date.parse(o.ends_at) >= end.getTime());
  if (!hit) throw new ApiError('conflict', "outside the teacher's availability");
  const byId = new Map(rows.map((s) => [s.id, s]));
  for (const sid of hit.slot_ids) ctx.tx.assert(SLOT_UNCHANGED_SQL, [sid, teacherId, byId.get(sid)!.updated_at]);
}

async function assertBookable(ctx: Ctx, teacherId: string) {
  const t = await getTeacher(ctx.db, teacherId);
  if (!t) throw new ApiError('not_found', 'teacher not found');
  if (!(await ctx.db.prepare(BOOKABLE_TEACHER_SQL).bind(teacherId).first())) throw new ApiError('conflict', 'teacher is inactive or has no linked active teacher account');
  ctx.tx.assert(BOOKABLE_TEACHER_SQL, [teacherId]);
}

/** مدرس بديل للحصة دي بس (teacher_id = اللي هيدّيها فعلًا). البديل نشط، الموعد جوه إتاحته، وفاضي. */
export async function substitute(ctx: Ctx, lessonId: string, input: Input) {
  const teacherId = id(input.teacher_id, 'teacher_id');
  const { l, exp, at } = await loadLesson(ctx, lessonId, input);
  if (teacherId === l.teacher_id) fail('teacher_id is already the lesson teacher');
  const start = new Date(l.starts_at);
  if (start.getTime() <= ctx.now.getTime()) throw new ApiError('conflict', 'lesson already started');
  const end = new Date(start.getTime() + l.duration_min * 60_000);
  await assertBookable(ctx, teacherId);
  await assertInAvailability(ctx, teacherId, start, end);
  await assertTeacherFree(ctx.db, ctx.tx, teacherId, start, end, { source: 'lessons', id: l.id });
  ctx.tx.run(`UPDATE lessons SET teacher_id = ?4, updated_at = ?2 WHERE id = ?1 AND updated_at = ?3`, [l.id, at, exp, teacherId], {
    entity: 'lessons', entityId: l.id, action: 'substitute', before: { teacher_id: l.teacher_id }, after: { teacher_id: teacherId },
  });
  await commit(ctx.tx);
  return { lesson: (await lessonViews(ctx.db, ctx.auth, [(await ctx.db.prepare('SELECT * FROM lessons WHERE id = ?1').bind(l.id).first<LessonRow>())!]))[0] };
}

/** رابط الحصة (0091): يتحط أو يتغير أو يتشال (null) على حصة لسه scheduled. للي معاه subscriptions.write بس (الـ route). */
export async function setJoinUrl(ctx: Ctx, lessonId: string, input: Input) {
  const raw = input.join_url;
  const url = raw === null || raw === '' ? null : typeof raw === 'string' ? raw.trim() : undefined;
  if (url === undefined || (url !== null && !validJoinUrl(url))) fail('join_url must be an https:// link (max 500 characters) or null');
  const { l, exp, at } = await loadLesson(ctx, lessonId, input);
  if ((l.join_url ?? null) === url) return { lesson: (await lessonViews(ctx.db, ctx.auth, [l]))[0] };
  ctx.tx.run(`UPDATE lessons SET join_url = ?4, updated_at = ?2 WHERE id = ?1 AND updated_at = ?3`, [l.id, at, exp, url], {
    entity: 'lessons', entityId: l.id, action: 'join_url', before: { join_url: l.join_url ?? null }, after: { join_url: url },
  });
  await commit(ctx.tx);
  return { lesson: (await lessonViews(ctx.db, ctx.auth, [(await ctx.db.prepare('SELECT * FROM lessons WHERE id = ?1').bind(l.id).first<LessonRow>())!]))[0] };
}

/** إلغاء الحصة — `changed_by_party` إجباري (family/teacher/academy): «غيّر مواعيده كتير» بيعد الأسرة بس. */
export async function cancelLesson(ctx: Ctx, lessonId: string, input: Input) {
  const by = party(input.changed_by_party);
  const n = note(input.note);
  const { l, exp, at } = await loadLesson(ctx, lessonId, input);
  ctx.tx.run(`UPDATE lessons SET status = 'cancelled', changed_by_party = ?4, note = COALESCE(?5, note), updated_at = ?2 WHERE id = ?1 AND updated_at = ?3`, [l.id, at, exp, by, n], {
    entity: 'lessons', entityId: l.id, action: 'cancel', before: { status: l.status }, after: { status: 'cancelled', changed_by_party: by, note: n },
  });
  ctx.tx.emit('lesson.cancelled', { lessonId: l.id, subscriptionId: l.subscription_id, changedByParty: by });
  await commit(ctx.tx);
  return { lesson: (await lessonViews(ctx.db, ctx.auth, [(await ctx.db.prepare('SELECT * FROM lessons WHERE id = ?1').bind(l.id).first<LessonRow>())!]))[0] };
}

/**
 * تأجيل الحصة لميعاد تاني (حصة جديدة بتشاور عليها القديمة: rescheduled_to_id). `changed_by_party` إجباري.
 * الموعد الجديد: في المستقبل، جوه إتاحة المدرس، والمدرس والطفل فاضيين (الواجهة المشتركة — في الاتجاهين مع التجارب).
 */
export async function rescheduleLesson(ctx: Ctx, lessonId: string, input: Input) {
  const by = party(input.changed_by_party);
  const start = utcInstant(input.starts_at, 'starts_at');
  const n = note(input.note);
  const { l, exp, at } = await loadLesson(ctx, lessonId, input);
  if (start.getTime() <= ctx.now.getTime()) fail('starts_at must be in the future');
  const sub = (await ctx.db.prepare('SELECT * FROM subscriptions WHERE id = ?1').bind(l.subscription_id).first<SubscriptionRow>())!;
  if (sub.status === 'stopped') throw new ApiError('conflict', 'subscription is stopped');
  if (sub.status === 'paused') {
    if (!sub.pause_hold_until || sub.pause_released_on || sub.pause_hold_until <= cairoToday(ctx.now) || (sub.pause_return_date !== null && sub.pause_return_date >= sub.pause_hold_until)) throw new ApiError('conflict', 'subscription has no scheduled return; resume with a valid reservation first');
    assertPauseSnapshot(ctx.tx, sub);
  }
  // اختبار (ج): إيقاف/إيقاف مؤقت في نفس اللحظة ← الاشتراك اتغير ← التأجيل بيترفض كله (والعكس: الإيقاف بيشيل الحصة الجديدة بالـ SQL).
  ctx.tx.assert(SUBSCRIPTION_UNCHANGED_SQL, [sub.id, sub.status, sub.updated_at]);
  const familyId = await canonicalFamilyId(ctx.db, l.family_id);
  if (familyId !== l.family_id) throw new ApiError('conflict', 'family is being merged; retry');
  ctx.tx.assert(CANONICAL_FAMILY_SQL, [familyId]);
  const teacherId = has(input, 'teacher_id') ? id(input.teacher_id, 'teacher_id') : l.teacher_id;
  const end = new Date(start.getTime() + l.duration_min * 60_000);
  await assertBookable(ctx, teacherId);
  await assertInAvailability(ctx, teacherId, start, end);
  await assertTeacherFree(ctx.db, ctx.tx, teacherId, start, end, { source: 'lessons', id: l.id });
  await assertChildFree(ctx.db, ctx.tx, sub.child_id, start, end, { source: 'lessons', id: l.id });
  const newId = ulid();
  ctx.tx.run(
    // الحصة الجديدة بتتدخل مؤقتًا 'cancelled' (من غير تأثير على التريجر) وبعد ما القديمة تبقى 'rescheduled' بنفعّلها؛ غير كده الحصة المنقولة بتتضارب مع نفسها لو الموعد الجديد متداخل معاها.
    `INSERT INTO lessons (id, subscription_id, family_id, teacher_id, starts_at, duration_min, status, changed_by_party, join_url, created_at, created_by, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'cancelled', ?10, ?9, ?7, ?8, ?7)`,
    [newId, l.subscription_id, familyId, teacherId, start.toISOString(), l.duration_min, at, ctx.tx.actor, l.join_url ?? null, by],
    { entity: 'lessons', entityId: newId, action: 'create', after: { subscription_id: l.subscription_id, teacher_id: teacherId, starts_at: start.toISOString(), rescheduled_from: l.id } },
  );
  ctx.tx.run(
    `UPDATE lessons SET status = 'rescheduled', changed_by_party = ?4, rescheduled_to_id = ?5, note = COALESCE(?6, note), updated_at = ?2 WHERE id = ?1 AND updated_at = ?3`,
    [l.id, at, exp, by, newId, n],
    { entity: 'lessons', entityId: l.id, action: 'reschedule', before: { status: l.status }, after: { status: 'rescheduled', changed_by_party: by, rescheduled_to_id: newId, note: n } },
  );
  // التفعيل مشروط بإن القديمة فعلًا بقت 'rescheduled' ومشاورة على الجديدة؛ وبعده تأكيد للحالة النهائية جوه نفس الـ batch (لو أي حاجة غلط ← rollback كامل مش حصة متكررة أو معلّقة).
  ctx.tx.run(`UPDATE lessons SET status = 'scheduled', changed_by_party = NULL WHERE id = ?1 AND status = 'cancelled' AND EXISTS (SELECT 1 FROM lessons o WHERE o.id = ?2 AND o.status = 'rescheduled' AND o.rescheduled_to_id = ?1)`, [newId, l.id], { entity: 'lessons', entityId: newId, action: 'activate', before: { status: 'cancelled' }, after: { status: 'scheduled' } });
  ctx.tx.assertAfter(`SELECT 1 FROM lessons n JOIN lessons o ON o.rescheduled_to_id = n.id WHERE n.id = ?1 AND n.status = 'scheduled' AND n.deleted_at IS NULL AND o.id = ?2 AND o.status = 'rescheduled' AND (SELECT COUNT(*) FROM lessons x WHERE x.id IN (?1, ?2)) = 2`, [newId, l.id]);
  ctx.tx.emit('lesson.rescheduled', { lessonId: l.id, subscriptionId: l.subscription_id, rescheduledToId: newId, changedByParty: by });
  await commit(ctx.tx);
  return { lesson: (await lessonViews(ctx.db, ctx.auth, [(await ctx.db.prepare('SELECT * FROM lessons WHERE id = ?1').bind(newId).first<LessonRow>())!]))[0] };
}

// ---------- تضارب التوليد (M-03) ----------

function conflictView(c: ConflictRow, showNote: boolean) {
  return {
    id: c.id, subscription_id: c.subscription_id, family_id: c.family_id, schedule_id: c.schedule_id, local_date: c.local_date, teacher_id: c.teacher_id,
    starts_at: c.starts_at, duration_min: c.duration_min, reason_key: c.reason_key, status: c.status, opened_at: c.opened_at,
    resolution_key: c.resolution_key, resolved_lesson_id: c.resolved_lesson_id, resolved_at: c.resolved_at, note: showNote ? c.note : null, updated_at: c.updated_at,
    cairo: localSide(c.starts_at, new Date(Date.parse(c.starts_at) + c.duration_min * 60_000).toISOString(), CAIRO_TZ),
  };
}

/** التضاربات جوه النطاق (المدرس own ← تضاربات حصصه هو). فلاتر: status (الافتراضي open)، subscription_id. */
export async function listConflicts(ctx: Ctx, q: Record<string, string | undefined>) {
  const s = subscriptionScopeWhere(ctx.auth, 'lesson_conflicts');
  const where = ['deleted_at IS NULL', s.sql, 'status = ?'];
  const params: unknown[] = [...s.params, oneOf(q.status ?? 'open', ['open', 'resolved', 'cancelled'] as const, 'status')];
  if (q.subscription_id) (where.push('subscription_id = ?'), params.push(q.subscription_id));
  const { results } = await ctx.db.prepare(`SELECT * FROM lesson_conflicts WHERE ${where.join(' AND ')} ORDER BY starts_at, id LIMIT ${LIST_LIMIT_MAX}`).bind(...params).all<ConflictRow>();
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  const visible = await nonAnonymizedFamilyIds(ctx.db, results.map(r => r.family_id));
  return { conflicts: results.map(r => conflictView(r, visible.has(r.family_id))) };
}

/**
 * حل التضارب — atomic (الحصة + حالة التضارب في نفس الـ batch، و `WHERE status = 'open' AND updated_at = ?` + tx.expect):
 * حلّين في نفس اللحظة ← واحد بس بيعدي وحصة واحدة بس بتتعمل.
 * - `makeup`: حصة تعويض في ميعاد تاني (نفس شروط التأجيل: مستقبل، جوه الإتاحة، المدرس والطفل فاضيين).
 * - `regenerate`: الحصة في ميعادها الأصلي لو بقى فاضي (schedule_id + local_date ← UNIQUE آخر خط).
 * - `dismiss`: من غير حصة (مثلًا اتفقوا يعوضوها بطريقة تانية).
 */
export async function resolveConflict(ctx: Ctx, conflictId: string, input: Input) {
  const { db, tx, now } = ctx;
  const action = oneOf(input.action, CONFLICT_RESOLVE_ACTIONS, 'action');
  const n = note(input.note);
  const sc = subscriptionScopeWhere(ctx.auth, 'lesson_conflicts');
  const c = await db.prepare(`SELECT * FROM lesson_conflicts WHERE id = ? AND deleted_at IS NULL AND ${sc.sql}`).bind(conflictId, ...sc.params).first<ConflictRow>();
  if (!c) throw new ApiError('not_found', 'conflict not found');
  const exp = expected(input.expected_updated_at);
  if (exp !== c.updated_at) throw new ApiError('conflict', 'conflict changed since you loaded it; reload');
  if (c.status !== 'open') throw new ApiError('conflict', `conflict is already ${c.status}`);
  tx.expect('lesson_conflicts', c.id, exp);
  const at = now.toISOString();
  let lessonId: string | null = null;
  if (action !== 'dismiss') {
    const sub = (await db.prepare('SELECT * FROM subscriptions WHERE id = ?1').bind(c.subscription_id).first<SubscriptionRow>())!;
    if (sub.status !== 'active') throw new ApiError('conflict', `subscription is ${sub.status}`);
    tx.assert(SUBSCRIPTION_UNCHANGED_SQL, [sub.id, sub.status, sub.updated_at]);
    const familyId = await canonicalFamilyId(db, c.family_id);
    if (familyId !== c.family_id) throw new ApiError('conflict', 'family is being merged; retry');
    tx.assert(CANONICAL_FAMILY_SQL, [familyId]);
    const start = action === 'makeup' ? utcInstant(input.starts_at, 'starts_at') : new Date(c.starts_at);
    if (start.getTime() <= now.getTime()) throw new ApiError(action === 'makeup' ? 'validation' : 'conflict', 'lesson time is in the past');
    const teacherId = action === 'makeup' && has(input, 'teacher_id') ? id(input.teacher_id, 'teacher_id') : sub.teacher_id;
    const end = new Date(start.getTime() + c.duration_min * 60_000);
    await assertBookable(ctx, teacherId);
    await assertInAvailability(ctx, teacherId, start, end);
    await assertTeacherFree(db, tx, teacherId, start, end);
    await assertChildFree(db, tx, sub.child_id, start, end);
    lessonId = ulid();
    const regen = action === 'regenerate';
    tx.run(
      `INSERT INTO lessons (id, subscription_id, family_id, schedule_id, local_date, teacher_id, starts_at, duration_min, status, created_at, created_by, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'scheduled', ?9, ?10, ?9)`,
      [lessonId, c.subscription_id, familyId, regen ? c.schedule_id : null, regen ? c.local_date : null, teacherId, start.toISOString(), c.duration_min, at, tx.actor],
      { entity: 'lessons', entityId: lessonId, action: 'create', after: { subscription_id: c.subscription_id, teacher_id: teacherId, starts_at: start.toISOString(), conflict_id: c.id } },
    );
  }
  const resolution = action === 'makeup' ? 'makeup' : action === 'regenerate' ? 'regenerated' : 'dismissed';
  tx.run(
    `UPDATE lesson_conflicts SET status = 'resolved', resolution_key = ?4, resolved_lesson_id = ?5, resolved_at = ?2, resolved_by = ?6, note = COALESCE(?7, note), updated_at = ?2
     WHERE id = ?1 AND status = 'open' AND updated_at = ?3`,
    [c.id, at, exp, resolution, lessonId, me(ctx.auth), n],
    { entity: 'lesson_conflicts', entityId: c.id, action: 'resolve', before: { status: 'open' }, after: { status: 'resolved', resolution_key: resolution, resolved_lesson_id: lessonId, note: n } },
  );
  tx.emit('lesson.generationConflict', { conflictId: c.id, subscriptionId: c.subscription_id, familyId: c.family_id, teacherId: c.teacher_id, status: 'resolved', openedAt: c.opened_at });
  await commit(tx);
  const row = (await getConflict(db, c.id))!;
  return { conflict: conflictView(row, (await nonAnonymizedFamilyIds(db, [row.family_id])).has(row.family_id)) };
}

// ---------- الـ Cron والـ job ----------

/** دفعة توليد (job): اشتراكات حصصها متولدة لأقل من الأفق، بالترتيب بعد الـ cursor. فحص «مشغول» لكل حصة + tx.assert. */

// ---------- الباقات (شاشة الباقات والأسعار — قرار أحمد ٢٩ نوفمبر ٢٠٢٦) ----------
/**
 * تفعيل/إيقاف بيع باقة. المدة وعدد الحصص ثابتين (trigger packages_shape_locked)، والاشتراكات القائمة متتأثرش:
 * الإيقاف بيمنع اشتراك جديد بالباقة دي بس. المالك والإدارة بس (settings.manage).
 */
export async function setPackageActive(ctx: Ctx, id: string, input: Input) {
  const p = ctx.auth.principal;
  if (p.kind !== 'user' || (p.role !== 'owner' && p.role !== 'admin') || ctx.auth.scope !== 'all') throw new ApiError('forbidden', 'owner or admin required');
  const keys = Object.keys(input);
  if (keys.length !== 2 || !keys.includes('active') || !keys.includes('expected_updated_at')) fail('body must be exactly {active, expected_updated_at}');
  if (typeof input.active !== 'boolean') fail('active must be boolean');
  const row = await ctx.db.prepare('SELECT id, key, active, updated_at FROM packages WHERE id = ?1 AND deleted_at IS NULL').bind(id).first<{ id: string; key: string; active: number; updated_at: string }>();
  if (!row) throw new ApiError('not_found', 'package not found');
  if (input.expected_updated_at !== row.updated_at) throw new ApiError('conflict', 'package changed; reload');
  const active = input.active ? 1 : 0;
  if (row.active === active) return { id, key: row.key, active: input.active, updated_at: row.updated_at };
  const at = ctx.now.toISOString();
  ctx.tx.expect('packages', id, row.updated_at);
  ctx.tx.run('UPDATE packages SET active = ?2, updated_at = ?3 WHERE id = ?1 AND updated_at = ?4', [id, active, at, row.updated_at],
    { entity: 'packages', entityId: id, action: 'update', before: { active: row.active === 1 }, after: { active: input.active } });
  await commit(ctx.tx);
  return { id, key: row.key, active: input.active, updated_at: at };
}
