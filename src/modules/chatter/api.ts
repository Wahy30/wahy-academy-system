// REST → service (مفيش منطق هنا). الصلاحية الدقيقة لكل نوع كيان بتتفحص في الـ service نفسه.
import { ApiError } from '../../contracts/api';
import type { RouteHandler } from '../../contracts/module';
import { readJsonObject } from '../../shared/body';
import * as s from './service';

type C = Parameters<RouteHandler>[0];
const ctx = (c: C): s.Ctx => { if (!c.var.auth) throw new ApiError('unauthorized', 'login required'); return { db: c.env.DB, tx: c.var.tx, auth: c.var.auth, now: new Date() }; };
const secure = (run: RouteHandler): RouteHandler => async (c) => { c.header('Cache-Control', 'no-store'); return run(c); };

export const list = secure(async (c) => {
  const t = s.parseTarget(c.req.param('entityType'), c.req.param('entityId'));
  const limit = Number(c.req.query('limit') ?? 50);
  return c.json(await s.list(ctx(c), t.entityType, t.entityId, c.req.query('before') ?? null, limit));
});

export const post = secure(async (c) => {
  const t = s.parseTarget(c.req.param('entityType'), c.req.param('entityId'));
  return c.json(await s.post(ctx(c), t.entityType, t.entityId, await readJsonObject(c.req.raw)), 201);
});
