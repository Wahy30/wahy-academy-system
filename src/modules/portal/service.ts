// المرحلة ٤ — بوابة ولي الأمر (P4-03). **مقفولة افتراضيًا** (integrations.parent_portal_enabled = 0) لحد المراجعة القانونية (Q44).
// - الدخول بلينك لمرة واحدة على إيميل الكارت (مفيش كلمة سر). الرد على «ابعتلي لينك» ثابت دايمًا (مفيش كشف إذا الإيميل مسجل).
// - الجلسة كوكي __Host- (HttpOnly; Secure; SameSite=Lax) والتوكن متخزن hash بس.
// - قراءة بس: أسماء الأطفال الأولى، الحصص الجاية، الفواتير المفتوحة ولينك الدفع، تقارير التقدم اللي اتبعتت.
//   مفيش أرقام تليفون ولا بيانات مدرس غير الاسم الأول، ومفيش أي كتابة في بيانات الأسرة.
import { ApiError } from '../../contracts/api';
import type { EventHandler, HandlerCtx, JobBatchResult, JobRecord, PeriodicHook, RouteGuard, RouteHandler } from '../../contracts/module';
import { readConfig } from '../../config/read';
import { readJsonObject } from '../../shared/body';
import { randomToken, sha256Hex } from '../../shared/crypto';
import { ulid } from '../../shared/ulid';
import { auditStatement } from '../../worker/tx';
import { EMAIL_RE, GmailError } from '../../integrations/gmail';
import { signLink, signedLinkGuard, verifyLink } from '../../worker/signed-links';
import { systemAlertStatements } from '../../worker/alerts';
import { cairoToday } from '../../shared/time';
import { FAMILY_AND_MERGED_SQL } from '../families/queries';
import { invoiceRows } from '../billing/queries';
import { gmailSender, readTemplate, render, siteOrigin } from '../email/queries';
import { readAcademyProfile } from '../core/academy-profile';
import { RATE_LIMIT, portalVerifyIpKey } from '../core/auth';

export const PORTAL_SEND_JOB = 'portal.sendLogin';
export const LOGIN_TTL_MS = 30 * 60_000;
export const SESSION_TTL_MS = 12 * 60 * 60_000;
/** أقل وقت بين لينكين لنفس الأسرة، وأقصى عدد في الساعة (منع إغراق الإيميل). */
export const LOGIN_COOLDOWN_MS = 2 * 60_000;
/** الحد الافتراضي لمحاولات طلب الرابط لكل إيميل ولكل IP في الساعة (قرار أحمد ٥:٣٨ م: ١٠). */
export const LOGIN_MAX_PER_HOUR = 10;
/** حد أعلى لكل عنوان IP في الساعة: عنوان واحد بيجرّب إيميلات كتير = فحص إيميلات. */
export const LOGIN_IP_MAX_PER_HOUR = 10;
/** إعداد قابل للتغيير: portal.login_max_per_hour (نفس الرقم للإيميل والـ IP). */
export const LOGIN_MAX_SETTING = 'portal.login_max_per_hour';
export const PORTAL_COOKIE = '__Host-wahy_portal';
const SEND_BATCH = 20;

type C = Parameters<RouteHandler>[0];

async function enabled(db: D1Database) { return (await readConfig(db, 'integrations.parent_portal_enabled')) === 1; }
async function requireEnabled(c: C) { if (!(await enabled(c.env.DB))) throw new ApiError('not_found', 'not found'); }

function readCookie(req: Request): string | null {
  for (const part of (req.headers.get('Cookie') ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === PORTAL_COOKIE) return part.slice(i + 1).trim() || null;
  }
  return null;
}
const cookie = (token: string, ms: number) => `${PORTAL_COOKIE}=${token}; Path=/; Max-Age=${Math.floor(ms / 1000)}; HttpOnly; Secure; SameSite=Lax`;
const clearCookie = () => `${PORTAL_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

interface SessionRow { id: string; family_id: string; expires_at: string; updated_at: string; created_by: string; login_id: string | null }
/** الجلسة السارية لكارت لسه شغال (مش متدمج ولا متمسح ولا متخفي)، أو null. */
async function currentSession(c: C, now: Date): Promise<SessionRow | null> {
  const token = readCookie(c.req.raw);
  if (!token || token.length > 100) return null;
  return c.env.DB.prepare(
    `SELECT s.id, s.family_id, s.expires_at, s.updated_at, s.created_by, s.login_id FROM portal_sessions s JOIN families f ON f.id = s.family_id
     WHERE s.token_hash = ?1 AND s.revoked_at IS NULL AND s.deleted_at IS NULL AND s.expires_at > ?2
       AND f.merged_into_id IS NULL AND f.deleted_at IS NULL AND f.anonymized_at IS NULL
       AND s.portal_auth_version = f.portal_auth_version`,
  ).bind(await sha256Hex('portal:' + token), now.toISOString()).first<SessionRow>();
}

/** guard `portal_session`: البوابة متفعلة + جلسة سارية. */
const PREVIEW_SUFFIX = ':preview';
const isPreviewSession = (s: SessionRow | null) => !!s && /^user:.+:preview$/.test(s.created_by);
export const portalSessionGuard: RouteGuard = async (c) => {
  // طلب كتابة فيه body ← يتفحص بنفس الـ parser المشترك الأول (JSON/media غلط = validation).
  if (c.req.method !== 'GET' && c.req.raw.body !== null && c.req.header('content-length') !== '0') await readJsonObject(c.req.raw);
  const s = await currentSession(c, new Date());
  // A staging owner preview session (created_by 'user:<id>:preview', APP_ENV=staging only) works while the portal switch stays OFF; real parent sessions never do.
  if (!(await enabled(c.env.DB)) && !(c.env.APP_ENV === 'staging' && isPreviewSession(s))) throw new ApiError('not_found', 'not found');
  if (!s) throw new ApiError('unauthorized', 'sign in again');
};

// ===== staging فقط: المالك يعاين البوابة كأسرة وهمية (من غير إيميل ومن غير تشغيل مفتاح البوابة) =====
const PREVIEW_TTL_MS = 2 * 60 * 60_000;
/** Called on staff logout: ends the portal preview session in this browser and returns the header that clears the cookie. Own statement (the staff logout may have no live session, so its tx may never commit). */
export async function endPreviewSessionOnStaffLogout(c: C): Promise<string | null> {
  const token = readCookie(c.req.raw);
  if (!token) return null; // no portal cookie in this browser: nothing to clear
  if (token.length <= 100) {
    const row = await c.env.DB.prepare("SELECT id, created_by FROM portal_sessions WHERE token_hash = ?1 AND revoked_at IS NULL AND created_by LIKE 'user:%' || ?2").bind(await sha256Hex('portal:' + token), PREVIEW_SUFFIX).first<{ id: string; created_by: string }>();
    if (row) {
      const at = new Date().toISOString(), actor = row.created_by.slice(0, -PREVIEW_SUFFIX.length);
      await c.env.DB.batch([
        c.env.DB.prepare('UPDATE portal_sessions SET revoked_at = ?2, updated_at = ?2 WHERE id = ?1 AND revoked_at IS NULL').bind(row.id, at),
        auditStatement(c.env.DB, { actor, userId: actor.startsWith('user:') ? actor.slice(5) : null, requestId: null, at, entity: 'portal_sessions', entityId: row.id, action: 'revoke', after: { reason: 'staff_logout' } } as never),
      ]);
    }
  }
  return clearCookie();
}
/** Staging only, owner only: the fake families (example.com / example.test) the owner can open the portal as. Names only, no email or phone. */
export const previewFamilies: RouteHandler = async (c) => {
  if (c.env.APP_ENV !== 'staging') throw new ApiError('not_found', 'not found');
  const p = c.var.auth?.principal;
  if (p?.kind !== 'user' || p.role !== 'owner') throw new ApiError('forbidden', 'owner only');
  const rows = (await c.env.DB.prepare("SELECT f.id, f.parent_name AS name, (SELECT COUNT(*) FROM invoices i WHERE i.family_id = f.id AND i.status <> 'void') AS invoices FROM families f WHERE f.merged_into_id IS NULL AND f.deleted_at IS NULL AND f.anonymized_at IS NULL AND (lower(f.email) LIKE '%@example.com' OR lower(f.email) LIKE '%@example.test') ORDER BY invoices DESC, f.id LIMIT 60").all<{ id: string; name: string | null; invoices: number }>()).results;
  return c.json({ families: rows });
};
export const previewAsFamily: RouteHandler = async (c) => {
  if (c.env.APP_ENV !== 'staging') throw new ApiError('not_found', 'not found');
  const p = c.var.auth?.principal;
  if (p?.kind !== 'user' || p.role !== 'owner') throw new ApiError('forbidden', 'owner only');
  const b = c.req.raw.body === null ? {} : await readJsonObject(c.req.raw);
  if (Object.keys(b).some((k) => k !== 'family_id') || (b.family_id !== undefined && typeof b.family_id !== 'string')) throw new ApiError('validation', 'family_id must be a string');
  const db = c.env.DB, now = new Date(), at = now.toISOString();
  const live = "merged_into_id IS NULL AND deleted_at IS NULL AND anonymized_at IS NULL AND (lower(email) LIKE '%@example.com' OR lower(email) LIKE '%@example.test')";
  const fam = b.family_id !== undefined
    ? await db.prepare(`SELECT id, portal_auth_version FROM families WHERE id = ?1 AND ${live}`).bind(b.family_id).first<{ id: string; portal_auth_version: number }>()
    : await db.prepare(`SELECT f.id, f.portal_auth_version FROM families f WHERE ${live.replace(/\b(merged_into_id|deleted_at|anonymized_at|email)\b/g, 'f.$1')} ORDER BY (SELECT COUNT(*) FROM invoices i WHERE i.family_id = f.id AND i.status IN ('open','partial') AND i.deleted_at IS NULL) DESC, f.id LIMIT 1`).first<{ id: string; portal_auth_version: number }>();
  if (!fam) throw new ApiError('not_found', 'no fake staging family (example.com / example.test) found');
  const token = randomToken(), sid = ulid(), tx = c.var.tx;
  // one preview at a time per owner: end any earlier preview session of this user
  const earlier = await db.prepare('SELECT id FROM portal_sessions WHERE created_by = ?1 AND revoked_at IS NULL').bind(tx.actor + PREVIEW_SUFFIX).all<{ id: string }>();
  for (const e of earlier.results) tx.run('UPDATE portal_sessions SET revoked_at = ?2, updated_at = ?2 WHERE id = ?1 AND revoked_at IS NULL', [e.id, at], { entity: 'portal_sessions', entityId: e.id, action: 'revoke', after: { reason: 'new_preview' } });
  tx.run('INSERT INTO portal_sessions (id, family_id, portal_auth_version, token_hash, expires_at, created_at, created_by, updated_at) VALUES (?1, ?2, ?7, ?3, ?4, ?5, ?6, ?5)',
    [sid, fam.id, await sha256Hex('portal:' + token), new Date(now.getTime() + PREVIEW_TTL_MS).toISOString(), at, tx.actor + PREVIEW_SUFFIX, fam.portal_auth_version],
    { entity: 'portal_sessions', entityId: sid, action: 'preview', after: { family_id: fam.id, preview: true } });
  await tx.commit();
  c.header('Set-Cookie', cookie(token, PREVIEW_TTL_MS));
  return c.json({ ok: true, family_id: fam.id });
};

// ===== ابعتلي لينك دخول =====
export const requestLogin: RouteHandler = async (c) => {
  await requireEnabled(c);
  const b = await readJsonObject(c.req.raw);
  if (Object.keys(b).some((k) => k !== 'email')) throw new ApiError('validation', 'unexpected fields');
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  if (!EMAIL_RE.test(email) || email.length > 254) throw new ApiError('validation', 'enter a valid email');
  const now = new Date(), at = now.toISOString(), db = c.env.DB, tx = c.var.tx;
  const windowStart = new Date(now.getTime() - 3_600_000).toISOString();
  const ip = ((c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for')?.split(',')[0]) ?? '').trim() || 'unknown';
  // من غير عنوان حقيقي مفيش حد لكل IP (وإلا كل الترافيك هيتحسب على عنوان واحد).
  const emailHash = await sha256Hex(email);
  // قرار أحمد ٥:٣٧ م: الرد بقى يقول صريح «تم الإرسال» أو «البريد غير مسجل»، وده بيكشف تسجيل الإيميل،
  // فكل محاولة بتتسجل (هاش الإيميل + الـ IP) وفيه حد لكل إيميل ولكل IP في الساعة، والمحاولات الكتيرة بتطلع تنبيه في سجل المراجعة.
  const configured = await db.prepare('SELECT value_json FROM settings WHERE key = ?1 AND deleted_at IS NULL').bind(LOGIN_MAX_SETTING).first<{ value_json: string }>();
  const configuredMax = Number(configured?.value_json);
  const maxPerHour = Number.isInteger(configuredMax) && configuredMax > 0 ? configuredMax : LOGIN_MAX_PER_HOUR;
  // QA 4 Dec 2026: المحاولة المحجوبة كانت بتتسجل في نفس الجدول، فكل ضغطة على الزرار بتزوّد العدّاد
  // وبتخلّي الحجب يستمر للأبد. العدّاد بقى بيستثني outcome='limited'، فالمحاولة المحجوبة بتتسجل للمراجعة بس ومبتطوّلش الحجب.
  const COUNTED = "outcome <> 'limited'";
  const perEmail = (await db.prepare(`SELECT COUNT(*) AS n, MIN(at) AS oldest FROM portal_login_attempts WHERE email_hash = ?1 AND at > ?2 AND ${COUNTED}`).bind(emailHash, windowStart).first<{ n: number; oldest: string | null }>()) ?? { n: 0, oldest: null };
  // حد الـIP أعلى من حد الإيميل عشان أسرة واحدة تحاول متقفلش كل الناس اللي ورا نفس عنوان الشبكة (موبايل/مكتب).
  const ipLimit = maxPerHour * 3;
  const perIp = (await db.prepare(`SELECT COUNT(*) AS n, MIN(at) AS oldest FROM portal_login_attempts WHERE ip = ?1 AND at > ?2 AND ${COUNTED}`).bind(ip, windowStart).first<{ n: number; oldest: string | null }>()) ?? { n: 0, oldest: null };
  const infra = tx as unknown as { addInfra: (...stmts: D1PreparedStatement[]) => void };
  const record = (outcome: 'sent' | 'unregistered' | 'cooldown' | 'limited') => {
    infra.addInfra(db.prepare('INSERT INTO portal_login_attempts (id, email_hash, ip, outcome, at, created_at, created_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)').bind(ulid(), emailHash, ip, outcome, at, at, 'portal'));
  };
  // تنبيه الإغراق بيتحسب على حد الإيميل الأصلي (مش الحد الأعلى للحجب) عشان يفضل يمسك عنوان بيجرّب إيميلات كتير،
  // وبيتسجل مرة واحدة في اليوم. مش مربوط بإن الطلب ده اتحجب، عشان رفع حد الحجب على الـIP ميسكّتش التنبيه.
  if (ip !== 'unknown' && perIp.n >= maxPerHour) {
    infra.addInfra(...systemAlertStatements(db, {
      dedupeKey: 'portal_login_flood:' + cairoToday(now),
      title: 'بوابة الأهل: محاولات طلب رابط دخول كتيرة من عنوان واحد (الحد لكل IP اتعدّى).',
      now, actor: 'service:portal.login',
    }));
  }
  if (perEmail.n >= maxPerHour || (ip !== 'unknown' && perIp.n >= ipLimit)) {
    record('limited');
    // retry_after حقيقي: من أقدم محاولة محسوبة جوه النافذة، مش رقم ثابت.
    const oldest = [perEmail.n >= maxPerHour ? perEmail.oldest : null, ip !== 'unknown' && perIp.n >= ipLimit ? perIp.oldest : null]
      .filter((x): x is string => typeof x === 'string').sort()[0];
    const retryAfter = oldest ? Math.max(1, Math.ceil((Date.parse(oldest) + 3_600_000 - now.getTime()) / 1000)) : Math.ceil(3_600_000 / 1000);
    await tx.commit();
    return c.json({ status: 'limited', retry_after_seconds: retryAfter }, 429);
  }
  // كارت واحد بس (لو الإيميل على أكتر من كارت شغال ← مبنبعتش، والإدارة تدمج الأول).
  const fams = (await db.prepare('SELECT id, portal_auth_version FROM families WHERE lower(trim(email)) = ?1 AND merged_into_id IS NULL AND deleted_at IS NULL AND anonymized_at IS NULL LIMIT 2').bind(email).all<{ id: string; portal_auth_version: number }>()).results;
  if (fams.length !== 1) {
    // مفيش بيانات أسرة خالص في الرد، ولا حتى عدد الكروت.
    record('unregistered');
    await tx.commit();
    return c.json({ status: 'unregistered' });
  }
  const familyId = fams[0]!.id, authVersion = fams[0]!.portal_auth_version;
  const recent = await db.prepare('SELECT MAX(created_at) AS last, COUNT(*) AS n FROM portal_logins WHERE family_id = ?1 AND created_at > ?2')
    .bind(familyId, windowStart).first<{ last: string | null; n: number }>();
  const cooling = recent?.last && Date.parse(recent.last) > now.getTime() - LOGIN_COOLDOWN_MS;
  if (cooling || (recent?.n ?? 0) >= maxPerHour) {
    record('cooldown');
    await tx.commit();
    return c.json({ status: 'cooldown', retry_after_seconds: Math.ceil(LOGIN_COOLDOWN_MS / 1000) });
  }
  const id = ulid();
  tx.run("INSERT INTO portal_logins (id, family_id, portal_auth_version, status, expires_at, created_at, created_by, updated_at) VALUES (?1, ?2, ?6, 'queued', ?3, ?4, ?5, ?4)",
    [id, familyId, new Date(now.getTime() + LOGIN_TTL_MS).toISOString(), at, tx.actor, authVersion],
    { entity: 'portal_logins', entityId: id, action: 'create', after: { family_id: familyId, status: 'queued' } });
  tx.enqueueJob(PORTAL_SEND_JOB, {});
  record('sent');
  await tx.commit();
  // QA 4 Dec 2026: العدّاد في الواجهة كان 60 ثانية والسيرفر 120 — الرقم بقى جاي من السيرفر في الحالتين.
  return c.json({ status: 'sent', retry_after_seconds: Math.ceil(LOGIN_COOLDOWN_MS / 1000) });
};

/** النسختين في نفس الرسالة (0150): الإنجليزي الأول افتراضيًا، والأسرة اللي لغتها عربي بتاخد العربي الأول. */
export function orderedBody(body: string, language: string | null): string {
  const parts = body.split('\n\n---\n\n');
  if (parts.length !== 2) return body;
  return language === 'ar' ? parts[1] + '\n\n---\n\n' + parts[0] : body;
}

/** job: يبعت إيميلات الدخول المستنية (Gmail بعد الطلب). */
export async function runSendLogin(_job: JobRecord, ctx: HandlerCtx): Promise<JobBatchResult> {
  const { env, tx, now } = ctx, db = env.DB, at = now.toISOString();
  const rows = (await db.prepare("SELECT id, family_id, portal_auth_version, expires_at, updated_at FROM portal_logins WHERE status = 'queued' AND sent_at IS NULL AND deleted_at IS NULL ORDER BY id LIMIT ?1").bind(SEND_BATCH)
    .all<{ id: string; family_id: string; portal_auth_version: number | null; expires_at: string; updated_at: string }>()).results;
  if (!rows.length) return { cursor: null, done: true, processed: 0 };
  const mark = (id: string, status: 'sent' | 'failed' | 'expired', error: string | null) =>
    tx.run(`UPDATE portal_logins SET status = ?2, error = ?3, sent_at = CASE WHEN ?2 = 'sent' THEN ?4 ELSE sent_at END, updated_at = ?4 WHERE id = ?1 AND status = 'queued'`,
      [id, status, error, at], { entity: 'portal_logins', entityId: id, action: status === 'sent' ? 'send' : status, after: { status, error } });
  const sender = await gmailSender(env), origin = await siteOrigin(db), tpl = await readTemplate(db, 'portal_login');
  for (const r of rows) {
    if (r.expires_at <= at) { mark(r.id, 'expired', null); continue; }
    if (!sender || !origin || !tpl || !(await enabled(db))) { mark(r.id, 'failed', 'not_configured'); continue; }
    // MAIL-T27 (Dot): الحالة اللي بتهم بتتقرا وقت التنفيذ مش وقت الجدولة — نسخة الدخول، ملكية العنوان لكارت واحد، وعدم الاشتراك في «ماتتواصلوش».
    const f = await db.prepare('SELECT parent_name, email, portal_auth_version, contact_opt_out, language FROM families WHERE id = ?1 AND merged_into_id IS NULL AND deleted_at IS NULL AND anonymized_at IS NULL').bind(r.family_id).first<{ parent_name: string | null; email: string | null; portal_auth_version: number; contact_opt_out: number | null; language: string | null }>();
    const to = f?.email?.trim().toLowerCase() ?? '';
    const token = await signLink(env, 'portal_login', r.id);
    if (!f || !EMAIL_RE.test(to) || !token) { mark(r.id, 'failed', 'no_email'); continue; }
    if (r.portal_auth_version !== f.portal_auth_version) { mark(r.id, 'expired', null); continue; }
    if (f.contact_opt_out) { mark(r.id, 'failed', 'contact_opt_out'); continue; }
    const owners = await db.prepare('SELECT COUNT(*) AS n FROM families WHERE lower(trim(email)) = ?1 AND merged_into_id IS NULL AND deleted_at IS NULL AND anonymized_at IS NULL').bind(to).first<{ n: number }>();
    if (owners?.n !== 1) { mark(r.id, 'failed', 'address_not_unique'); continue; }
    // قراءة أخيرة للصف نفسه قبل نداء المزوّد: لو اتلغى، أو نسخته اتغيرت، أو فيه حدث تغيير إيميل لسه ما اتعالجش (نسخة الدخول بتتزوّد في معالجته) ← مفيش إرسال.
    const still = await db.prepare("SELECT 1 AS ok FROM portal_logins l JOIN families f ON f.id = l.family_id WHERE l.id = ?1 AND l.status = 'queued' AND l.sent_at IS NULL AND l.deleted_at IS NULL AND l.portal_auth_version = f.portal_auth_version AND lower(trim(f.email)) = ?2 AND f.contact_opt_out = 0 AND NOT EXISTS (SELECT 1 FROM events e WHERE e.name = 'family.updated' AND json_extract(e.payload_json, '$.familyId') = l.family_id AND e.at >= l.created_at AND e.payload_json LIKE '%\"email\"%')").bind(r.id, to).first<{ ok: number }>();
    if (!still) { mark(r.id, 'expired', null); continue; }
    const vars = { parent_first_name: (f.parent_name ?? '').trim().split(/\s+/)[0]?.slice(0, 40) || 'there', link: origin + '/portal#t=' + token };
    try {
      await sender.client.send({ fromAddress: sender.fromAddress, fromName: sender.fromName, to, subject: render(tpl.subject, vars), text: render(orderedBody(tpl.body, f.language ?? null), vars) });
      mark(r.id, 'sent', null);
      // QA 4 Dec 2026: لما ينزل رابط جديد للأسرة، القديم بيتقفل بحالة مستقلة (expired + سبب superseded في الرد)
      // عشان الرسالة تقول «اتبعتلك رابط أحدث» بدل «اتفتح قبل كده».
      tx.run("UPDATE portal_logins SET status = 'expired', updated_at = ?2 WHERE family_id = ?1 AND status = 'sent' AND id <> ?3", [r.family_id, at, r.id],
        { entity: 'portal_logins', entityId: r.family_id, action: 'supersede', after: { newer: r.id } });
    } catch (e) {
      mark(r.id, 'failed', e instanceof GmailError && e.code === 'recipient_not_allowed' ? 'staging_recipient_not_allowed' : e instanceof GmailError ? e.code.slice(0, 120) : 'send_failed');
    }
  }
  return { cursor: null, done: rows.length < SEND_BATCH, processed: rows.length };
}

// ===== فتح اللينك ← جلسة =====
/**
 * guard مسار فتح الرابط (مراجعة 4 Dec 2026، نقطة ٣): الحد قبل فحص التوقيع، وعدّ ذري في جملة واحدة.
 * كل محاولة (سليمة أو بايظة) بتزيد العدّاد بمفتاح لوحده `portal-verify-ip:` — فمحاولات التوكنات العشوائية
 * بتتحسب، والطلبات المتوازية مش بتتخطى الحد (upsert واحد بيرجّع العدّاد الجديد).
 * الحد أعلى من حد الدخول (٤×) لأن فتح رابط عادي مش محاولة تخمين.
 */
const VERIFY_MAX_ATTEMPTS = RATE_LIMIT.maxFails * 4;
export const portalVerifyGuard: RouteGuard = async (c) => {
  const now = new Date(), at = now.toISOString();
  const row = await c.env.DB.prepare(
    `INSERT INTO login_attempts (id, key_hash, fail_count, first_fail_at, locked_until, created_at, created_by, updated_at)
     VALUES (?1, ?2, 1, ?3, NULL, ?3, 'portal', ?3)
     ON CONFLICT (key_hash) DO UPDATE SET
       fail_count   = CASE WHEN first_fail_at <= ?4 THEN 1 ELSE fail_count + 1 END,
       first_fail_at = CASE WHEN first_fail_at <= ?4 THEN ?3 ELSE first_fail_at END,
       locked_until = CASE WHEN first_fail_at > ?4 AND fail_count + 1 > ?5 THEN ?6 ELSE locked_until END,
       updated_at   = ?3
     RETURNING fail_count, locked_until`,
  ).bind(ulid(), await portalVerifyIpKey(c.req.raw), at, new Date(now.getTime() - RATE_LIMIT.windowMs).toISOString(), VERIFY_MAX_ATTEMPTS, new Date(now.getTime() + RATE_LIMIT.lockMs).toISOString())
    .first<{ fail_count: number; locked_until: string | null }>();
  if (row?.locked_until && Date.parse(row.locked_until) > now.getTime()) {
    const retryAfter = Math.max(1, Math.ceil((Date.parse(row.locked_until) - now.getTime()) / 1000));
    throw new ApiError('rate_limited', `too many attempts, try again in ${retryAfter}s`, 'too_many_attempts');
  }
  await signedLinkGuard(c); // التوقيع بعد ما المحاولة اتعدّت
};

export const verifyLogin: RouteHandler = async (c) => {
  await requireEnabled(c);
  const b = await readJsonObject(c.req.raw);
  if (Object.keys(b).some((k) => k !== 't')) throw new ApiError('validation', 'unexpected fields');
  // تشخيص 4 Dec 2026: كل محاولة فتح بتتسجل (توكن مختصر، IP، UA، النتيجة) عشان نعرف مين استهلك اللينك.
  const trace = (result: string) => console.log(JSON.stringify({ evt: 'portal.verify', tok: typeof b.t === 'string' ? b.t.slice(0, 8) : null, ip: c.req.header('CF-Connecting-IP') ?? 'unknown', ua: (c.req.header('User-Agent') ?? '').slice(0, 120), result, at: new Date().toISOString() }));
  const loginId = await verifyLink(c.env, 'portal_login', b.t);
  if (!loginId) { trace('bad_signature'); throw new ApiError('unauthorized', 'this link is not valid', 'link_invalid'); }
  const now = new Date(), at = now.toISOString(), db = c.env.DB, tx = c.var.tx;
  // مراجعة 4 Dec 2026 (3/3 NO GO على سماحية إعادة الفتح): الرابط المستعمل مبيعمّلش جلسة جديدة لمجرد إن معاه الرابط.
  // المتصفح اللي معاه كوكي سارية بيكمّل من غير verify أصلًا (الكلاينت بيجرّب /portal/me الأول).
  const l = await db.prepare(
    `SELECT l.id, l.family_id, l.updated_at, f.portal_auth_version FROM portal_logins l JOIN families f ON f.id = l.family_id
     WHERE l.id = ?1 AND l.status = 'sent' AND l.expires_at > ?2 AND l.deleted_at IS NULL
       AND f.merged_into_id IS NULL AND f.deleted_at IS NULL AND f.anonymized_at IS NULL
       AND l.portal_auth_version = f.portal_auth_version`,
  ).bind(loginId, at).first<{ id: string; family_id: string; updated_at: string; portal_auth_version: number }>();
  if (!l) {
    // مراجعة 4 Dec 2026 (نقطة ١): «كوكي سارية من نفس الرابط» بتتحقق هنا على السيرفر — لازم الجلسة تكون
    // اتعملت من نفس الرابط ده بالظبط (login_id)، مش أي جلسة شغالة. جلسة أسرة تانية مع رابط أسرة تانية = رفض.
    const s = await currentSession(c, now);
    if (s && s.login_id === loginId) { trace('same_link_session'); return c.json({ ok: true }); }
    // QA 4 Dec 2026 (أحمد: كل فشل بيطلع «الرابط منتهي»): السبب بيتقال صريح — مستعمل / منتهي / مش موجود.
    const raw = await db.prepare(`SELECT status, expires_at, deleted_at FROM portal_logins WHERE id = ?1`).bind(loginId)
      .first<{ status: string; expires_at: string; deleted_at: string | null }>();
    if (!raw || raw.deleted_at) { trace('not_found'); throw new ApiError('unauthorized', 'this link is not valid', 'link_invalid'); }
    if (raw.status !== 'sent') {
      // رابط أقدم اتقفل بسبب رابط أحدث ← رسالة مختلفة عن «اتفتح قبل كده».
      const newer = await db.prepare(`SELECT 1 AS x FROM portal_logins WHERE family_id = (SELECT family_id FROM portal_logins WHERE id = ?1) AND created_at > (SELECT created_at FROM portal_logins WHERE id = ?1) AND status IN ('sent','queued') AND deleted_at IS NULL LIMIT 1`).bind(loginId).first<{ x: number }>();
      if (newer) { trace('superseded'); throw new ApiError('unauthorized', 'a newer link was sent — use the latest email', 'link_superseded'); }
      trace('used');
      throw new ApiError('unauthorized', 'this link was already used — ask for a new one', 'link_used');
    }
    trace('expired');
    throw new ApiError('unauthorized', 'this link has expired — ask for a new one', 'link_expired');
  }
  const token = randomToken(), sid = ulid();
  // مرة واحدة بس: لو لينك اتفتح مرتين في نفس اللحظة، واحد بس بيعدي (optimistic check).
  // استهلاك الرابط وإنشاء الجلسة في نفس المعاملة: لو الاستهلاك فشل (نقرة تانية في نفس اللحظة) مفيش جلسة بتتعمل.
  tx.expect('portal_logins', l.id, l.updated_at);
  // نقطة ٢: الحراسة جوه المعاملة نفسها (بتتنفذ قبل الكتابة) — الحالة والانتهاء وإصدار مصادقة الأسرة.
  // لو أي شرط اتغير بين القراءة والكتابة، الـbatch كله بيرجع، فمفيش جلسة بتتعمل من غير استهلاك الرابط.
  tx.assert(
    `SELECT 1 FROM portal_logins l JOIN families f ON f.id = l.family_id
      WHERE l.id = ?1 AND l.status = 'sent' AND l.updated_at = ?2 AND l.expires_at > ?3 AND l.deleted_at IS NULL
        AND l.portal_auth_version = f.portal_auth_version AND f.merged_into_id IS NULL AND f.deleted_at IS NULL AND f.anonymized_at IS NULL`,
    [l.id, l.updated_at, at],
  );
  tx.run("UPDATE portal_logins SET status = 'used', used_at = ?2, updated_at = ?2 WHERE id = ?1 AND status = 'sent' AND updated_at = ?3", [l.id, at, l.updated_at],
    { entity: 'portal_logins', entityId: l.id, action: 'use', after: { status: 'used' } });
  tx.run('INSERT INTO portal_sessions (id, family_id, portal_auth_version, token_hash, expires_at, created_at, created_by, updated_at, login_id) VALUES (?1, ?2, ?7, ?3, ?4, ?5, ?6, ?5, ?8)',
    [sid, l.family_id, await sha256Hex('portal:' + token), new Date(now.getTime() + SESSION_TTL_MS).toISOString(), at, tx.actor, l.portal_auth_version, l.id],
    { entity: 'portal_sessions', entityId: sid, action: 'create', after: { family_id: l.family_id } });
  await tx.commit();
  trace('consumed');
  c.header('Set-Cookie', cookie(token, SESSION_TTL_MS));
  return c.json({ ok: true });
};

export const logout: RouteHandler = async (c) => {
  const s = await currentSession(c, new Date());
  if (s) {
    const at = new Date().toISOString();
    c.var.tx.run('UPDATE portal_sessions SET revoked_at = ?2, updated_at = ?2 WHERE id = ?1 AND revoked_at IS NULL', [s.id, at],
      { entity: 'portal_sessions', entityId: s.id, action: 'revoke', after: { reason: 'logout' } });
    await c.var.tx.commit();
  }
  c.header('Set-Cookie', clearCookie());
  return c.json({ ok: true });
};

// ===== صفحة الأسرة (قراءة بس) =====
const first = (s: string | null) => (s ?? '').trim().split(/\s+/)[0]?.slice(0, 40) ?? '';
export const me: RouteHandler = async (c) => {
  const now = new Date(), db = c.env.DB;
  const s = await currentSession(c, now);
  if (!s) throw new ApiError('unauthorized', 'sign in again');
  const fam = s.family_id;
  const f = await db.prepare('SELECT parent_name, timezone FROM families WHERE id = ?1').bind(fam).first<{ parent_name: string | null; timezone: string | null }>();
  const children = (await db.prepare('SELECT id, name FROM children WHERE family_id = ?1 AND deleted_at IS NULL ORDER BY created_at').bind(fam).all<{ id: string; name: string | null }>()).results;
  const lessons = (await db.prepare(
    `SELECT l.starts_at, l.duration_min, l.status, s.child_id, t.name AS teacher_name FROM lessons l
     JOIN subscriptions s ON s.id = l.subscription_id LEFT JOIN teachers t ON t.id = l.teacher_id
     WHERE l.family_id = ?1 AND l.deleted_at IS NULL AND l.status = 'scheduled' AND l.starts_at >= ?2 AND l.starts_at < ?3
     ORDER BY l.starts_at LIMIT 30`,
  ).bind(fam, now.toISOString(), new Date(now.getTime() + 14 * 86_400_000).toISOString())
    .all<{ starts_at: string; duration_min: number; status: string; child_id: string; teacher_name: string | null }>()).results;
  const inv = (await db.prepare("SELECT id, period_start, period_end, due_date FROM invoices WHERE family_id = ?1 AND status IN ('open','partial') AND deleted_at IS NULL ORDER BY due_date LIMIT 24")
    .bind(fam).all<{ id: string; period_start: string; period_end: string; due_date: string | null }>()).results;
  const amounts = new Map((await invoiceRows(db, inv.map((i) => i.id))).map((r) => [r.id, r]));
  const links = new Map((await db.prepare("SELECT invoice_id, url FROM payment_links WHERE family_id = ?1 AND status = 'open' AND url IS NOT NULL").bind(fam).all<{ invoice_id: string; url: string }>()).results.map((l) => [l.invoice_id, l.url]));
  const reports = (await db.prepare(
    `SELECT month, child_id, memorized_from, memorized_to, rating, surah_completed FROM progress_reports
     WHERE child_id IN (SELECT id FROM children WHERE family_id = ?1) AND sent_to_parent_at IS NOT NULL AND deleted_at IS NULL ORDER BY month DESC LIMIT 12`,
  ).bind(fam).all<{ month: string; child_id: string; memorized_from: string | null; memorized_to: string | null; rating: number | null; surah_completed: number }>()).results;
  const childName = new Map(children.map((ch) => [ch.id, first(ch.name)]));
  c.header('Cache-Control', 'no-store');
  return c.json({
    parent_first_name: first(f?.parent_name ?? null),
    timezone: f?.timezone ?? null,
    children: children.map((ch) => ({ first_name: first(ch.name) })),
    lessons: lessons.map((l) => ({ starts_at: l.starts_at, duration_min: l.duration_min, child: childName.get(l.child_id) ?? '', teacher: first(l.teacher_name) })),
    invoices: inv.flatMap((i) => {
      const a = amounts.get(i.id);
      if (!a) return [];
      return [{ period_start: i.period_start, period_end: i.period_end, due_date: i.due_date, currency: a.currency, total: a.total, balance: a.total - a.allocated, pay_url: links.get(i.id) ?? null }];
    }),
    reports: reports.map((r) => ({ month: r.month, child: childName.get(r.child_id) ?? '', memorized_from: r.memorized_from, memorized_to: r.memorized_to, rating: r.rating, surah_completed: r.surah_completed === 1 })),
  });
};

// ===== الصيانة والخصوصية =====
/** كل ٥ دقايق: لينكات الدخول اللي عدّت مهلتها ← expired (عشان السجل يبقى صادق). */
export const portalCleanup: PeriodicHook = async ({ env, tx, now }) => {
  const at = now.toISOString();
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM portal_logins WHERE status IN ('queued','sent') AND expires_at <= ?1").bind(at).first<{ n: number }>();
  if (!n?.n) return;
  tx.run("UPDATE portal_logins SET status = 'expired', updated_at = ?1 WHERE status IN ('queued','sent') AND expires_at <= ?1", [at],
    { entity: 'portal_logins', entityId: 'expired', action: 'expire', after: { rows: n.n } });
};

/** دمج/إخفاء: كل الجلسات واللينكات المفتوحة للكروت دي بتتقفل (ولي الأمر يطلب لينك جديد على الكارت النهائي). */
async function closeFor(env: HandlerCtx['env'], tx: HandlerCtx['tx'], now: Date, familyId: string, reason: string, obsoleteVersionsOnly = false) {
  const at = now.toISOString(), fams = `(SELECT value FROM json_each(?1))`;
  const list = JSON.stringify(await familyAndMerged(env.DB, familyId));
  // تغيير الإيميل: حدث الـ outbox ممكن يتأخر أو يتعاد بعد ما ولي الأمر خد لينك/جلسة جديدة على الإصدار الجديد —
  // التنضيف هنا بيقفل بس الاعتمادات اللي إصدارها مختلف عن إصدار الكارت الحالي. الدمج/الإخفاء بيقفلوا كل حاجة.
  // الـ placeholders متسلسلة في كل استعلام (سلوك D1 الحقيقي في ربط ?N بقيم أقل مختلف عن Miniflare — مراجعة F1).
  const verU = obsoleteVersionsOnly ? ` AND portal_auth_version IS NOT (SELECT portal_auth_version FROM families WHERE id = ?3)` : '';
  const verC = obsoleteVersionsOnly ? ` AND portal_auth_version IS NOT (SELECT portal_auth_version FROM families WHERE id = ?2)` : '';
  const bind = obsoleteVersionsOnly ? [list, at, familyId] : [list, at];
  const bindC = obsoleteVersionsOnly ? [list, familyId] : [list];
  const s = await env.DB.prepare(`SELECT COUNT(*) AS n FROM portal_sessions WHERE revoked_at IS NULL AND family_id IN ${fams}${verC}`).bind(...bindC).first<{ n: number }>();
  if (s?.n) tx.run(`UPDATE portal_sessions SET revoked_at = ?2, updated_at = ?2 WHERE revoked_at IS NULL AND family_id IN ${fams}${verU}`, bind,
    { entity: 'portal_sessions', entityId: familyId, action: 'revoke', after: { reason, rows: s.n } });
  const l = await env.DB.prepare(`SELECT COUNT(*) AS n FROM portal_logins WHERE status IN ('queued','sent') AND family_id IN ${fams}${verC}`).bind(...bindC).first<{ n: number }>();
  if (l?.n) tx.run(`UPDATE portal_logins SET status = 'expired', updated_at = ?2 WHERE status IN ('queued','sent') AND family_id IN ${fams}${verU}`, bind,
    { entity: 'portal_logins', entityId: familyId, action: 'expire', after: { reason, rows: l.n } });
}
async function familyAndMerged(db: D1Database, familyId: string): Promise<string[]> {
  return (await db.prepare(`SELECT value AS id FROM (SELECT ?1 AS value UNION SELECT id FROM families WHERE id IN ${FAMILY_AND_MERGED_SQL})`).bind(familyId).all<{ id: string }>()).results.map((r) => r.id);
}
export const onFamilyMerged: EventHandler<'family.merged'> = async (e, { env, tx, now }) => closeFor(env, tx, now, e.payload.sourceFamilyId, 'merged');
export const onFamilyAnonymized: EventHandler<'family.anonymized'> = async (e, { env, tx, now }) => closeFor(env, tx, now, e.payload.familyId, 'anonymized');
/** تغيير إيميل الدخول: كل لينكات وجلسات الإيميل القديم بتتقفل (الإصدار الجديد بس هو اللي يشتغل). */
export const onFamilyUpdated: EventHandler<'family.updated'> = async (e, { env, tx, now }) => {
  if ((e.payload.fields as string[]).includes('email')) await closeFor(env, tx, now, e.payload.familyId, 'email_changed', true);
};

/** عام (صفحة دخول البوابة من غير جلسة): اسم الأكاديمية ولوجوها من بيانات الإعدادات — نفس مصدر الفاتورة والهيدر. */
export const branding: RouteHandler = async (c) => {
  const p = await readAcademyProfile(c.env.DB);
  return c.json({ name: p.name, name_en: p.name_en, logo_url: p.logo_url, logo_has_name: p.logo_has_name });
};
