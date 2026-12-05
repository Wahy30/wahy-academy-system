// الدخول + 2FA + الجلسات + rate limit (CLAUDE.md §١١ «الدخول»). جزء من service وحدة core.
// ممنوع log لأي كلمة سر أو كود أو توكن أو سر TOTP — ولا في audit_log.
import { REASON_TEXT } from '../../shared/reason-text';
import type { Context } from 'hono';
import { ApiError, SESSION_COOKIE, SERVICE_TOKEN_SCHEME, type Principal } from '../../contracts/api';
import type { AppEnv, RouteGuard, Tx } from '../../contracts/module';
import { isPermission, scopeFor, type Permission } from '../../contracts/permissions';
import type { Role } from '../../contracts/types';
import type { Env } from '../../worker/env';
import { DUMMY_PASSWORD_HASH, decryptSecret, encryptSecret, randomBytes, randomToken, sha256Hex, verifyPassword } from '../../shared/crypto';
import { base32Encode, otpauthUri, verifyTotp } from '../../shared/totp';
import { ulid } from '../../shared/ulid';
import { readJsonObject } from '../../shared/body';
import { TEACHER_LOGIN_ALLOWED_SQL, TEACHER_SESSION_VALID_SQL } from '../teachers/queries';

/** 2FA إجباري للأدوار دي (CLAUDE.md §١١). اختياري للباقي. */
export const MFA_REQUIRED_ROLES: readonly Role[] = ['owner', 'admin', 'accountant']; // المحاسب بيمسك فلوس، فبيدخل بنفس تشديد الإدارة

/**
 * استثناء مؤقت (قرار الإدارة 5 ديسمبر 2026): حساب فحص المحاسب qa_acct1 على الستيدج بس بيدخل من غير تحقق بخطوتين،
 * عشان الفحص يركّز على القوائم والصلاحيات. مربوط باسم المستخدم وببيئة staging تحديدًا، ومش بيلغي القاعدة لحساب تاني.
 * **قبل أي نشر للإنتاج: الحساب qa_acct1 يتشال خالص والاستثناء ده يتشال معاه** (بند في docs/WAHY-MASTER-PLAN.md).
 */
export const MFA_STAGING_EXEMPT_USERNAMES: readonly string[] = ['qa_acct1'];
const mfaStagingExempt = (username: string | null | undefined, appEnv: string | undefined) =>
  appEnv === 'staging' && !!username && MFA_STAGING_EXEMPT_USERNAMES.includes(username);
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
/** جلسة نص الطريق (مستني كود 2FA أو تفعيله). */
export const PARTIAL_SESSION_TTL_MS = 10 * 60 * 1000;
/** rate limit: ٥ محاولات غلط خلال ٥ دقايق ← قفل ٥ دقايق (لليوزر وللـ IP كل واحد لوحده). قرار أحمد ٢٨ نوفمبر. */
export const RATE_LIMIT = { maxFails: 5, windowMs: 5 * 60 * 1000, lockMs: 5 * 60 * 1000 } as const;

export type SessionStage = 'mfa_pending' | 'mfa_enroll' | 'full';

export interface UserRow {
  id: string;
  name: string;
  username: string;
  password_hash: string;
  role: Role;
  /** migration 0156: الدور المالي الحقيقي (المحاسب) — لو موجود بيكسب على role القديم. */
  role_key?: Role | null;
  totp_secret_enc: string | null;
  totp_pending_enc: string | null;
  totp_last_step: number | null;
  /** migration 0009: بيزيد مع أي إلغاء جلسات. */
  auth_version: number;
  active: number;
  updated_at: string;
}

interface SessionRow {
  id: string;
  user_id: string;
  stage: SessionStage;
  expires_at: string;
  auth_version: number;
}

// ---------- الكوكي ----------
export function readCookie(req: Request, name: string): string | null {
  const raw = req.headers.get('Cookie');
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim() || null;
  }
  return null;
}

/** `__Host-` + HttpOnly + Secure + SameSite=Lax + Path=/ (src/contracts/api.ts). */
export function sessionCookie(token: string, maxAgeMs: number): string {
  return `${SESSION_COOKIE.name}=${token}; Path=${SESSION_COOKIE.path}; Max-Age=${Math.floor(maxAgeMs / 1000)}; HttpOnly; Secure; SameSite=${SESSION_COOKIE.sameSite}`;
}
export const clearSessionCookie = () => `${SESSION_COOKIE.name}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=${SESSION_COOKIE.sameSite}`;

/**
 * افتراض: على Cloudflare الهيدر ده موجود دايمًا. لو اختفى (مثلًا تشغيل محلي من غير proxy)
 * كل الطلبات بتتشارك مفتاح «unknown» وبتتقفل مع بعض — مقبول (مراجعة PR #3 نقطة ٦).
 */
const clientIp = (req: Request) => req.headers.get('CF-Connecting-IP') ?? 'unknown';

// ---------- مين بيكلم الـ API ----------
/** الجلسة (كوكي) أو service token (Bearer). جلسة مش full أو مالك/إدارة من غير 2FA = محدش داخل. */
export async function resolvePrincipal(req: Request, env: Env): Promise<Principal | null> {
  const now = new Date().toISOString();
  const authz = req.headers.get('Authorization');
  if (authz !== null) {
    if (!authz.startsWith(`${SERVICE_TOKEN_SCHEME} `)) return null;
    const row = await env.DB.prepare(
      `SELECT id, scopes FROM api_tokens WHERE token_hash = ?1 AND active = 1 AND deleted_at IS NULL`,
    )
      .bind(await sha256Hex(authz.slice(SERVICE_TOKEN_SCHEME.length + 1).trim()))
      .first<{ id: string; scopes: string }>();
    if (!row) return null;
    let scopes: unknown = [];
    try {
      scopes = JSON.parse(row.scopes);
    } catch {
      /* scopes بايظة = مفيش صلاحيات */
    }
    return { kind: 'service', tokenId: row.id, scopes: (Array.isArray(scopes) ? scopes : []).filter(isPermission) as Permission[] };
  }
  const token = readCookie(req, SESSION_COOKIE.name);
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT u.id AS user_id, u.username AS username, COALESCE(u.role_key,u.role) AS role, s.mfa_at AS mfa_at
       FROM user_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?1 AND s.stage = 'full' AND s.deleted_at IS NULL AND s.expires_at > ?2
        AND u.active = 1 AND u.deleted_at IS NULL AND s.auth_version = u.auth_version AND ${TEACHER_LOGIN_ALLOWED_SQL}
        AND ${TEACHER_SESSION_VALID_SQL}`,
  )
    .bind(await sha256Hex(token), now)
    .first<{ user_id: string; username: string; role: Role; mfa_at: string | null }>();
  if (!row) return null;
  if (MFA_REQUIRED_ROLES.includes(row.role) && !row.mfa_at && !mfaStagingExempt(row.username, env.APP_ENV)) return null; // دفاع إضافي
  return { kind: 'user', userId: row.user_id, role: row.role };
}

// ---------- rate limit ----------
const keyHash = (k: string) => sha256Hex(`login:${k}`);
export const usernameKey = (username: string) => keyHash(`u:${username.trim().toLowerCase()}`);
export const ipKey = (req: Request) => keyHash(`ip:${clientIp(req)}`);
/** مفتاح منفصل لطلبات «نسيت كلمة السر» (رِلي المنسق 2:20:45 — Dot round55): العداد بتاعها مايقفلش الدخول ولا العكس. */
export const resetIpKey = (req: Request) => keyHash(`reset-ip:${clientIp(req)}`);
/** مفتاح منفصل لفتح روابط بوابة الأهل (مراجعة 4 Dec 2026، نقطة ٥): محاولات الرابط البايظ متقفلش الدخول ولا العكس. */
export const portalVerifyIpKey = (req: Request) => keyHash(`portal-verify-ip:${clientIp(req)}`);

export async function assertNotLocked(db: D1Database, keys: string[], now: Date) {
  const marks = keys.map((_, i) => `?${i + 2}`).join(',');
  const hit = await db
    .prepare(`SELECT 1 AS x FROM login_attempts WHERE locked_until > ?1 AND key_hash IN (${marks}) LIMIT 1`)
    .bind(now.toISOString(), ...keys)
    .first();
  if (hit) throw new ApiError('rate_limited', 'too many failed attempts, try again later');
}

/**
 * محاولة غلط: العداد +١ لكل مفتاح، ولو وصل ٥ جوه الفترة يتقفل. ذري في SQL.
 * حد معروف (مراجعة PR #3 نقطة ٤): فحص القفل (الـ guard) بيحصل قبل التحقق من كلمة السر،
 * فدفعة طلبات متوازية جدًا ممكن تعدّي أكتر من ٥ تخمينات قبل ما العداد يلحق. القفل بيتطبق بعدها على طول.
 * وقفل اليوزر معناه إن أي حد يقدر يقفل حساب ٥ دقايق بـ ٥ محاولات غلط (قرار أحمد ٢٨ نوفمبر: ٥ محاولات في ٥ دقايق) — tradeoff موثق في DEPLOY.md.
 */
export function recordFailure(tx: Tx, keys: string[], now: Date, reason: string) {
  const at = now.toISOString();
  const windowStart = new Date(now.getTime() - RATE_LIMIT.windowMs).toISOString();
  const lockUntil = new Date(now.getTime() + RATE_LIMIT.lockMs).toISOString();
  for (const k of keys) {
    tx.run(
      `INSERT INTO login_attempts (id, key_hash, fail_count, first_fail_at, locked_until, created_at, created_by, updated_at)
       VALUES (?1, ?2, 1, ?3, CASE WHEN ?5 <= 1 THEN ?6 END, ?3, ?7, ?3)
       ON CONFLICT (key_hash) DO UPDATE SET
         fail_count    = CASE WHEN first_fail_at <= ?4 THEN 1 ELSE fail_count + 1 END,
         locked_until  = CASE WHEN first_fail_at > ?4 AND fail_count + 1 >= ?5 THEN ?6 ELSE locked_until END,
         first_fail_at = CASE WHEN first_fail_at <= ?4 THEN ?3 ELSE first_fail_at END,
         updated_at    = ?3`,
      [ulid(), k, at, windowStart, RATE_LIMIT.maxFails, lockUntil, tx.actor],
      { entity: 'login_attempts', entityId: k.slice(0, 16), action: 'login_failed', after: { reason } },
    );
  }
}

function clearFailures(tx: Tx, key: string, now: Date) {
  tx.run(
    `UPDATE login_attempts SET fail_count = 0, locked_until = NULL, updated_at = ?2 WHERE key_hash = ?1 AND fail_count > 0`,
    [key, now.toISOString()],
    { entity: 'login_attempts', entityId: key.slice(0, 16), action: 'reset' },
  );
}

async function findSession(db: D1Database, req: Request, stages: SessionStage[], now: Date): Promise<SessionRow | null> {
  const token = readCookie(req, SESSION_COOKIE.name);
  if (!token) return null;
  const s = await db
    .prepare(
      `SELECT s.id, s.user_id, s.stage, s.expires_at, s.auth_version FROM user_sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ?1 AND s.deleted_at IS NULL AND s.expires_at > ?2 AND s.auth_version = u.auth_version
          AND ${TEACHER_LOGIN_ALLOWED_SQL} AND ${TEACHER_SESSION_VALID_SQL}`,
    )
    .bind(await sha256Hex(token), now.toISOString())
    .first<SessionRow>();
  return s && stages.includes(s.stage) ? s : null;
}

const getUser = (db: D1Database, id: string) =>
  db.prepare(`SELECT * FROM users WHERE id = ?1 AND deleted_at IS NULL AND active = 1`).bind(id).first<UserRow>();

/** المستخدم بتاع الجلسة — بس لو auth_version لسه زي الجلسة (reset بين قراءة الجلسة وقراءة المستخدم ← null). */
async function sessionUser(db: D1Database, s: SessionRow): Promise<UserRow | null> {
  const u = await getUser(db, s.user_id);
  return u && u.auth_version === s.auth_version ? u : null;
}

/**
 * guard الـ public_guarded `login_rate_limit`: بيرفض (429) لو الـ IP أو اليوزر مقفول — قبل أي تحقق من كلمة سر أو كود.
 * اليوزر: من الـ body في /auth/login، ومن جلسة نص الطريق في routes الـ 2FA.
 */
export const loginRateLimitGuard: RouteGuard = async (c) => {
  const now = new Date();
  const keys = [await ipKey(c.req.raw)];
  if (c.req.path.endsWith('/auth/login')) {
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    // The handler must reject invalid JSON; keep the IP lock check even if no username can be read.
    const body = await readJsonObject(c.req.raw).catch(e=>{if(e instanceof ApiError&&e.code==='validation')return {} as Record<string,unknown>;throw e;});
    if (typeof body.username === 'string') keys.push(await usernameKey(body.username));
  } else {
    const s = await findSession(c.env.DB, c.req.raw, ['mfa_pending', 'mfa_enroll', 'full'], now);
    if (s) {
      const u = await c.env.DB.prepare('SELECT username FROM users WHERE id = ?1').bind(s.user_id).first<{ username: string }>();
      if (u) keys.push(await usernameKey(u.username));
    }
  }
  await assertNotLocked(c.env.DB, keys, now);
};

// ---------- الجلسات ----------
/** authVersion = users.auth_version اللي اتقرت وقت التحقق. لو اتغير قبل الـ commit ← trigger 0009 بيرفض الـ batch (auth_changed). */
async function createSession(tx: Tx, req: Request, userId: string, authVersion: number, stage: SessionStage, mfaAt: string | null, now: Date) {
  const token = randomToken();
  const id = ulid();
  const at = now.toISOString();
  const ttl = stage === 'full' ? SESSION_TTL_MS : PARTIAL_SESSION_TTL_MS;
  const expiresAt = new Date(now.getTime() + ttl).toISOString();
  tx.run(
    `INSERT INTO user_sessions (id, user_id, token_hash, stage, mfa_at, expires_at, ip, user_agent, created_at, created_by, updated_at, auth_version)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?9, ?11)`,
    [id, userId, await sha256Hex(token), stage, mfaAt, expiresAt, await sha256Hex(clientIp(req)), (req.headers.get('User-Agent') ?? '').slice(0, 200), at, tx.actor, authVersion],
    { entity: 'user_sessions', entityId: id, action: 'create', after: { user_id: userId, stage, expires_at: expiresAt } },
  );
  return { token, ttl, stage };
}

function endSession(tx: Tx, sessionId: string, now: Date, action = 'revoke') {
  const at = now.toISOString();
  tx.run(`UPDATE user_sessions SET deleted_at = ?2, updated_at = ?2 WHERE id = ?1 AND deleted_at IS NULL`, [sessionId, at], {
    entity: 'user_sessions',
    entityId: sessionId,
    action,
  });
}

/**
 * إلغاء كل جلسات مستخدم (تعطيل، تغيير دور، كلمة سر جديدة، إعادة ضبط 2FA).
 * + auth_version بيزيد (0009): أي دخول شغال في نفس اللحظة ميقدرش يكمّل بجلسة. الجلسة المستثناة بتاخد الـ version الجديد.
 */
export function revokeAllSessions(tx: Pick<Tx, 'run'>, userId: string, now: Date, exceptSessionId: string | null = null) {
  const at = now.toISOString();
  tx.run(`UPDATE users SET auth_version = auth_version + 1 WHERE id = ?1`, [userId], {
    entity: 'users',
    entityId: userId,
    action: 'auth_version_bump',
  });
  if (exceptSessionId) {
    tx.run(
      `UPDATE user_sessions SET auth_version = (SELECT auth_version FROM users WHERE id = ?2), updated_at = ?3 WHERE id = ?1`,
      [exceptSessionId, userId, at],
      { entity: 'user_sessions', entityId: exceptSessionId, action: 'auth_version_keep' },
    );
  }
  tx.run(
    `UPDATE user_sessions SET deleted_at = ?2, updated_at = ?2 WHERE user_id = ?1 AND deleted_at IS NULL AND id IS NOT ?3`,
    [userId, at, exceptSessionId],
    { entity: 'user_sessions', entityId: userId, action: 'revoke_all' },
  );
}

const needsMfa = (u: Pick<UserRow, 'role' | 'totp_secret_enc' | 'username'>, appEnv: string | undefined) =>
  !mfaStagingExempt(u.username, appEnv) && (MFA_REQUIRED_ROLES.includes(u.role) || u.totp_secret_enc !== null);

export type LoginResult = { token: string; ttl: number; stage: SessionStage };

// ---------- الخطوة ١: يوزر + كلمة سر ----------
export async function login(c: Context<AppEnv>, input: Record<string, unknown>, now: Date): Promise<LoginResult> {
  const db = c.env.DB;
  const tx = c.var.tx;
  const username = typeof input.username === 'string' ? input.username.trim() : '';
  const password = typeof input.password === 'string' ? input.password : '';
  if (!username || !password || username.length > 100 || password.length > 200) throw new ApiError('validation', 'username and password required');

  const user = await db.prepare(`SELECT * FROM users WHERE username = ?1 AND deleted_at IS NULL`).bind(username).first<UserRow>();
  // نفس الوقت ونفس الرسالة سواء اليوزر موجود ولا لأ.
  const ok = await verifyPassword(password, user?.password_hash ?? DUMMY_PASSWORD_HASH);
  const uKey = await usernameKey(username);
  // H-03: مدرس ملفه متعلق ← نفس رد «بيانات غلط» (مبنقولش السبب).
  const allowed = user && ok && user.active === 1
    ? !!(await db.prepare(`SELECT 1 FROM users u WHERE u.id = ?1 AND ${TEACHER_LOGIN_ALLOWED_SQL}`).bind(user.id).first())
    : false;
  if (!user || !ok || user.active !== 1 || !allowed) {
    recordFailure(tx, [uKey, await ipKey(c.req.raw)], now, 'bad_credentials');
    await tx.commit();
    throw new ApiError('unauthorized', 'invalid username or password');
  }
  // migration 0156: الدور الفعلي من role_key (سقوط آمن على role القديم) — من غيره المحاسب كان بيدخل بصلاحيات «التنسيق» ومن غير إلزام التحقق.
  const effective: UserRow = { ...user, role: (user.role_key ?? user.role) as Role };
  // المالك والإدارة والمحاسب: لو الـ 2FA مش ممكن يتعمل (المفتاح مش متظبط) ← نقفل بدل ما نعدّي من غيره.
  if (needsMfa(effective, c.env.APP_ENV) && !c.env.TOTP_ENC_KEY) throw new ApiError('internal', '2FA is not configured on the server');

  if (!needsMfa(effective, c.env.APP_ENV)) clearFailures(tx, uKey, now); // مستخدم الـ 2FA بيتصفّر عدّاده بعد نجاح الكود بس (تدقيق خارجي ١١)
  const stage: SessionStage = !needsMfa(effective, c.env.APP_ENV) ? 'full' : user.totp_secret_enc ? 'mfa_pending' : 'mfa_enroll';
  const session = await createSession(tx, c.req.raw, user.id, user.auth_version, stage, null, now);
  if (stage === 'full') markLogin(tx, user.id, now);
  await commitAuth(tx);
  return session;
}

function markLogin(tx: Tx, userId: string, now: Date) {
  const at = now.toISOString();
  tx.run(`UPDATE users SET last_login_at = ?2 WHERE id = ?1`, [userId, at], { entity: 'users', entityId: userId, action: 'login', after: { last_login_at: at } });
}

async function failCode(c: Context<AppEnv>, user: UserRow, now: Date, reason: string): Promise<never> {
  recordFailure(c.var.tx, [await usernameKey(user.username), await ipKey(c.req.raw)], now, reason);
  await c.var.tx.commit();
  throw new ApiError('unauthorized', 'invalid code');
}

/** الدخول اتلغى/اتغير (reset، تعطيل، تغيير دور) أثناء الطلب ← trigger 0009 رفض الجلسة. */
const isAuthChanged = (e: unknown) => String((e as Error)?.message ?? e).includes('auth_changed');
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Shared mapping for the live-session assertion in MFA completion and logout.
const isSessionFenceFailure = (e: unknown) => e instanceof ApiError && e.code === 'conflict' && e.message === 'record changed since you loaded it; reload';

async function commitAuth(tx: Tx, sessionFenced = false) {
  try {
    await tx.commit();
  } catch (e) {
    if (isAuthChanged(e) || (sessionFenced && isSessionFenceFailure(e))) throw new ApiError('unauthorized', 'login again');
    throw e;
  }
}

/**
 * commit لخطوة TOTP. لو طلب تاني بنفس الكود سبقنا، trigger الـ migration 0006 بيرفض الـ batch كله
 * ← نفس رد الكود الغلط بالظبط (من غير ما نقول إن السبب replay).
 */
async function commitTotpStep(c: Context<AppEnv>, sessionFenced = false) {
  try {
    await c.var.tx.commit();
  } catch (e) {
    if (String((e as Error)?.message ?? e).includes('totp_replay')) throw new ApiError('unauthorized', 'invalid code');
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    // TxImpl maps the session assertion failure to conflict for fenced MFA commits.
    if (isAuthChanged(e) || (sessionFenced && isSessionFenceFailure(e))) throw new ApiError('unauthorized', 'login again');
    throw e;
  }
}

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Reuse the partial-session fence for full-session enrollment (TASKS.md:58); full enrollment has no INSERT version trigger.
function assertLiveMfaSession(tx: Tx, s: SessionRow, now: Date) {
  tx.assert("SELECT 1 FROM user_sessions s JOIN users u ON u.id=s.user_id WHERE s.id=?1 AND s.stage=?2 AND s.deleted_at IS NULL AND s.expires_at>?3 AND s.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND s.user_id=?4 AND s.auth_version=?5 AND u.auth_version=?5 AND u.active=1 AND u.deleted_at IS NULL", [s.id, s.stage, now.toISOString(), s.user_id, s.auth_version]);
}

/** بعد 2FA ناجح: الجلسة القديمة بتتقفل ويطلع توكن جديد (منع session fixation). */
async function upgradeSession(c: Context<AppEnv>, s: SessionRow, user: UserRow, now: Date): Promise<LoginResult> {
  assertLiveMfaSession(c.var.tx, s, now);
  endSession(c.var.tx, s.id, now, 'upgrade');
  // version الجلسة الأصلية (مش اللي اتقرا من users بعدها): أي reset/إلغاء بيزوّد الـ version ← trigger 0009 بيرفض الـ batch.
  const out = await createSession(c.var.tx, c.req.raw, user.id, s.auth_version, 'full', now.toISOString(), now);
  markLogin(c.var.tx, user.id, now);
  return out;
}

// ---------- الخطوة ٢: كود الـ TOTP ----------
export async function verifySecondFactor(c: Context<AppEnv>, code: unknown, now: Date): Promise<LoginResult> {
  const s = await findSession(c.env.DB, c.req.raw, ['mfa_pending'], now);
  if (!s) throw new ApiError('unauthorized', 'login first');
  const user = await sessionUser(c.env.DB, s);
  if (!user || !user.totp_secret_enc) throw new ApiError('unauthorized', 'login first');
  const secret = await decryptSecret(user.totp_secret_enc, c.env.TOTP_ENC_KEY, user.id);
  const step = await verifyTotp(secret, String(code ?? ''), now, user.totp_last_step);
  if (step === null) return failCode(c, user, now, 'bad_totp');

  setLastStep(c.var.tx, user.id, step, now);
  clearFailures(c.var.tx, await usernameKey(user.username), now);
  const out = await upgradeSession(c, s, user, now);
  await commitTotpStep(c, true);
  return out;
}

function setLastStep(tx: Tx, userId: string, step: number, now: Date) {
  tx.run(`UPDATE users SET totp_last_step = ?2, updated_at = ?3 WHERE id = ?1`, [userId, step, now.toISOString()], {
    entity: 'users',
    entityId: userId,
    action: 'totp_used',
  });
}

// ---------- تفعيل 2FA ----------
/** إجباري للمالك والإدارة أول دخول (جلسة mfa_enroll)، واختياري للباقي من جلسة full. */
export async function enrollStart(c: Context<AppEnv>, now: Date): Promise<{ secret: string; uri: string }> {
  const s = await findSession(c.env.DB, c.req.raw, ['mfa_enroll', 'full'], now);
  if (!s) throw new ApiError('unauthorized', 'login first');
  const user = await sessionUser(c.env.DB, s);
  if (!user) throw new ApiError('unauthorized', 'login first');
  if (user.totp_secret_enc) throw new ApiError('conflict', REASON_TEXT.totp_state, 'totp_state');
  const raw = randomBytes(20);
  const sealed = await encryptSecret(raw, c.env.TOTP_ENC_KEY, user.id);
  c.var.tx.run(`UPDATE users SET totp_pending_enc = ?2, updated_at = ?3 WHERE id = ?1`, [user.id, sealed, now.toISOString()], {
    entity: 'users',
    entityId: user.id,
    action: 'totp_enroll_start',
  });
  await c.var.tx.commit();
  const secret = base32Encode(raw);
  // السر بيرجع مرة واحدة للمستخدم نفسه عشان يضيفه في تطبيق الـ authenticator — مبيتسجلش في أي حتة.
  return { secret, uri: otpauthUri(secret, user.username) };
}

export async function enrollConfirm(c: Context<AppEnv>, code: unknown, now: Date): Promise<LoginResult | { ok: true }> {
  const s = await findSession(c.env.DB, c.req.raw, ['mfa_enroll', 'full'], now);
  if (!s) throw new ApiError('unauthorized', 'login first');
  const user = await sessionUser(c.env.DB, s);
  if (!user) throw new ApiError('unauthorized', 'login again');
  if (!user.totp_pending_enc) throw new ApiError('conflict', REASON_TEXT.totp_state, 'totp_state');
  const secret = await decryptSecret(user.totp_pending_enc, c.env.TOTP_ENC_KEY, user.id);
  const step = await verifyTotp(secret, String(code ?? ''), now, null);
  if (step === null) return failCode(c, user, now, 'bad_totp_enroll');

  const tx = c.var.tx;
  const at = now.toISOString();
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  if (s.stage === 'full') assertLiveMfaSession(tx, s, now);
  tx.expect('users', user.id, user.updated_at); // السر المعلق اتبدّل بعد التحقق ← conflict بدل تفعيل قيمة غير اللي اتأكدت (تدقيق خارجي ١٢)
  tx.run(
    `UPDATE users SET totp_secret_enc = totp_pending_enc, totp_pending_enc = NULL, totp_last_step = ?2, updated_at = ?3
      WHERE id = ?1 AND totp_pending_enc = ?4`,
    [user.id, step, at, user.totp_pending_enc],
    { entity: 'users', entityId: user.id, action: 'totp_enabled', after: { totp_enabled: true } },
  );
  clearFailures(tx, await usernameKey(user.username), now);
  if (s.stage === 'mfa_enroll') {
    const out = await upgradeSession(c, s, user, now);
    await commitTotpStep(c, true);
    return out;
  }
  // جلسة full (تفعيل اختياري): باقي الجلسات بتتقفل، والجلسة دي تتعلم إنها عدّت 2FA.
  revokeAllSessions(tx, user.id, now, s.id);
  tx.run(`UPDATE user_sessions SET mfa_at = ?2, updated_at = ?2 WHERE id = ?1`, [s.id, at], { entity: 'user_sessions', entityId: s.id, action: 'mfa' });
  await commitTotpStep(c, true);
  return { ok: true };
}

// ---------- الخروج ----------
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Only logout may accept a partial session. Never promote it to a principal; no login-rate lock on revocation.
export const logoutSessionGuard: RouteGuard = async (c) => {
  const p=c.var.principal;
  if(p?.kind==='service')throw new ApiError('forbidden','user session required');
  if(c.req.raw.headers.has('Authorization'))throw new ApiError('unauthorized','login required');
  if(p?.kind==='user'){
    if(!scopeFor(p.role,'account.self'))throw new ApiError('forbidden','account.self required');
    return;
  }
  const s=await findSession(c.env.DB,c.req.raw,['mfa_pending','mfa_enroll'],new Date());
  if(!s||!await sessionUser(c.env.DB,s))throw new ApiError('unauthorized','login required');
};
export async function logout(c: Context<AppEnv>, now: Date) {
  const s = await findSession(c.env.DB, c.req.raw, ['mfa_pending', 'mfa_enroll', 'full'], now);
  if (s) {
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    // Fence only partial MFA logout: full-session revocation keeps its original idempotent commit.
    const partial = s.stage === 'mfa_pending' || s.stage === 'mfa_enroll';
    if (partial) assertLiveMfaSession(c.var.tx, s, now);
    endSession(c.var.tx, s.id, now, 'logout');
    if (partial) await commitAuth(c.var.tx, true);
    else await c.var.tx.commit();
  }
}

export const currentSessionId = async (c: Context<AppEnv>, now: Date) => (await findSession(c.env.DB, c.req.raw, ['full'], now))?.id ?? null;
