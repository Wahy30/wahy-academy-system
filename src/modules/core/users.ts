// شاشة المستخدمين (المالك بس — users.manage) + حسابي (account.self). جزء من service وحدة core.
import { REASON_TEXT } from '../../shared/reason-text';
import { MAX_NAME_UNITS, normalizedText } from '../../shared/text';
import { assertNoAssignments } from '../../worker/teacher-assignments';
import { ApiError } from '../../contracts/api';
import type { Tx, HandlerCtx, JobBatchResult, JobRecord } from '../../contracts/module';
import { ROLES, type Role } from '../../contracts/types';
import { decryptSecret, hashPassword, randomFromAlphabet, sha256Hex, verifyPassword } from '../../shared/crypto';
import { verifyTotp } from '../../shared/totp';
import type { Env } from '../../worker/env';
import { ulid } from '../../shared/ulid';
import { parseLimit } from '../../shared/limit';
import { assertNotLocked, ipKey, MFA_REQUIRED_ROLES, recordFailure, resetIpKey, revokeAllSessions, usernameKey, type UserRow } from './auth';
import { GmailError } from '../../integrations/gmail';
import { ROLE_GRANTS } from '../../contracts/permissions';
import { gmailSender, siteOrigin } from '../email/connection';

export const PASSWORD_MIN = 10;
const USERNAME_RE = /^[a-zA-Z0-9._-]{3,40}$/;

/** الشكل اللي بيطلع من الـ API — مفيش hash ولا أسرار. */
export interface UserView {
  id: string;
  name: string;
  username: string;
  email: string | null;
  role: Role;
  active: boolean;
  totp_enabled: boolean;
  mfa_required: boolean;
  last_login_at: string | null;
  updated_at: string;
}

// الدور الفعلي بييجي من role_key (المحاسب)، والدور القديم role بيفضل للتوافق وقيد الجدول.
const VIEW_COLS = `id, name, username, email, COALESCE(role_key, role) AS role, active, totp_secret_enc IS NOT NULL AS totp_enabled, last_login_at, updated_at`;

/** إيميل الموظف (تعليمات أحمد ٣ ديسمبر): إجباري في الإنشاء والتعديل — عليه بتيجي رسالة «نسيت كلمة السر». */
const USER_EMAIL_RE = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/;
function checkEmail(v: unknown): string {
  const e = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (!e) throw new ApiError('validation', REASON_TEXT.field_required, 'field_required', 'email');
  if (!USER_EMAIL_RE.test(e) || e.length > 120) throw new ApiError('validation', REASON_TEXT.field_invalid_format, 'field_invalid_format', 'email');
  return e;
}
async function emailTaken(db: D1Database, email: string, exceptId: string | null): Promise<boolean> {
  return !!(await db.prepare('SELECT 1 AS x FROM users WHERE lower(trim(email)) = ?1 AND deleted_at IS NULL AND (?2 IS NULL OR id <> ?2) LIMIT 1').bind(email.toLowerCase(), exceptId).first());
}
type ViewRow = Omit<UserView, 'active' | 'totp_enabled' | 'mfa_required'> & { active: number; totp_enabled: number };
const toView = (r: ViewRow): UserView => ({
  ...r,
  active: r.active === 1,
  totp_enabled: r.totp_enabled === 1,
  mfa_required: MFA_REQUIRED_ROLES.includes(r.role),
});

function checkPassword(p: unknown): string {
  if (typeof p !== 'string' || p.length < PASSWORD_MIN || p.length > 200) {
    throw new ApiError('validation', REASON_TEXT.field_invalid_format, 'field_invalid_format', 'password');
  }
  return p;
}
function checkRole(r: unknown): Role {
  if (!(ROLES as readonly unknown[]).includes(r)) throw new ApiError('validation', 'unknown role');
  return r as Role;
}
function checkName(n: unknown): string {
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  try{return normalizedText(n,'name',MAX_NAME_UNITS,true);}catch(e){if(!(e instanceof ApiError))throw e;throw new ApiError('validation', REASON_TEXT.field_required, 'field_required', 'name');}
}

export async function getUserView(db: D1Database, id: string): Promise<UserView | null> {
  const r = await db.prepare(`SELECT ${VIEW_COLS} FROM users WHERE id = ?1 AND deleted_at IS NULL`).bind(id).first<ViewRow>();
  return r ? toView(r) : null;
}

export async function listUsers(db: D1Database, rawLimit?: string): Promise<UserView[]> {
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  const limit = parseLimit(rawLimit, 100, 200);
  const { results } = await db.prepare(`SELECT ${VIEW_COLS} FROM users WHERE deleted_at IS NULL ORDER BY active DESC, name LIMIT ?1`).bind(limit).all<ViewRow>();
  return results.map(toView);
}

/** العمود القديم بيقبل ست أدوار بس؛ المحاسب بيتسجل فيه 'coordinator' والدور الفعلي في role_key. */
const baseRole = (role: Role): string => role === 'accountant' ? 'coordinator' : role;
export async function createUser(db: D1Database, tx: Tx, input: Record<string, unknown>, now: Date): Promise<UserView> {
  const name = checkName(input.name);
  const username = typeof input.username === 'string' ? input.username.trim() : '';
  if (!USERNAME_RE.test(username)) throw new ApiError('validation', REASON_TEXT.field_invalid_format, 'field_invalid_format', 'username');
  const role = checkRole(input.role);
  // الدور المخزّن في العمود القديم: المحاسب بيتسجل 'coordinator' عشان قيد الجدول، والفعلي في role_key.
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  if (input.active !== undefined && typeof input.active !== 'boolean') throw new ApiError('validation', 'active must be true or false');
  const password = checkPassword(input.password);
  const email = checkEmail(input.email);
  const exists = await db.prepare('SELECT 1 AS x FROM users WHERE username = ?1').bind(username).first();
  if (exists) throw new ApiError('conflict', REASON_TEXT.duplicate_record, 'duplicate_record', 'username');
  if (await emailTaken(db, email, null)) throw new ApiError('conflict', REASON_TEXT.duplicate_record, 'duplicate_record', 'email');
  // وسباق الإنشاء المتزامن بيترجم لـ 409 مش 500 (نتيجة QA على 02k).
  const id = ulid();
  const at = now.toISOString();
  tx.run(
    `INSERT INTO users (id, name, username, email, password_hash, role, role_key, active, created_at, created_by, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?9, ?6, 1, ?7, ?8, ?7)`,
    [id, name, username, email, await hashPassword(password), role, at, tx.actor, baseRole(role)],
    { entity: 'users', entityId: id, action: 'create', after: { name, username, email, role, active: true } },
  );
  try {
    await tx.commit();
  } catch (e) {
    if (String(e).includes('UNIQUE')) throw new ApiError('conflict', REASON_TEXT.duplicate_record, 'duplicate_record', 'username');
    throw e;
  }
  return (await getUserView(db, id))!;
}

async function activeOwners(db: D1Database): Promise<number> {
  return (await db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND active = 1 AND deleted_at IS NULL`).first<{ n: number }>())!.n;
}

/** تعديل الاسم/الدور/التفعيل. تغيير الدور أو التعطيل بيقفل كل جلسات المستخدم. */
export async function updateUser(db: D1Database, tx: Tx, actorUserId: string, id: string, input: Record<string, unknown>, now: Date): Promise<UserView> {
  const before = await getUserView(db, id);
  if (!before) throw new ApiError('not_found', 'user not found');
  if (typeof input.expected_updated_at === 'string' && input.expected_updated_at !== before.updated_at) {
    throw new ApiError('conflict', 'user changed since you loaded it; reload');
  }
  const name = input.name === undefined ? before.name : checkName(input.name);
  const role = input.role === undefined ? before.role : checkRole(input.role);
  const email = input.email === undefined ? before.email : checkEmail(input.email);
  if (input.active !== undefined && typeof input.active !== 'boolean') throw new ApiError('validation', 'active must be true or false');
  const active = input.active === undefined ? before.active : input.active;
  // حساب قديم من غير إيميل: أي تعديل يستلزم تضيفه الأول — ما عدا التعطيل، لازم يفضل متاح للطوارئ (Dot على 87748b6).
  if (!email && !(input.active === false && input.name === undefined && input.role === undefined && input.email === undefined)) throw new ApiError('validation', REASON_TEXT.field_required, 'field_required', 'email');
  if (email && email !== before.email && await emailTaken(db, email, id)) throw new ApiError('conflict', REASON_TEXT.duplicate_record, 'duplicate_record', 'email'); // الاستعادة بتحتاج تطابق حساب واحد بالظبط
  if (id === actorUserId && (role !== before.role || !active)) throw new ApiError('validation', REASON_TEXT.not_permitted, 'not_permitted');
  const losesOwner = before.role === 'owner' && before.active && (role !== 'owner' || !active);
  if (losesOwner && (await activeOwners(db)) <= 1) throw new ApiError('conflict', REASON_TEXT.last_owner, 'last_owner');

  // M-06 (مراجعة PR #8): حساب مدرس مربوط بملف نشط عليه حجوزات جاية ← تعطيله أو تغيير دوره ممنوع (409 بالعدد) لحد ما
  // الحجوزات تتنقل. الطوارئ: تعليق الملف من /teachers/:id/suspend الأول (فوري)، وبعدها تعطيل الحساب هنا بيعدي.
  if (before.role === 'teacher' && before.active && (role !== 'teacher' || !active)) {
    const linked = await db.prepare('SELECT id FROM teachers WHERE user_id = ?1 AND active = 1 AND deleted_at IS NULL').bind(id).first<{ id: string }>();
    if (linked) {
      await assertNoAssignments(db, tx, linked.id, now, 'reassign them first, or suspend the teacher profile (POST /teachers/:id/suspend) for an emergency');
    }
    tx.assert('SELECT 1 WHERE COALESCE((SELECT group_concat(id) FROM teachers WHERE user_id = ?1 AND active = 1 AND deleted_at IS NULL), \'\') = ?2', [id, linked?.id ?? '']);
  }
  // S1 fix proposal: both guards run first in the same batch as the UPDATE, so a stale read cannot commit.
  tx.expect('users', id, before.updated_at);
  if (losesOwner) tx.assert("SELECT 1 WHERE (SELECT COUNT(*) FROM users WHERE role = 'owner' AND active = 1 AND deleted_at IS NULL AND id <> ?1) >= 1", [id]);
  const at = now.toISOString();
  tx.run(
    `UPDATE users SET name = ?2, role = ?8, role_key = ?3, email = ?4, active = ?5, updated_at = ?6 WHERE id = ?1 AND updated_at = ?7`,
    [id, name, role, email, active ? 1 : 0, at, before.updated_at, baseRole(role)],
    { entity: 'users', entityId: id, action: 'update', before: { name: before.name, role: before.role, email: before.email, active: before.active }, after: { name, role, email, active } },
  );
  if (role !== before.role || active !== before.active) {
    revokeAllSessions(tx, id, now);
    // Dot 36: تغيير الدور أو التعطيل/التنشيط بيلغي الأكواد المعلقة كمان — كود قديم مايعودش ينفع بعد ما الحساب يرجع.
    tx.run(CANCEL_CODES, [id, at], { entity: 'password_reset_codes', entityId: id, action: 'revoke_previous', after: { reason: role !== before.role ? 'role_changed' : 'account_state_changed' } });
  }
  // الكود بيتبعت على العنوان المسجل وقت الإرسال — لو العنوان اتغير، أي كود قديم لازم يبطل ويخرج من الطابور.
  if (email !== before.email) tx.run(CANCEL_CODES, [id, at], { entity: 'password_reset_codes', entityId: id, action: 'revoke_previous', after: { reason: 'email_changed' } });
  await tx.commit();
  const after = (await getUserView(db, id))!;
  if (after.updated_at !== at) throw new ApiError('conflict', 'user changed concurrently; reload');
  return after;
}

/* استعادة كلمة السر بكود مرة واحدة (تشديد كلود/أحمد ٢ ديسمبر — البند ١):
   - الإدارة مبتحطش كلمة سر لحد أبدًا — بتصدر كود يتسلّم للشخص نفسه (مفيش إيميل للمستخدمين)، وهو اللي بيختار كلمة سره.
   - الكود بيظهر مرة واحدة لحظة الإصدار وبيتخزن hash بس. صلاحيته ٣٠ دقيقة (افتراضي أأمن، قابل للمراجعة)، وكود واحد نشط لكل مستخدم.
   - كل إصدار بيرفع تنبيه لطابور الإدارة. الاسترداد من نفس IP/جلسة المصدر بيتعلّم وبيترفع تنبيه تاني.
   - مستخدم الـ 2FA: الكود لوحده مش كفاية — لازم كود الـ TOTP كمان. كلمة السر القديمة بتموت فورًا مع قفل كل الجلسات. */
/** إلغاء الأكواد المعلقة + سحبها من طابور الإرسال في نفس البيان. الكود الملغي ماينفعش يتبعت ولا يتسترد. */
const CANCEL_CODES = "UPDATE password_reset_codes SET revoked_at = ?2, email_status = CASE WHEN email_status = 'queued' THEN 'cancelled' ELSE email_status END WHERE user_id = ?1 AND used_at IS NULL AND revoked_at IS NULL";
const RESET_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // من غير محارف متشابهة (0/O و 1/I/L)
export const RESET_CODE_TTL_MIN = 30;
const resetCodeHash = (code: string) => sha256Hex(`password-reset:${code.trim().toUpperCase()}`);

function generateResetCode(): string {
  return randomFromAlphabet(RESET_CODE_ALPHABET, 10);
}

export interface IssuedResetCode { code: string; expires_at: string }

/** إصدار كود استعادة لمستخدم (users.manage). الكود بيرجع في الرد مرة واحدة بس ومبيتحفظش أبدًا بصيغة مقروءة. */
export async function issueResetCode(db: D1Database, tx: Tx, issuerId: string, issuerSessionId: string | null, req: Request, id: string, now: Date): Promise<IssuedResetCode> {
  if (!(await getUserView(db, id))) throw new ApiError('not_found', 'user not found');
  const at = now.toISOString(), codeId = ulid(), code = generateResetCode(), expiresAt = new Date(now.getTime() + RESET_CODE_TTL_MIN * 60_000).toISOString();
  tx.run(CANCEL_CODES, [id, at], {
    entity: 'password_reset_codes', entityId: id, action: 'revoke_previous',
  });
  tx.run(
    `INSERT INTO password_reset_codes (id, user_id, code_hash, issued_by, issuer_session_id, issuer_ip_hash, created_at, expires_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
    [codeId, id, await resetCodeHash(code), issuerId, issuerSessionId, await sha256Hex(`reset-ip:${req.headers.get('CF-Connecting-IP') ?? 'unknown'}`), at, expiresAt],
    { entity: 'password_reset_codes', entityId: codeId, action: 'issue', after: { user_id: id, issued_by: issuerId, expires_at: expiresAt } },
  );
  // تنبيه لطابور الإدارة مع كل كود بيتصدر: الحدث بيتكتب في نفس الـ batch، فمفيش إصدار بيعدي من غير تنبيه.
  // جدول tasks ملك وحدة tasks — التنبيه نفسه بيتعمل في handler الحدث (dedupe على معرف الكود).
  tx.emit('auth.resetCodeIssued', { codeId, userId: id, issuedBy: issuerId });
  await tx.commit();
  return { code, expires_at: expiresAt };
}

/** استرداد الكود: الشخص نفسه بيختار كلمة سر جديدة. عام (public_guarded) بنفس rate limit الدخول. */
export async function redeemResetCode(db: D1Database, tx: Tx, env: Env, req: Request, input: Record<string, unknown>, now: Date) {
  const username = typeof input.username === 'string' ? input.username.trim().toLowerCase() : '';
  const keys = [await usernameKey(username || 'unknown'), await ipKey(req)];
  await assertNotLocked(db, keys, now);
  const fail = async (reason: string): Promise<never> => { recordFailure(tx, keys, now, reason); await tx.commit(); throw new ApiError('validation', 'الكود غير صالح أو منتهي.'); };
  const user = username ? await db.prepare(`SELECT * FROM users WHERE username = ?1 AND deleted_at IS NULL AND active = 1`).bind(username).first<UserRow>() : null;
  if (!user) return fail('bad_reset_code');
  const row = await db
    // Dot 36: الكود لازم يكون اتسلّم فعلًا. قبل كده كان بياخد الأحدث غير المستخدم حتى لو لسه في الطابور أو فشل إرساله،
    // فكود جديد معلق كان بيحجب كود قديم سليم. الأكواد اليدوية (email_status فاضي) مقبولة زي ما هي.
    .prepare(`SELECT * FROM password_reset_codes WHERE user_id = ?1 AND used_at IS NULL AND revoked_at IS NULL AND (email_status IS NULL OR email_status = 'sent') ORDER BY created_at DESC LIMIT 1`)
    .bind(user.id)
    .first<{ id: string; code_hash: string; issued_by: string; issuer_session_id: string | null; issuer_ip_hash: string | null; expires_at: string }>();
  if (!row || row.expires_at <= now.toISOString()) return fail('bad_reset_code');
  if (typeof input.code !== 'string' || (await resetCodeHash(input.code)) !== row.code_hash) return fail('bad_reset_code');
  // مستخدم الـ 2FA: الكود لوحده مش كفاية أبدًا
  if (user.totp_secret_enc) {
    const secret = await decryptSecret(user.totp_secret_enc, env.TOTP_ENC_KEY, user.id);
    const step = await verifyTotp(secret, typeof input.totp === 'string' ? input.totp : '', now, user.totp_last_step);
    if (step === null) return fail('bad_reset_totp');
    tx.run(`UPDATE users SET totp_last_step = ?2 WHERE id = ?1`, [user.id, step], { entity: 'users', entityId: user.id, action: 'totp_step' });
  }
  // علّم الاسترداد من نفس IP المصدر (أو نفس جلسته لو وصلت) — تنبيه منفصل
  const requesterIpHash = await sha256Hex(`reset-ip:${req.headers.get('CF-Connecting-IP') ?? 'unknown'}`);
  const flagged = requesterIpHash === row.issuer_ip_hash;
  const password = checkPassword(input.password);
  // ممنوع كودين يتستهلكوا في نفس اللحظة: اتأكد إن الكود لسه غير مستخدم جوه نفس الـ batch
  tx.assert('SELECT 1 FROM password_reset_codes WHERE id = ?1 AND used_at IS NULL AND revoked_at IS NULL', [row.id]);
  // ولا تغيير كلمة سر متزامن يكتب فوق الاسترداد ولا العكس (نفس ضمان changeOwnPassword): الـ hash اللي قريناه لسه هو الحالي.
  tx.assert('SELECT 1 FROM users WHERE id = ?1 AND password_hash = ?2 AND deleted_at IS NULL', [user.id, user.password_hash]);
  const at = now.toISOString();
  tx.run(`UPDATE password_reset_codes SET used_at = ?2, flagged_redeem = ?3 WHERE id = ?1`, [row.id, at, flagged ? 1 : 0], {
    entity: 'password_reset_codes', entityId: row.id, action: 'redeem', after: { flagged },
  });
  tx.run(`UPDATE users SET password_hash = ?2, updated_at = ?3 WHERE id = ?1`, [user.id, await hashPassword(password), at], {
    entity: 'users', entityId: user.id, action: 'password_reset_redeem',
  });
  revokeAllSessions(tx, user.id, now); // كلمة السر القديمة بتموت فورًا مع كل الجلسات
  if (flagged) tx.emit('auth.resetCodeFlagged', { codeId: row.id, userId: user.id, issuedBy: row.issued_by });
  await tx.commit();
}

/** موبايل ضاع: يمسح الـ 2FA. المالك/الإدارة هيتطلب منهم تفعيل جديد أول دخول. */
export async function resetTwoFactor(db: D1Database, tx: Tx, id: string, now: Date) {
  if (!(await getUserView(db, id))) throw new ApiError('not_found', 'user not found');
  tx.run(
    `UPDATE users SET totp_secret_enc = NULL, totp_pending_enc = NULL, totp_last_step = NULL, updated_at = ?2 WHERE id = ?1`,
    [id, now.toISOString()],
    { entity: 'users', entityId: id, action: 'totp_reset', after: { totp_enabled: false } },
  );
  revokeAllSessions(tx, id, now);
  await tx.commit();
}

/**
 * «حسابي»: تغيير كلمة السر بالقديمة. باقي الجلسات بتتقفل.
 * عليها نفس rate limit الدخول (مراجعة PR #3 نقطة ١): جلسة مسروقة متقدرش تخمّن كلمة السر بلا حد.
 */
export async function changeOwnPassword(db: D1Database, tx: Tx, req: Request, userId: string, sessionId: string | null, input: Record<string, unknown>, now: Date) {
  const row = await db.prepare('SELECT * FROM users WHERE id = ?1 AND deleted_at IS NULL').bind(userId).first<UserRow>();
  if (!row) throw new ApiError('unauthorized', 'login required');
  const keys = [await usernameKey(row.username), await ipKey(req)];
  await assertNotLocked(db, keys, now);
  if (typeof input.current !== 'string' || !(await verifyPassword(input.current, row.password_hash))) {
    recordFailure(tx, keys, now, 'bad_current_password');
    await tx.commit();
    throw new ApiError('validation', REASON_TEXT.wrong_password, 'wrong_password', 'current_password');
  }
  const next = checkPassword(input.next);
  // t22 audit: commit only if the hash we verified is still current, so an in-flight change can't overwrite a concurrent owner reset.
  tx.assert('SELECT 1 FROM users WHERE id = ?1 AND password_hash = ?2 AND deleted_at IS NULL', [userId, row.password_hash]);
  tx.run(`UPDATE users SET password_hash = ?2, updated_at = ?3 WHERE id = ?1`, [userId, await hashPassword(next), now.toISOString()], {
    entity: 'users',
    entityId: userId,
    action: 'password_change',
  });
  revokeAllSessions(tx, userId, now, sessionId);
  // Dot 36: كلمة سر اتغيرت ← أي كود استعادة معلق بيسقط، وإلا كود قديم يفتح الحساب تاني.
  tx.run(CANCEL_CODES, [userId, now.toISOString()], { entity: 'password_reset_codes', entityId: userId, action: 'revoke_previous', after: { reason: 'password_changed' } });
  await tx.commit();
}

// ===== «نسيت كلمة السر» — الكود بيتبعت على إيميل الموظف (تعليمات أحمد ٣ ديسمبر) =====
export const PASSWORD_RESET_EMAIL_JOB = 'auth.passwordResetEmail';
const RESET_REQUEST_COOLDOWN_MS = 10 * 60_000;

/** طلب عام. بقرار أحمد ٣ ديسمبر (رِلي المنسق 1:37): الرد بيقول registered صراحة — التنبيه الصريح مطلوب على الستيدج رغم إنه بيكشف التسجيل. */
export interface ResetRequestResult { status: 'sent' | 'cooldown' | 'not_found'; sendIssue: boolean }

export async function requestPasswordReset(db: D1Database, tx: Tx, req: Request, input: Record<string, unknown>, now: Date): Promise<ResetRequestResult> {
  if (Object.keys(input).some((k) => k !== 'email')) throw new ApiError('validation', 'unexpected fields');
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  if (!USER_EMAIL_RE.test(email) || email.length > 120) throw new ApiError('validation', REASON_TEXT.field_invalid_format, 'field_invalid_format', 'email'); // خطأ صيغة بس — مش كشف تسجيل
  // رِلي المنسق 2:20:45 (Dot round55): الرد الصريح بيكشف وجود حساب لأي حد بيضرب الـ API، فكل طلب بيتحسب على الـ IP — ٥ في ٥ دقايق ← قفل ٥ دقايق (مفتاح منفصل عن قفل الدخول).
  const resetKey = await resetIpKey(req);
  await assertNotLocked(db, [resetKey], now);
  recordFailure(tx, [resetKey], now, 'password_reset_request');
  const at = now.toISOString();
  const users = (await db.prepare('SELECT id, role FROM users WHERE lower(trim(email)) = ?1 AND active = 1 AND deleted_at IS NULL LIMIT 2').bind(email).all<{ id: string; role: Role }>()).results;
  if (users.length === 1) {
    const u = users[0]!;
    const cutoff = new Date(now.getTime() - RESET_REQUEST_COOLDOWN_MS).toISOString();
    const recent = await db.prepare("SELECT 1 AS x FROM password_reset_codes WHERE user_id = ?1 AND email_status IN ('queued','sent') AND created_at > ?2")
      .bind(u.id, cutoff).first();
    if (!recent) {
      // رِلي المنسق 2:20:45 (Dot round55): لو آخر محاولة إرسال قبل كده فشلت، الواجهة متوعدش بالوصول — بتقول إن الإرسال فيه مشكلة.
      const last = await db.prepare('SELECT email_status AS s FROM password_reset_codes WHERE user_id = ?1 ORDER BY created_at DESC, id DESC LIMIT 1').bind(u.id).first<{ s: string | null }>();
      const sendIssue = last?.s === 'failed';
      const codeId = ulid(), expiresAt = new Date(now.getTime() + RESET_CODE_TTL_MIN * 60_000).toISOString();
      // فحص الانتظار ذري مع الكتابة: طلبان متزامران ← واحد بس اللي بيكتب (Dot على 87748b6). والأكواد السابقة مش بتتلغي غير بعد ما كود جديد يتسلّم فعلًا (في الـ job).
      tx.assert("SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM password_reset_codes WHERE user_id = ?1 AND email_status IN ('queued','sent') AND created_at > ?2)", [u.id, cutoff]);
      // الكود نفسه بيتولد جوه الـ job وقت الإرسال؛ هنا hash عشوائي محدش يعرفه — مفيش كود بنص صريح في القاعدة أبدًا.
      tx.run(
        `INSERT INTO password_reset_codes (id, user_id, code_hash, issued_by, issuer_session_id, issuer_ip_hash, created_at, expires_at, email_status, original_address, permission_snapshot)
         VALUES (?1, ?2, ?3, ?4, NULL, ?5, ?6, ?7, 'queued', ?8, ?9)`,
        [codeId, u.id, await resetCodeHash(ulid()), u.id, await sha256Hex(`reset-ip:${req.headers.get('CF-Connecting-IP') ?? 'unknown'}`), at, expiresAt,
          // Dot 36: لقطة وقت الطابور — العنوان اللي الكود هيتوجّه له والصلاحيات اللي كانت للحساب ساعتها. تدقيق بس، مفيش قراءة ليها في مسار الإرسال.
          email, JSON.stringify({ role: u.role, permissions: ROLE_GRANTS[u.role] })],
        { entity: 'password_reset_codes', entityId: codeId, action: 'issue', after: { user_id: u.id, issued_by: u.id, self_service: true, expires_at: expiresAt } },
      );
      tx.enqueueJob(PASSWORD_RESET_EMAIL_JOB, {});
      tx.emit('auth.resetCodeIssued', { codeId, userId: u.id, issuedBy: u.id });
      try {
        await tx.commit();
      } catch (e) {
        if (e instanceof ApiError && e.code === 'conflict') return { status: 'cooldown', sendIssue: false }; // طلب تاني كسب السباق
        throw e;
      }
      return { status: 'sent', sendIssue };
    }
    await tx.commit();
    return { status: 'cooldown', sendIssue: false }; // فيه كود حديث في الطابور/اتبعت — لسه صالح
  }
  await tx.commit();
  return { status: 'not_found', sendIssue: false }; // مفيش حساب نشط بالإيميل ده (أو أكتر من واحد — حالة شاذة بنعاملها كأنها مش موجودة)
}

/** job: يبعت أكواد الاستعادة المستنية على إيميلات الموظفين. حارس قائمة سماح staging جوه gmailSender نفسه — بيتحقق من العنوان النهائي لحظة الإرسال. */
export async function runSendPasswordReset(_job: JobRecord, ctx: HandlerCtx): Promise<JobBatchResult> {
  const { env, tx, now } = ctx, db = env.DB, at = now.toISOString();
  // Dot 36: إعادة فحص وقت الإرسال — صف اتلغى بعد ما اتقرأ مايتنفعش يتبعت، والفحص بيتكرر جوه الـ batch كمان.
  const rows = (await db.prepare("SELECT id, user_id, expires_at FROM password_reset_codes WHERE email_status = 'queued' AND revoked_at IS NULL AND used_at IS NULL ORDER BY created_at LIMIT 10").all<{ id: string; user_id: string; expires_at: string }>()).results;
  if (!rows.length) return { cursor: null, done: true, processed: 0 };
  const mark = (id: string, status: 'sent' | 'failed', error: string | null) =>
    tx.run(`UPDATE password_reset_codes SET email_status = ?2, email_error = ?3, email_sent_at = CASE WHEN ?2 = 'sent' THEN ?4 ELSE email_sent_at END WHERE id = ?1 AND email_status = 'queued'`,
      [id, status, error, at], { entity: 'password_reset_codes', entityId: id, action: status === 'sent' ? 'email_send' : 'email_failed', after: { email_status: status, error } });
  const sender = await gmailSender(env), origin = await siteOrigin(db);
  for (const r of rows) {
    if (r.expires_at <= at) { mark(r.id, 'failed', 'expired'); continue; }
    const u = await db.prepare('SELECT username, email, active, deleted_at FROM users WHERE id = ?1').bind(r.user_id)
      .first<{ username: string; email: string | null; active: number; deleted_at: string | null }>();
    const to = u?.email?.trim().toLowerCase() ?? '';
    if (!u || !u.active || u.deleted_at || !USER_EMAIL_RE.test(to)) { mark(r.id, 'failed', 'no_email'); continue; }
    if (!sender || !origin) { mark(r.id, 'failed', 'not_configured'); continue; }
    const code = generateResetCode();
    // الكود بيتخزن hash بس في نفس الـ batch اللي بيتبعت فيه — نفس ضمان إصدار المالك.
    tx.assert("SELECT 1 FROM password_reset_codes WHERE id = ?1 AND email_status = 'queued' AND revoked_at IS NULL AND used_at IS NULL", [r.id]);
    tx.run('UPDATE password_reset_codes SET code_hash = ?2 WHERE id = ?1', [r.id, await resetCodeHash(code)], { entity: 'password_reset_codes', entityId: r.id, action: 'email_code' });
    const link = origin + '/#reset?u=' + encodeURIComponent(u.username) + '&c=' + code;
    try {
      await sender.client.send({ fromAddress: sender.fromAddress, fromName: sender.fromName, to, subject: 'كود استعادة كلمة السر — أكاديمية وحي', text: `أهلاً،\n\nطلبت استعادة كلمة السر لحسابك في نظام أكاديمية وحي.\n\nاسم المستخدم: ${u.username}\nكود الاستعادة: ${code}\nولينك جاهز يعبي البيانات: ${link}\n\nالكود صالح ٣٠ دقيقة وبيشتغل مرة واحدة، ولو حسابك عليه تحقق بخطوتين هيتطلب بعد الكود.\nلو أنت ما طلبتش كده تجاهل الإيميل — كلمة سرك مش هتتغير.` });
      mark(r.id, 'sent', null);
      // التسليم اتأكد — الأكواد الأقدم (اليدوية والإيميلية) بتتلغي دلوقتي بس، مش قبل الإرسال (Dot: ممنوع إلغاء كود شغال قبل ما البديل يوصل).
      tx.run('UPDATE password_reset_codes SET revoked_at = ?2 WHERE user_id = ?1 AND id <> ?3 AND used_at IS NULL AND revoked_at IS NULL', [r.user_id, at, r.id],
        { entity: 'password_reset_codes', entityId: r.user_id, action: 'revoke_previous', after: { reason: 'delivered_newer' } });
    } catch (e) {
      if (e instanceof GmailError && e.code === 'recipient_not_allowed') mark(r.id, 'failed', 'staging_recipient_not_allowed'); // منع نهائي بسبب واضح — بلا إعادة محاولة وبلا تسجيل sent
      else mark(r.id, 'failed', e instanceof GmailError ? e.code.slice(0, 120) : 'send_failed');
    }
  }
  return { cursor: null, done: rows.length < 10, processed: rows.length };
}
