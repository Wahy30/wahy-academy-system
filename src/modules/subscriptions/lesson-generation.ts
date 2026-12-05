// Shared lesson generation — extracted from service.ts without behavior changes.
import { BookingError } from './booking';
import type { HandlerTx } from '../../contracts/module';
import { ulid } from '../../shared/ulid';
import { addDays, CAIRO_TZ, cairoToday, localDate, weekdayOf, zonedToUtc } from '../../shared/time';
import { assertFreeAtCommit, busyFor } from '../../worker/teacher-busy';
import { settingNumber } from '../core/queries';
import { AVAILABILITY_SNAPSHOT_SQL, availabilityOf, availabilitySnapshot, BOOKABLE_TEACHER_SQL, expandAvailability } from '../teachers/queries';
import { LESSON_HORIZON_DAYS_DEFAULT, LESSON_HORIZON_DAYS_SETTING, type ConflictReason } from './keys';
import { CONFLICT_OPEN_SQL, getPackage, schedulesOf, SUBSCRIPTION_UNCHANGED_SQL, subscriptionsNeedingLessons, type ScheduleRow, type SubscriptionRow } from './queries';
import { assertPauseSnapshot } from './pause-policy';

// ---------- توليد الحصص ----------

export async function horizonDays(db: D1Database) {
  return Math.min(60, await settingNumber(db, LESSON_HORIZON_DAYS_SETTING, LESSON_HORIZON_DAYS_DEFAULT));
}

export interface GenSub {
  id: string;
  family_id: string;
  child_id: string;
  teacher_id: string;
  status: SubscriptionRow['status'];
  start_date: string;
  end_date: string | null;
  pause_return_date: string | null;
  lessons_generated_until: string | null;
  schedule_tz: string;
}

/** مواعيد اتحطت في نفس الـ batch (لسه مش في الـ DB) — للمدرس `t:<id>` وللطفل `c:<id>` (H-02: تضارب جوه نفس دفعة التوليد). */
export type BatchSeen = Map<string, [number, number][]>;
const seenHit = (seen: BatchSeen, key: string, s: number, e: number) => (seen.get(key) ?? []).some(([a, b]) => a < e && s < b);
const seenAdd = (seen: BatchSeen, key: string, s: number, e: number) => seen.set(key, [...(seen.get(key) ?? []), [s, e]]);

/**
 * الحصص لأسبوعين قدام (بتوقيت الجدول) — مرة واحدة بس لكل (جدول، تاريخ): الموجودة بتتخطى، وUNIQUE في الـ DB آخر خط.
 * H-02: كل ميعاد بيتفحص لوحده (وقت الاشتراك كمان) ضد الصفوف الموجودة للمدرس والطفل + اللي اتحط في نفس الدفعة (`seen`).
 * L-03: الصفوف المشغولة للشباك كله بتتقرا مرة واحدة (batch) والمقارنة في الذاكرة.
 * M-07: المدرس مبقاش قابل للحجز (متعلق/حسابه اتقفل) ← مفيش توليد والـ watermark مبيتقدمش (مهمة teacher_reassign شايلة الموضوع)؛
 * ميعاد برّا الإتاحة ← تضارب `teacher_unavailable`. + شرط commit على الملف والإتاحة.
 * M-03: الميعاد المتضارب مبيضيعش — بيتسجل في lesson_conflicts (مرة واحدة لكل جدول/تاريخ) + حدث lesson.generationConflict.
 * تضارب اتلغى قبل كده ← بيتفتح تاني. M-08: تضارب اتحل (تعويض/تجاهل/إعادة) ← التاريخ ده مبيتولدش تاني أبدًا؛ تضارب مفتوح
 * والميعاد بقى فاضي ← الحصة بتتولد والتضارب بيتقفل `regenerated` في نفس الـ batch (والمهمة بتتقفل بالحدث).
 * `strict` (إنشاء/تغيير — قرار أحمد): أي تضارب معروف ← 409 بدل التسجيل؛ التسجيل للتوليد بالـ Cron والرجوع من الإيقاف بس.
 * `ignore` (H-04): حصص بتتشال في نفس الـ batch — بتتستثنى من الفحص في الذاكرة ومن شروط الـ commit.
 */
export async function generate(
  db: D1Database, tx: HandlerTx, s: GenSub, scheds: readonly ScheduleRow[], minutes: number, now: Date, horizon: number,
  o: { seen?: BatchSeen; ignore?: readonly string[]; strict?: boolean } = {},
) {
  const seen = o.seen ?? new Map();
  const ignore = new Set(o.ignore ?? []);
  const tz = s.schedule_tz;
  const today = localDate(now, tz);
  const end = addDays(today, horizon - 1);
  let from = today > s.start_date ? today : s.start_date;
  if (s.lessons_generated_until && addDays(s.lessons_generated_until, 1) > from) from = addDays(s.lessons_generated_until, 1);
  if (s.status === 'paused' && s.pause_return_date && s.pause_return_date > from) from = s.pause_return_date;
  let last = end;
  if (s.end_date && addDays(s.end_date, -1) < last) last = addDays(s.end_date, -1);
  let created = 0;
  let conflicts = 0;
  let regenerated = 0;
  if (from <= last) {
    if (!(await db.prepare(BOOKABLE_TEACHER_SQL).bind(s.teacher_id).first())) {
      if (o.strict) throw new BookingError('conflict', 'teacher is inactive or has no linked active teacher account', 'teacher_not_bookable', 'teacher_unavailable');
      return { created, conflicts, regenerated, until: null, blocked: true };
    }
    const [have, prior] = await db.batch([
      db.prepare('SELECT schedule_id, local_date FROM lessons WHERE subscription_id = ?1 AND schedule_id IS NOT NULL AND deleted_at IS NULL AND local_date >= ?2').bind(s.id, from),
      db.prepare('SELECT id, schedule_id, local_date, status, opened_at FROM lesson_conflicts WHERE subscription_id = ?1 AND local_date >= ?2 AND deleted_at IS NULL').bind(s.id, from),
    ]);
    const exists = new Set((have!.results as { schedule_id: string; local_date: string }[]).map((r) => `${r.schedule_id}|${r.local_date}`));
    type Prior = { id: string; schedule_id: string; local_date: string; status: string; opened_at: string };
    const known = new Map((prior!.results as Prior[]).map((r) => [`${r.schedule_id}|${r.local_date}`, r]));
    const winStart = zonedToUtc(from, '00:00', tz);
    const winEnd = new Date(zonedToUtc(addDays(last, 1), '00:00', tz).getTime() + 60 * 60_000);
    const [tBusy, cBusy, slotRows] = await Promise.all([
      busyFor(db, { teacherId: s.teacher_id }, winStart, winEnd, { projected: false }), busyFor(db, { childId: s.child_id }, winStart, winEnd, { projected: false }),
      availabilityOf(db, s.teacher_id),
    ]);
    const slotTz = slotRows[0]?.tz ?? CAIRO_TZ;
    const availFrom = addDays(localDate(winStart, slotTz), -1);
    const availDays = Math.ceil((winEnd.getTime() - winStart.getTime()) / 86_400_000) + 3;
    const avail = expandAvailability(slotRows, availFrom, availDays, null).map((x) => [Date.parse(x.starts_at), Date.parse(x.ends_at)] as const);
    const hit = (rows: readonly { id: string; starts_at: string; ends_at: string }[], a: number, b: number) =>
      rows.some((r) => !ignore.has(r.id) && Date.parse(r.starts_at) < b && a < Date.parse(r.ends_at));
    const at = now.toISOString();
    let wrote = false;
    for (let d = from; d <= last; d = addDays(d, 1)) {
      for (const sc of scheds) {
        const key = `${sc.id}|${d}`;
        if (weekdayOf(d) !== sc.weekday || exists.has(key)) continue;
        const prev = known.get(key);
        if (prev?.status === 'resolved') continue; // M-08: اتحل (تعويض/تجاهل/إعادة) — مبيتولدش تاني
        const st = zonedToUtc(d, sc.start_local, sc.tz);
        if (st.getTime() <= now.getTime()) continue;
        const a = st.getTime();
        const b = a + minutes * 60_000;
        const tb = hit(tBusy, a, b) || seenHit(seen, `t:${s.teacher_id}`, a, b);
        const cb = hit(cBusy, a, b) || seenHit(seen, `c:${s.child_id}`, a, b);
        const off = !avail.some(([x, y]) => x <= a && b <= y);
        if (tb || cb || off) {
          const reason: ConflictReason = tb && cb ? 'both_busy' : tb ? 'teacher_busy' : cb ? 'child_busy' : 'teacher_unavailable';
          if (o.strict) throw new BookingError('conflict', `the lesson on ${d} ${reason === 'teacher_unavailable' ? "is outside the teacher's availability" : `collides with an existing booking (${reason})`}`, reason === 'teacher_unavailable' ? 'teacher_unavailable' : 'schedule_conflict', reason === 'teacher_unavailable' ? 'teacher_unavailable' : undefined);
          if (prev?.status === 'open') continue; // متسجل ومهمته مفتوحة
          const cid = prev?.id ?? ulid();
          tx.run(
            `INSERT INTO lesson_conflicts (id, subscription_id, family_id, schedule_id, local_date, teacher_id, starts_at, duration_min, reason_key, status, opened_at,
               created_at, created_by, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'open', ?10, ?10, ?11, ?10)
             ON CONFLICT (schedule_id, local_date) DO UPDATE SET status = 'open', opened_at = excluded.opened_at, reason_key = excluded.reason_key,
               teacher_id = excluded.teacher_id, starts_at = excluded.starts_at, resolution_key = NULL, resolved_at = NULL, resolved_by = NULL,
               resolved_lesson_id = NULL, updated_at = excluded.updated_at
             WHERE lesson_conflicts.status = 'cancelled'`,
            [cid, s.id, s.family_id, sc.id, d, s.teacher_id, st.toISOString(), minutes, reason, at, tx.actor],
            { entity: 'lesson_conflicts', entityId: cid, action: prev ? 'reopen' : 'create', after: { subscription_id: s.id, schedule_id: sc.id, local_date: d, reason_key: reason } },
          );
          tx.emit('lesson.generationConflict', { conflictId: cid, subscriptionId: s.id, familyId: s.family_id, teacherId: s.teacher_id, status: 'open', openedAt: at });
          conflicts++;
          continue;
        }
        const en = new Date(b);
        assertFreeAtCommit(tx, { teacherId: s.teacher_id }, st, en, undefined, o.ignore);
        assertFreeAtCommit(tx, { childId: s.child_id }, st, en, undefined, o.ignore);
        seenAdd(seen, `t:${s.teacher_id}`, a, b);
        seenAdd(seen, `c:${s.child_id}`, a, b);
        const lid = ulid();
        tx.run(
          `INSERT INTO lessons (id, subscription_id, family_id, schedule_id, local_date, teacher_id, starts_at, duration_min, status, created_at, created_by, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'scheduled', ?9, ?10, ?9)`,
          [lid, s.id, s.family_id, sc.id, d, s.teacher_id, st.toISOString(), minutes, at, tx.actor],
          { entity: 'lessons', entityId: lid, action: 'generate', after: { subscription_id: s.id, schedule_id: sc.id, local_date: d, starts_at: st.toISOString() } },
        );
        wrote = true;
        created++;
        if (prev?.status === 'open') {
          // M-08: الميعاد بقى فاضي ← التضارب بيتقفل مع الحصة (atomic) — لو اتحل في نفس اللحظة من التنسيق ← الـ batch كله بيترفض.
          tx.assert(CONFLICT_OPEN_SQL, [prev.id, prev.opened_at]);
          tx.run(
            `UPDATE lesson_conflicts SET status = 'resolved', resolution_key = 'regenerated', resolved_lesson_id = ?2, resolved_at = ?3, updated_at = ?3
             WHERE id = ?1 AND status = 'open'`,
            [prev.id, lid, at],
            { entity: 'lesson_conflicts', entityId: prev.id, action: 'auto_regenerate', after: { status: 'resolved', resolution_key: 'regenerated', resolved_lesson_id: lid } },
          );
          tx.emit('lesson.generationConflict', { conflictId: prev.id, subscriptionId: s.id, familyId: s.family_id, teacherId: s.teacher_id, status: 'resolved', openedAt: prev.opened_at });
          regenerated++;
        }
      }
    }
    if (wrote) {
      tx.assert(BOOKABLE_TEACHER_SQL, [s.teacher_id]);
      tx.assert(AVAILABILITY_SNAPSHOT_SQL, [s.teacher_id, availabilitySnapshot(slotRows)]);
    }
  }
  const until = s.lessons_generated_until && s.lessons_generated_until > end ? s.lessons_generated_until : end;
  return { created, conflicts, regenerated, until: until !== s.lessons_generated_until ? until : null, blocked: false };
}

export async function generateBatch(db: D1Database, tx: HandlerTx, cursor: string | null, now: Date, limit: number) {
  const horizon = await horizonDays(db);
  const until = addDays(cairoToday(now), horizon - 1);
  const rows = await subscriptionsNeedingLessons(db, until, cursor ?? '', limit, cairoToday(now));
  const created = await generateRows(db, tx, rows, now, horizon);
  return { cursor: rows.length ? rows[rows.length - 1]!.id : cursor, done: rows.length < limit, processed: created };
}

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Pin the candidate before staging, so only its cursor can advance on failure.
export async function isolateGeneration(db: D1Database, cursor: string | null, now: Date) {
  const horizon = await horizonDays(db), today = cairoToday(now);
  const [s] = await subscriptionsNeedingLessons(db, addDays(today, horizon - 1), cursor ?? '', 1, today);
  if (!s) return null;
  return {cursor: s.id, run: async (tx: HandlerTx) => ({cursor: s.id, done: false, processed: await generateRows(db, tx, [s], now, horizon)})};
}

async function generateRows(db: D1Database, tx: HandlerTx, rows: SubscriptionRow[], now: Date, horizon: number) {
  let created = 0;
  const seen: BatchSeen = new Map(); // H-02: تضارب بين حصص نفس الدفعة (لسه مش في الـ DB)
  for (const s of rows) {
    if (s.status === 'paused') assertPauseSnapshot(tx, s);
    const pkg = (await getPackage(db, s.package_id))!;
    const g = await generate(db, tx, s, await schedulesOf(db, s.id), pkg.lesson_minutes, now, horizon, { seen });
    created += g.created;
    if (g.until === null) continue;
    // cache التوليد (زي stage_cached_at): مبيغيرش updated_at عشان ميكسرش تعديل حد فاتح الاشتراك، بس الحالة لازم متتغيرش.
    tx.assert(SUBSCRIPTION_UNCHANGED_SQL, [s.id, s.status, s.updated_at]);
    tx.run(`UPDATE subscriptions SET lessons_generated_until = ?2 WHERE id = ?1 AND updated_at = ?3`, [s.id, g.until, s.updated_at], {
      entity: 'subscriptions', entityId: s.id, action: 'generate_lessons', after: { lessons_generated_until: g.until, created: g.created, conflicts: g.conflicts },
    });
  }
  return created;
}
