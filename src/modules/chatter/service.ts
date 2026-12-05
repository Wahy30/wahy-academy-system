// الشاتر الموحد (طلب أحمد 3 ديسمبر 2026): جدول رسائل واحد لكل الكيانات، مدموج مع سجل التدقيق الموجود.
// - `kind` تلات قيم بس: message (رسالة بشرية) · note (ملاحظة داخلية) · system (صف مولّد آليًا).
// - صفوف `system` بتتولد في **نفس ترانزاكشن** الإجراء اللي بتوصفه (اعتماد/إلغاء/سداد) عن طريق `systemRow()` —
//   اللي بتنده عليها وحدة تانية وتمرّرها لـ`ctx.tx.run` بتاعها، فالشارد مبيبقاش كذاب لو الإجراء فشل.
// - `meta` بيانات منظمة مش نص حر: `[{field,label,from,to}]` للعرض بنفس شكل أودو وتقدر تتقري آليًا.
// - الشاتر مش لحظي (مفيش bus): الواجهة بتعيد الجلب بعد كل إجراء.
import { ApiError, type Authorization } from '../../contracts/api';
import { scopeFor, type Permission } from '../../contracts/permissions';
import type { AuditEntry, Tx } from '../../contracts/module';
import { ulid } from '../../shared/ulid';

export const ENTITY_TYPES = ['invoice', 'invoice_draft', 'family', 'child', 'subscription', 'trial', 'teacher', 'payment', 'credit_note'] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];
export const KINDS = ['message', 'note', 'system'] as const;
export type Kind = (typeof KINDS)[number];
export const BODY_MAX = 4000;

/** صلاحية القراءة/الكتابة لكل نوع كيان — نفس صلاحيات الشاشة اللي بيعرضها، مش صلاحية شاتر منفصلة تفتح باب أوسع. */
const DOMAIN: Record<EntityType, { read: Permission; post: Permission }> = {
  invoice: { read: 'billing.read', post: 'billing.notes' },
  invoice_draft: { read: 'billing.read', post: 'billing.notes' },
  payment: { read: 'billing.read', post: 'billing.notes' },
  credit_note: { read: 'billing.read', post: 'billing.notes' },
  family: { read: 'families.read', post: 'families.write' },
  child: { read: 'families.read', post: 'families.write' },
  subscription: { read: 'subscriptions.read', post: 'subscriptions.write' },
  trial: { read: 'trials.read', post: 'trials.write' },
  teacher: { read: 'teachers.read', post: 'teachers.write' },
};

export interface Ctx { db: D1Database; tx: Tx; auth: Authorization; now: Date }
export interface MetaField { field: string; label: string; from: string | null; to: string | null }
export interface Message {
  id: string; entity_type: EntityType; entity_id: string; kind: Kind; body: string;
  meta: MetaField[] | null; author: string; author_name: string | null; created_at: string;
}

const isEntityType = (x: unknown): x is EntityType => typeof x === 'string' && (ENTITY_TYPES as readonly string[]).includes(x);
const idOk = (x: unknown): x is string => typeof x === 'string' && x.length >= 1 && x.length <= 64 && /^[A-Za-z0-9:_-]+$/.test(x);

function requireScope(auth: Authorization, permission: Permission) {
  const scope = auth.principal.kind === 'user' ? scopeFor(auth.principal.role, permission) : 'all';
  if (!scope) throw new ApiError('forbidden', `role lacks "${permission}"`, 'not_permitted');
  return scope;
}

export function canRead(auth: Authorization, entityType: EntityType): boolean {
  try { requireScope(auth, DOMAIN[entityType].read); return true; } catch { return false; }
}
export function canPost(auth: Authorization, entityType: EntityType): boolean {
  try { requireScope(auth, DOMAIN[entityType].post); return true; } catch { return false; }
}

export function parseTarget(entityType: unknown, entityId: unknown): { entityType: EntityType; entityId: string } {
  if (!isEntityType(entityType)) throw new ApiError('validation', 'unknown entity type', 'field_invalid_format', 'entity_type');
  if (!idOk(entityId)) throw new ApiError('validation', 'invalid entity id', 'field_invalid_format', 'entity_id');
  return { entityType, entityId };
}

/** الأكواد المسموحة لصفوف النظام — النص العربي بيتولد هنا، مفيش نص حر من بره. */
const SYSTEM_BODIES = {
  'invoice.created': 'تم إنشاء فاتورة',
} as const;
export type SystemCode = keyof typeof SYSTEM_BODIES;
/** الوحدات المسموح لها تكتب صف نظام — بتتسجل هنا، مش أي موديول بيقدر. */
const SYSTEM_SOURCES = ['billing'] as const;
export type SystemSource = (typeof SYSTEM_SOURCES)[number];

/**
 * **الدالة الوحيدة** اللي وحدات تانية بتضيف بيها صف نظام في الشاتر، جوه ترانزاكشن الإجراء نفسه.
 * مفيش SQL خام من بره: الكود والنص والمصدر كلهم متحققين هنا، و`created_by` بيبقى اسم الوحدة مش اسم المستخدم.
 */
export function appendSystemMessage(tx: Tx, payload: unknown): { id: string } {
  const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const code = p.code as SystemCode;
  if (!Object.prototype.hasOwnProperty.call(SYSTEM_BODIES, code)) throw new Error('unknown system chatter code');
  const source = p.source as SystemSource;
  if (!(SYSTEM_SOURCES as readonly string[]).includes(source)) throw new Error('unknown system chatter source');
  if (!isEntityType(p.entityType)) throw new Error('unknown chatter entity type');
  if (!idOk(p.entityId)) throw new Error('invalid chatter entity id');
  const meta = p.meta === undefined || p.meta === null ? null : p.meta as MetaField[];
  if (meta !== null && (!Array.isArray(meta) || meta.some((m) => !m || typeof m.field !== 'string' || typeof m.label !== 'string'))) throw new Error('invalid chatter meta');
  const at = typeof p.at === 'string' ? p.at : new Date().toISOString();
  const id = ulid(), body = SYSTEM_BODIES[code];
  tx.run(
    'INSERT INTO entity_messages(id,entity_type,entity_id,kind,body,meta_json,created_by,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8) ON CONFLICT DO NOTHING',
    [id, p.entityType, p.entityId, 'system', body, meta && meta.length ? JSON.stringify(meta) : null, 'module:' + source, at],
    { entity: 'entity_messages', entityId: id, action: 'create', after: { entity_type: p.entityType, entity_id: p.entityId, kind: 'system', code } },
  );
  return { id };
}

/** قراءة الخط الزمني — الأحدث الأول، بحد أقصى 200، وpagination بـbefore (created_at+id). */
export async function list(ctx: Ctx, entityType: EntityType, entityId: string, before?: string | null, limit = 50): Promise<{ rows: Message[]; next: string | null }> {
  requireScope(ctx.auth, DOMAIN[entityType].read);
  const take = Math.min(Math.max(Number.isSafeInteger(limit) ? limit : 50, 1), 200);
  const rows = (await ctx.db.prepare(
    `SELECT m.id,m.entity_type,m.entity_id,m.kind,m.body,m.meta_json,m.created_by AS author,m.created_at,
            CASE WHEN m.created_by GLOB 'user:*' THEN (SELECT u.name FROM users u WHERE u.id = substr(m.created_by,6)) ELSE NULL END AS author_name
       FROM entity_messages m
      WHERE m.entity_type=?1 AND m.entity_id=?2 ${before ? 'AND (m.created_at, m.id) < (?3, ?4)' : ''}
      ORDER BY m.created_at DESC, m.id DESC LIMIT ?${before ? '5' : '3'}`,
  ).bind(...(before ? [entityType, entityId, before.slice(0, 40), before.slice(41), take + 1] : [entityType, entityId, take + 1])).all<{
    id: string; entity_type: EntityType; entity_id: string; kind: Kind; body: string; meta_json: string | null;
    author: string; created_at: string; author_name: string | null;
  }>()).results;
  const page = rows.slice(0, take);
  return {
    rows: page.map((r) => ({ id: r.id, entity_type: r.entity_type, entity_id: r.entity_id, kind: r.kind, body: r.body, meta: r.meta_json ? JSON.parse(r.meta_json) as MetaField[] : null, author: r.author, author_name: r.author_name, created_at: r.created_at })),
    next: rows.length > take ? page.at(-1)!.created_at + '|' + page.at(-1)!.id : null,
  };
}

/** كتابة رسالة أو ملاحظة بشرية. الرسالة والملاحظة نفس الجدول وفرقهم `kind` (زي mail.mt_comment / mail.mt_note). */
export async function post(ctx: Ctx, entityType: EntityType, entityId: string, input: { kind?: unknown; body?: unknown }): Promise<Message> {
  requireScope(ctx.auth, DOMAIN[entityType].post);
  const kind = input.kind ?? 'message';
  if (kind !== 'message' && kind !== 'note') throw new ApiError('validation', 'kind must be message or note', 'field_invalid_format', 'kind');
  const raw = typeof input.body === 'string' ? input.body.trim() : '';
  if (!raw) throw new ApiError('validation', 'body is required', 'field_required', 'body');
  if (raw.length > BODY_MAX) throw new ApiError('validation', 'body is too long', 'field_invalid_format', 'body');
  const id = ulid(), at = ctx.now.toISOString();
  ctx.tx.run('INSERT INTO entity_messages(id,entity_type,entity_id,kind,body,meta_json,created_by,created_at) VALUES(?1,?2,?3,?4,?5,NULL,?6,?7)',
    [id, entityType, entityId, kind, raw, ctx.tx.actor, at],
    { entity: 'entity_messages', entityId: id, action: 'create', after: { entity_type: entityType, entity_id: entityId, kind } });
  await ctx.tx.commit();
  return { id, entity_type: entityType, entity_id: entityId, kind, body: raw, meta: null, author: ctx.tx.actor, author_name: null, created_at: at };
}
