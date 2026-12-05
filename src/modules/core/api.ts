// routes وحدة core → service (مفيش منطق هنا).
import type { RouteHandler } from '../../contracts/module';
import { readJsonObject } from '../../shared/body';
import { recordHealthCheck, checkCronHealth, readFailedJobCounts } from './service';
import { ApiError } from '../../contracts/api';
import { endPreviewSessionOnStaffLogout } from '../portal/service';
import { clearSessionCookie, currentSessionId, enrollConfirm, enrollStart, login, logout, sessionCookie, verifySecondFactor } from './auth';
import { changeOwnPassword, createUser, getUserView, issueResetCode, listUsers, redeemResetCode, requestPasswordReset, resetTwoFactor, updateUser } from './users';
import { getLabels, setLabel } from './labels';
import { listConfig, setConfig } from './config-api';
import { ROLE_GRANTS } from '../../contracts/permissions';
import { TxImpl } from '../../worker/tx';
import { countDeadEvents, listDeadEvents } from './dead-events';

/** GET /api/health — عام، قراءة بس (مبيكتبش في D1). */
export const health: RouteHandler = async (c) => {
  const row = await c.env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>();
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  const p = c.var.principal;
  const ok = row?.ok === 1;
  // الـ commit الحالي (short sha) بيتحط وقت الـ deploy من package.json؛ نص عادي، مفيش أسرار. مش متحط ← 'unknown'.
  const build = /^[0-9a-f]{7,40}$/.test(c.env.BUILD_SHA ?? '') ? c.env.BUILD_SHA : 'unknown';
  // QA 4 Dec 2026: الـQA بتستخدم env كدليل إن البناء staging مش production، فبقى ظاهر لكل نداء (اسم البيئة مش سر).
  return c.json({ ok, env: c.env.APP_ENV, build });
};

/** POST /api/system/health-check — system.health: audited D1 probe for authorized principals. */
export const healthCheck: RouteHandler = async (c) => {
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  // Keep existing scoped service access; only human owner/admin receive the new job diagnostics.
  const p = c.var.principal;
  const now = new Date(), db = await recordHealthCheck(c.env.DB, c.var.tx, now);
  return c.json({ ok: db.read === db.wrote, env: c.env.APP_ENV, db, cron: await checkCronHealth(c.env.DB, now, c.var.tx.actor), dead_event_count: await countDeadEvents(c.env.DB), ...(p?.kind === 'user' && (p.role === 'owner' || p.role === 'admin') ? await readFailedJobCounts(c.env.DB, c.var.registeredJobNames) : {}) });
};

/** POST /api/system/jobs/run-once — staging بس، مالك بس: يشغّل دفعة واحدة من طابور الـ jobs يدويًا لما الـ cron مقفول. */
export const jobsRunOnce: RouteHandler = async (c) => {
  if (c.env.APP_ENV !== 'staging') throw new ApiError('not_found', 'غير موجود');
  const p = c.var.principal;
  if (p?.kind !== 'user' || p.role !== 'owner') throw new ApiError('forbidden', 'للمالك فقط');
  // QA-I38: long report backfills advance one batch per job per tick; let QA drain them faster, bounded.
  const raw = c.req.query('batches');
  const batches = raw === undefined ? undefined : Number(raw);
  if (batches !== undefined && (!Number.isInteger(batches) || batches < 1 || batches > 100)) throw new ApiError('validation', 'عدد الدفعات من 1 لـ 100');
  const rt = c.var.runtime as import('../../worker/registry').Runtime;
  const { runJobs, JOBS_PER_TICK } = await import('../../worker/jobs');
  const n = batches ?? JOBS_PER_TICK;
  return c.json({ ok: true, env: c.env.APP_ENV, batches: n, jobs: await runJobs(c.env, rt, new Date(), n) });
};

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
export const outboxRequeue: RouteHandler = async (c) => {
  const p = c.var.principal, tx = c.var.tx;
  if (p?.kind !== 'user' || (p.role !== 'owner' && p.role !== 'admin') || !(tx instanceof TxImpl)) throw new ApiError('forbidden', 'للإدارة والمالك فقط');
  await tx.requeueDeadEvent(c.req.param('id')!);
  await tx.commit();
  return c.json({ok:true});
};

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
export const outboxDead: RouteHandler = async (c) => {
  const p = c.var.principal;
  if (p?.kind !== 'user' || (p.role !== 'owner' && p.role !== 'admin')) throw new ApiError('forbidden', 'للإدارة والمالك فقط');
  const after = c.req.query('after') ?? '';
  if (after.length > 128) throw new ApiError('validation', 'مؤشر الصفحة غير صالح');
  return c.json(await listDeadEvents(c.env.DB, after));
};

// ---------- الدخول و2FA (مهمة ٢) ----------

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
const body = (c: Parameters<RouteHandler>[0]) => readJsonObject(c.req.raw);
const meId = (c: Parameters<RouteHandler>[0]) => {
  const p = c.var.principal;
  if (p?.kind !== 'user') throw new ApiError('forbidden', 'user session required');
  return p.userId;
};

/** POST /api/auth/login — public_guarded (login_rate_limit). */
export const authLogin: RouteHandler = async (c) => {
  const r = await login(c, await body(c), new Date());
  c.header('Set-Cookie', sessionCookie(r.token, r.ttl));
  return c.json({ next: r.stage === 'full' ? 'done' : r.stage === 'mfa_pending' ? 'totp' : 'enroll' });
};

/** POST /api/auth/2fa/verify — public_guarded (login_rate_limit). */
export const authVerify2fa: RouteHandler = async (c) => {
  const r = await verifySecondFactor(c, (await body(c)).code, new Date());
  c.header('Set-Cookie', sessionCookie(r.token, r.ttl));
  return c.json({ next: 'done' });
};

/** POST /api/auth/2fa/enroll — public_guarded (login_rate_limit): بيرجع السر للمستخدم نفسه مرة واحدة. */
export const authEnrollStart: RouteHandler = async (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json(await enrollStart(c, new Date()));
};

/** POST /api/auth/2fa/enroll/confirm — public_guarded (login_rate_limit). */
export const authEnrollConfirm: RouteHandler = async (c) => {
  const r = await enrollConfirm(c, (await body(c)).code, new Date());
  if ('token' in r) c.header('Set-Cookie', sessionCookie(r.token, r.ttl));
  return c.json({ next: 'done' });
};

/** POST /api/auth/logout — public_guarded (logout_session); clears the shared full/partial cookie. */
export const authLogout: RouteHandler = async (c) => {
  const clearPortal = await endPreviewSessionOnStaffLogout(c); // a shared browser must not keep a portal preview view after the owner signs out
  await logout(c, new Date());
  c.header('Set-Cookie', clearSessionCookie());
  if (clearPortal) c.header('Set-Cookie', clearPortal, { append: true });
  return c.json({ ok: true });
};

/** GET /api/auth/me — account.self: بياناتي + صلاحياتي (الواجهة بتخفي اللي مش ليه؛ الـ API هو اللي بيمنع). */
export const authMe: RouteHandler = async (c) => {
  const me = await getUserView(c.env.DB, meId(c));
  if (!me) throw new ApiError('unauthorized', 'login required');
  return c.json({ user: me, permissions: Object.keys(ROLE_GRANTS[me.role]) });
};

/** POST /api/auth/password — account.self. */
export const authChangePassword: RouteHandler = async (c) => {
  const now = new Date();
  await changeOwnPassword(c.env.DB, c.var.tx, c.req.raw, meId(c), await currentSessionId(c, now), await body(c), now);
  return c.json({ ok: true });
};

// ---------- المستخدمين (users.manage = المالك بس) ----------
export const usersList: RouteHandler = async (c) => c.json({ users: await listUsers(c.env.DB, c.req.query('limit')) });
// t22 audit: a service token with users.manage must never create or manage OWNER accounts (token theft = owner takeover).
const requireHumanForOwner = async (c: Parameters<RouteHandler>[0], targetId?: string, bodyRole?: unknown) => {
  if (c.var.principal?.kind === 'user') return;
  const role = bodyRole ?? (targetId ? (await c.env.DB.prepare('SELECT COALESCE(role_key, role) AS role FROM users WHERE id = ?1 AND deleted_at IS NULL').bind(targetId).first<{ role: string }>())?.role : undefined);
  if (role === 'owner') throw new ApiError('forbidden', 'owner accounts require a signed-in user, not a service token');
};
export const usersCreate: RouteHandler = async (c) => {
  const b = await body(c);
  await requireHumanForOwner(c, undefined, (b as Record<string, unknown>).role);
  return c.json({ user: await createUser(c.env.DB, c.var.tx, b, new Date()) }, 201);
};
export const usersUpdate: RouteHandler = async (c) => {
  await requireHumanForOwner(c, c.req.param('id')!);
  return c.json({ user: await updateUser(c.env.DB, c.var.tx, meId(c), c.req.param('id')!, await body(c), new Date()) });
};
/** الإدارة بتصدر كود استعادة مرة واحدة — مبتحطش كلمة سر لحد (تشديد أمني، بند الاستعادة ١). الكود بيظهر في الرد ده بس. */
export const usersIssueResetCode: RouteHandler = async (c) => {
  await requireHumanForOwner(c, c.req.param('id')!);
  const now = new Date();
  const issued = await issueResetCode(c.env.DB, c.var.tx, meId(c), await currentSessionId(c, now), c.req.raw, c.req.param('id')!, now);
  return c.json(issued);
};
export const authRedeemResetCode: RouteHandler = async (c) => {
  await redeemResetCode(c.env.DB, c.var.tx, c.env, c.req.raw, await body(c), new Date());
  return c.json({ ok: true });
};
/** «نسيت كلمة السر»: رد محايد دائمًا؛ لو الإيميل مسجل لموظف واحد نشط يتبعتله كود على إيميله (job). */
export const authRequestPasswordReset: RouteHandler = async (c) => {
  const r = await requestPasswordReset(c.env.DB, c.var.tx, c.req.raw, await body(c), new Date());
  return c.json(r.status === 'not_found' ? { ok: true, registered: false } : r.sendIssue ? { ok: true, registered: true, send_issue: true } : { ok: true, registered: true });
};
export const usersReset2fa: RouteHandler = async (c) => {
  await requireHumanForOwner(c, c.req.param('id')!);
  await resetTwoFactor(c.env.DB, c.var.tx, c.req.param('id')!, new Date());
  return c.json({ ok: true });
};

// ---------- الأسماء المعروضة ----------
/** GET /api/settings/labels/:catalog — account.self (أي حد داخل محتاج الأسماء عشان العرض). */
export const labelsGet: RouteHandler = async (c) => c.json({ labels: await getLabels(c.env.DB, c.req.param('catalog')!) });
/** GET /api/settings/labels?catalogs=a,b,c — account.self. نفس نتيجة labelsGet لكل كتالوج، في طلب واحد (الشاشات بتطلب 6 كتالوجات مع بعض). */
export const labelsBatch: RouteHandler = async (c) => {
  const q = c.req.queries();
  if (Object.keys(q).some((k) => k !== 'catalogs' || q[k]?.length !== 1)) throw new ApiError('validation', 'invalid query parameters', 'field_unknown', 'catalogs');
  const names = [...new Set((c.req.query('catalogs') ?? '').split(',').filter(Boolean))];
  if (names.length < 1 || names.length > 20) throw new ApiError('validation', 'expected 1-20 catalogs', 'field_invalid_format', 'catalogs');
  const lists = await Promise.all(names.map((n) => getLabels(c.env.DB, n)));
  return c.json({ catalogs: Object.fromEntries(names.map((n, i) => [n, lists[i]])) });
};
/** PATCH /api/settings/labels/:catalog/:key — settings.manage. */
export const labelsSet: RouteHandler = async (c) =>
  c.json({ label: await setLabel(c.env.DB, c.var.tx, c.req.param('catalog')!, c.req.param('key')!, await body(c), new Date()) });

// ---------- الإعدادات المسجلة (حدود الخصم وخصم الأخوات وغيرها) ----------
/** GET /api/settings/config?group=finance — settings.manage، المالك والإدارة. */
export const configList: RouteHandler = async (c) => {
  const q = c.req.queries();
  if (Object.keys(q).some((k) => k !== 'group' || q[k]?.length !== 1)) throw new ApiError('validation', 'invalid query parameters');
  return c.json(await listConfig(c.env.DB, c.var.auth, c.req.query('group')));
};
/** PATCH /api/settings/config/:key — settings.manage، بسبب مكتوب وسجل تغييرات. */
export const configSet: RouteHandler = async (c) => c.json(await setConfig(c.env.DB, c.var.tx, c.var.auth, c.req.param('key')!, await body(c), new Date()));
