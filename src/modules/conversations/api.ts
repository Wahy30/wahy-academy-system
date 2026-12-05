// routes المحادثات — مفيش منطق هنا (service/connection/broadcasts). الصلاحية على كل route في module.ts.
import { ApiError } from '../../contracts/api';
import type { RouteHandler } from '../../contracts/module';
import { capBody, readJsonObject } from '../../shared/body';
import { parseInbound } from '../../integrations/respondio';
import * as s from './service';
import * as conn from './connection';
import * as b from './broadcasts';

type C = Parameters<RouteHandler>[0];
const ctx = (c: C): s.Ctx => {
  if (!c.var.auth) throw new ApiError('unauthorized', 'login required');
  return { db: c.env.DB, tx: c.var.tx, auth: c.var.auth, now: new Date() };
};
const param = (c: C, k: string) => {
  const v = c.req.param(k);
  if (!v || v.length > 64) throw new ApiError('validation', k + ' invalid');
  return v;
};
const body = (c: C) => (c.req.raw.body ? readJsonObject(c.req.raw) : Promise.resolve({} as Record<string, unknown>));
/** أخطاء الربط ثابتة — مفيش تفاصيل تشفير أو مزود في الرد. */
const secure = (run: RouteHandler): RouteHandler => async (c) => {
  try { return await run(c); } catch (e) {
    if (e instanceof ApiError) throw e.code === 'validation' || e.code === 'forbidden' || e.code === 'conflict' ? e : new ApiError(e.code, 'respond.io connection unavailable');
    throw new ApiError('internal', 'respond.io connection unavailable');
  }
};

// ===== webhook (public_guarded: التوقيع اتفحص في الـ guard) =====
export const webhook: RouteHandler = async (c) => {
  const raw = await capBody(c.req.raw);
  let payload: unknown = null;
  try { payload = JSON.parse(new TextDecoder().decode(raw ?? new Uint8Array())); } catch { return c.json({ ok: true, result: 'ignored' }); }
  const now = new Date();
  const result = await s.ingest(c.env.DB, c.var.tx, parseInbound(payload), now);
  if (c.var.tx.pending) await c.var.tx.commit();
  return c.json({ ok: true, result });
};

// ===== المحادثات =====
// قرار الإدارة 5 ديسمبر 2026 (فحص QA للمحاسب): دور المحاسب مالوش صلاحية محادثات — الشاشة مخفية عنه، والـAPI بيرفض بنفس القاعدة.
const denyAccountant = (c: C) => {
  const p = c.var.auth?.principal;
  if (p && p.kind === 'user' && p.role === 'accountant') throw new ApiError('forbidden', 'forbidden');
};
export const inbox: RouteHandler = async (c) => { denyAccountant(c); return c.json(await s.inbox(ctx(c), { view: c.req.query('view') })); };
export const thread: RouteHandler = async (c) => { denyAccountant(c); return c.json(await s.thread(ctx(c), param(c, 'familyId'))); };
export const send: RouteHandler = async (c) => c.json(await s.sendToFamily(ctx(c), param(c, 'familyId'), await readJsonObject(c.req.raw)), 202);

// ===== القوالب =====
export const templates: RouteHandler = async (c) => c.json(await s.listTemplates(c.env.DB, c.req.query('all') === '1'));
export const templateCreate: RouteHandler = async (c) => c.json(await s.createTemplate(ctx(c), await readJsonObject(c.req.raw)), 201);
export const templateUpdate: RouteHandler = async (c) => c.json(await s.updateTemplate(ctx(c), param(c, 'id'), await readJsonObject(c.req.raw)));

// ===== ربط respond.io (المالك بس، write-only) =====
export const connectionGet = secure(async (c) => c.json(await conn.connectionStatus(ctx(c), c.env)));
export const connectionSave = secure(async (c) => c.json(await conn.saveConnection(ctx(c), c.env, await readJsonObject(c.req.raw))));
export const connectionTest = secure(async (c) => c.json(await conn.queueTest(ctx(c), c.env), 202));
export const connectionDisconnect = secure(async (c) => c.json(await conn.disconnect(ctx(c), c.env)));

// ===== الشرائح والإرسال لشريحة =====
export const segments: RouteHandler = async (c) => c.json(await b.listSegments(c.env.DB));
export const segmentCreate: RouteHandler = async (c) => c.json(await b.createSegment(ctx(c), await readJsonObject(c.req.raw)), 201);
export const segmentDelete: RouteHandler = async (c) => c.json(await b.deleteSegment(ctx(c), param(c, 'id')));
export const segmentPreview: RouteHandler = async (c) => c.json(await b.previewSegment(ctx(c), param(c, 'id'), await readJsonObject(c.req.raw)));
export const broadcasts: RouteHandler = async (c) => c.json(await b.listBroadcasts(c.env.DB));
export const broadcastGet: RouteHandler = async (c) => c.json(await b.broadcastDetail(ctx(c), param(c, 'id')));
export const broadcastCreate: RouteHandler = async (c) => c.json(await b.createBroadcast(ctx(c), await readJsonObject(c.req.raw)), 201);
export const broadcastApprove: RouteHandler = async (c) => c.json(await b.approveBroadcast(ctx(c), param(c, 'id'), await body(c)), 202);
export const broadcastCancel: RouteHandler = async (c) => c.json(await b.cancelBroadcast(ctx(c), param(c, 'id')));
