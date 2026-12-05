// تقرير التقدم الشهري (مرحلة ٢ — CLAUDE.md §٦ progress_reports): المدرس بيكتب لطلابه بس، المتابعة بتراجع وتبعت.
// الإرسال لولي الأمر = حدث progressReport.sent ← المحادثات بتبعت الرسالة (نفس حارس الإرسال) وبتسجلها في message_log.
// تقرير كويس (rating ≥ الحد) أو ختم سورة ← referral.askSuggested (families بتسجل الطلب والمهام بتطلّع المهمة لو مسموح).
import { REASON_TEXT } from '../../shared/reason-text';
import { ApiError, type Authorization } from '../../contracts/api';
import { readConfig } from '../../config/read';
import { likeContains, normalizedText, searchNameKey, searchNameSql } from '../../shared/text';
import { parseLimit } from '../../shared/limit';
import { ulid } from '../../shared/ulid';
import { cairoToday } from '../../shared/time';
import { CANONICAL_FAMILY_SQL } from '../families/queries';
import { teacherIdByUser } from '../teachers/queries';
import { getProgressReport, salesFamilyScope, type ProgressReportRow } from './queries';
import type { Ctx } from './booking';

const invalid = (m: string): never => { throw new ApiError('validation', m); };
const isTeacher = (a: Authorization) => a.principal.kind === 'user' && a.principal.role === 'teacher';
const userOf = (a: Authorization) => (a.principal.kind === 'user' ? a.principal.userId : a.principal.tokenId);
const FIELDS = ['subscription_id', 'month', 'memorized_from', 'memorized_to', 'level_key', 'rating', 'surah_completed', 'teacher_notes'];

async function myTeacherId(ctx: Pick<Ctx, 'db' | 'auth'>): Promise<string | null> {
  if (ctx.auth.scope !== 'own') return null;
  const id = ctx.auth.principal.kind === 'user' ? await teacherIdByUser(ctx.db, ctx.auth.principal.userId) : null;
  if (!id) throw new ApiError('forbidden', 'no teacher profile linked to this account');
  return id;
}

/** مؤشر الترقيم: آخر صف في الصفحة اللي فاتت (`month|submitted_at|id`). */
function reportCursor(raw: string | undefined): [string, string, string] | null {
  if (!raw) return null;
  const parts = raw.split('|');
  if (parts.length !== 3 || parts.some((p) => !p)) invalid('cursor must be month|submitted_at|id');
  const [month, submittedAt, id] = parts as [string, string, string];
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) invalid('cursor must be month|submitted_at|id');
  return [month, submittedAt, id];
}

/** القائمة: المدرس تقاريره بس. فلاتر: status، month، subscription_id، وبحث q في الطالب/الأسرة/المدرس. ترقيم بمؤشر. */
export async function listReports(ctx: Omit<Ctx, 'tx'>, q: Record<string, string | undefined>) {
  const mine = await myTeacherId(ctx);
  const where = ['p.deleted_at IS NULL'], params: unknown[] = [];
  if (mine) (where.push('p.teacher_id = ?'), params.push(mine));
  const own = salesFamilyScope(ctx.auth, 'p');
  if (own) (where.push(own.sql), params.push(...own.params));
  if (q.status) {
    if (!['submitted', 'reviewed', 'sent'].includes(q.status)) invalid('status: submitted / reviewed / sent');
    where.push('p.status = ?'); params.push(q.status);
  }
  if (q.month) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(q.month)) invalid('month must be YYYY-MM');
    where.push('p.month = ?'); params.push(q.month);
  }
  if (q.subscription_id) (where.push('p.subscription_id = ?'), params.push(q.subscription_id));
  const term = (q.q ?? '').trim();
  if (term) {
    if (term.length > 60) invalid('q max 60 chars');
    const like = likeContains(searchNameKey(term));
    where.push(`(${searchNameSql('c.name')} LIKE ? ESCAPE '\\' OR ${searchNameSql('f.parent_name')} LIKE ? ESCAPE '\\' OR ${searchNameSql('t.name')} LIKE ? ESCAPE '\\')`);
    params.push(like, like, like);
  }
  const limit = parseLimit(q.limit, 50, 100), cursor = reportCursor(q.cursor);
  if (cursor) {
    where.push('(p.month < ? OR (p.month = ? AND (p.submitted_at < ? OR (p.submitted_at = ? AND p.id < ?))))');
    params.push(cursor[0], cursor[0], cursor[1], cursor[1], cursor[2]);
  }
  const { results } = await ctx.db.prepare(
    `SELECT p.id, p.subscription_id, p.family_id, f.parent_name AS family_name, p.child_id, c.name AS child_name, p.teacher_id, t.name AS teacher_name, p.month, p.memorized_from, p.memorized_to,
       p.level_key, p.rating, p.surah_completed, p.teacher_notes, p.status, p.submitted_at, p.reviewed_by, p.reviewed_at, p.sent_to_parent_at, p.sent_by, p.updated_at
     FROM progress_reports p JOIN children c ON c.id = p.child_id JOIN teachers t ON t.id = p.teacher_id
       LEFT JOIN families f ON f.id = p.family_id AND f.deleted_at IS NULL
     WHERE ${where.join(' AND ')} ORDER BY p.month DESC, p.submitted_at DESC, p.id DESC LIMIT ${limit + 1}`,
  ).bind(...params).all<{ month: string; submitted_at: string; id: string }>();
  const items = results.slice(0, limit), last = items[items.length - 1];
  return { items, next_cursor: results.length > limit && last ? `${last.month}|${last.submitted_at}|${last.id}` : null };
}

/** الاشتراكات اللي محتاجة تقرير الشهر ده (للمدرس: طلابه النشطين). */
export async function pendingReports(ctx: Omit<Ctx, 'tx'>) {
  const mine = await myTeacherId(ctx);
  const month = cairoToday(ctx.now).slice(0, 7), own = salesFamilyScope(ctx.auth, 's', mine ? 3 : 2);
  const { results } = await ctx.db.prepare(
    `SELECT s.id AS subscription_id, s.child_id, c.name AS child_name, s.teacher_id, t.name AS teacher_name
     FROM subscriptions s JOIN children c ON c.id = s.child_id AND c.deleted_at IS NULL JOIN teachers t ON t.id = s.teacher_id
     WHERE s.status = 'active' AND s.deleted_at IS NULL ${mine ? 'AND s.teacher_id = ?2' : ''} ${own ? 'AND ' + own.sql : ''}
       AND NOT EXISTS (SELECT 1 FROM progress_reports p WHERE p.subscription_id = s.id AND p.month = ?1 AND p.deleted_at IS NULL)
     ORDER BY t.name, c.name LIMIT 300`,
  ).bind(month, ...(mine ? [mine] : []), ...(own ? own.params : [])).all();
  return { month, items: results };
}

function reportInput(input: Record<string, unknown>) {
  if (Object.keys(input).some((k) => !FIELDS.includes(k) && k !== 'expected_updated_at')) invalid('unexpected fields');
  if (typeof input.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(input.month)) invalid('month must be YYYY-MM');
  if (!Number.isInteger(input.rating) || (input.rating as number) < 1 || (input.rating as number) > 5) invalid('rating: 1–5');
  if (input.surah_completed !== undefined && typeof input.surah_completed !== 'boolean') invalid('surah_completed must be true/false');
  return {
    month: input.month as string,
    memorized_from: normalizedText(input.memorized_from, 'memorized_from', 80),
    memorized_to: normalizedText(input.memorized_to, 'memorized_to', 80),
    level_key: input.level_key === undefined || input.level_key === null || input.level_key === '' ? null
      : typeof input.level_key === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(input.level_key) ? input.level_key : invalid('level_key invalid'),
    rating: input.rating as number,
    surah_completed: input.surah_completed ? 1 : 0,
    teacher_notes: normalizedText(input.teacher_notes, 'teacher_notes', 1000, false, 'multiline'),
  };
}

/** كتابة التقرير (أو تعديله لو لسه متبعتش). المدرس لطلابه بس؛ الإدارة/التنسيق يقدروا يكتبوا بالنيابة. */
export async function submitReport(ctx: Ctx, input: Record<string, unknown>) {
  const mine = await myTeacherId(ctx);
  if (typeof input.subscription_id !== 'string') invalid('subscription_id required');
  const sub = await ctx.db.prepare('SELECT id, family_id, child_id, teacher_id, status, start_date FROM subscriptions WHERE id = ?1 AND deleted_at IS NULL').bind(input.subscription_id)
    .first<{ id: string; family_id: string; child_id: string; teacher_id: string; status: string; start_date: string }>();
  if (!sub || (mine && sub.teacher_id !== mine)) throw new ApiError('not_found', 'subscription not found');
  const v = reportInput(input);
  const thisMonth = cairoToday(ctx.now).slice(0, 7);
  if (v.month > thisMonth) invalid('month is in the future');
  if (v.month < sub.start_date.slice(0, 7)) invalid('month is before the subscription started');
  const old = await ctx.db.prepare('SELECT * FROM progress_reports WHERE subscription_id = ?1 AND month = ?2 AND deleted_at IS NULL').bind(sub.id, v.month).first<ProgressReportRow>();
  const at = ctx.now.toISOString();
  ctx.tx.assert(CANONICAL_FAMILY_SQL + ' AND anonymized_at IS NULL', [sub.family_id]);
  let id: string;
  if (old) {
    if (old.status === 'sent') throw new ApiError('conflict', REASON_TEXT.report_already_sent, 'report_already_sent');
    if (typeof input.expected_updated_at !== 'string') invalid('expected_updated_at required (reload)');
    ctx.tx.expect('progress_reports', old.id, input.expected_updated_at as string);
    ctx.tx.run(
      `UPDATE progress_reports SET memorized_from = ?2, memorized_to = ?3, level_key = ?4, rating = ?5, surah_completed = ?6, teacher_notes = ?7,
         status = 'submitted', reviewed_by = NULL, reviewed_at = NULL, submitted_at = ?8, updated_at = ?8 WHERE id = ?1 AND status <> 'sent'`,
      [old.id, v.memorized_from, v.memorized_to, v.level_key, v.rating, v.surah_completed, v.teacher_notes, at],
      { entity: 'progress_reports', entityId: old.id, action: 'update', before: { rating: old.rating, surah_completed: old.surah_completed, status: old.status }, after: { rating: v.rating, surah_completed: v.surah_completed } },
    );
    id = old.id;
  } else {
    id = ulid();
    ctx.tx.run(
      `INSERT INTO progress_reports (id, subscription_id, family_id, child_id, teacher_id, month, memorized_from, memorized_to, level_key, rating, surah_completed, teacher_notes,
         status, submitted_at, created_at, created_by, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 'submitted', ?13, ?13, ?14, ?13)`,
      [id, sub.id, sub.family_id, sub.child_id, sub.teacher_id, v.month, v.memorized_from, v.memorized_to, v.level_key, v.rating, v.surah_completed, v.teacher_notes, at, ctx.tx.actor],
      { entity: 'progress_reports', entityId: id, action: 'create', after: { subscription_id: sub.id, month: v.month, rating: v.rating, surah_completed: v.surah_completed } },
    );
  }
  ctx.tx.emit('progressReport.submitted', { reportId: id, subscriptionId: sub.id });
  await ctx.tx.commit();
  return { id, status: 'submitted' as const };
}

async function reviewable(ctx: Ctx, id: string, input: Record<string, unknown>) {
  if (isTeacher(ctx.auth)) throw new ApiError('forbidden', 'teachers cannot send reports to parents');
  const r = await getProgressReport(ctx.db, id);
  if (!r) throw new ApiError('not_found', 'report not found');
  const own = salesFamilyScope(ctx.auth, 'x');
  if (own) {
    const ownerSql = `SELECT 1 FROM families x WHERE x.id = ?1 AND x.assignee_id = ?2 AND x.deleted_at IS NULL`;
    if (!(await ctx.db.prepare(ownerSql).bind(r.family_id, own.params[0]).first())) throw new ApiError('not_found', 'report not found');
    ctx.tx.assert(ownerSql, [r.family_id, own.params[0]]); // still true at commit
  }
  if (typeof input.expected_updated_at !== 'string') invalid('expected_updated_at required (reload)');
  return r;
}

/** المراجعة (المتابعة/التنسيق): ممكن تصلح الصياغة قبل الإرسال. */
export async function reviewReport(ctx: Ctx, id: string, input: Record<string, unknown>) {
  const r = await reviewable(ctx, id, input);
  if (r.status === 'sent') throw new ApiError('conflict', REASON_TEXT.report_already_sent, 'report_already_sent');
  const notes = Object.prototype.hasOwnProperty.call(input, 'teacher_notes') ? normalizedText(input.teacher_notes, 'teacher_notes', 1000, false, 'multiline') : r.teacher_notes;
  const at = ctx.now.toISOString();
  ctx.tx.expect('progress_reports', r.id, input.expected_updated_at as string);
  ctx.tx.run(`UPDATE progress_reports SET status = 'reviewed', teacher_notes = ?2, reviewed_by = ?3, reviewed_at = ?4, updated_at = ?4 WHERE id = ?1 AND status <> 'sent'`,
    [r.id, notes, userOf(ctx.auth), at], { entity: 'progress_reports', entityId: r.id, action: 'review', before: { status: r.status }, after: { status: 'reviewed', notes_edited: notes !== r.teacher_notes } });
  await ctx.tx.commit();
  return { id: r.id, status: 'reviewed' as const };
}

/** الإرسال لولي الأمر: الحالة sent + حدث (المحادثات بتبعت الرسالة بعد الطلب) + اقتراح طلب ترشيح لو التقرير كويس. */
export async function sendReport(ctx: Ctx, id: string, input: Record<string, unknown>) {
  const r = await reviewable(ctx, id, input);
  if (r.status === 'sent') throw new ApiError('conflict', REASON_TEXT.report_already_sent, 'report_already_sent');
  const at = ctx.now.toISOString();
  ctx.tx.expect('progress_reports', r.id, input.expected_updated_at as string);
  ctx.tx.assert(CANONICAL_FAMILY_SQL + ' AND anonymized_at IS NULL', [r.family_id]);
  ctx.tx.run(
    `UPDATE progress_reports SET status = 'sent', reviewed_by = COALESCE(reviewed_by, ?2), reviewed_at = COALESCE(reviewed_at, ?3), sent_to_parent_at = ?3, sent_by = ?2, updated_at = ?3 WHERE id = ?1 AND status <> 'sent'`,
    [r.id, userOf(ctx.auth), at], { entity: 'progress_reports', entityId: r.id, action: 'send', before: { status: r.status }, after: { status: 'sent' } },
  );
  ctx.tx.emit('progressReport.sent', { reportId: r.id, familyId: r.family_id });
  const good = await readConfig(ctx.db, 'academic.progress_report_good_rating');
  if (r.surah_completed || r.rating >= good) {
    ctx.tx.emit('referral.askSuggested', { familyId: r.family_id, reportId: r.id, trigger: r.surah_completed ? 'surah_completed' : 'good_progress' });
  }
  await ctx.tx.commit();
  return { id: r.id, status: 'sent' as const };
}
