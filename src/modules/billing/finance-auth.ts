// Finance screens integration authorization (docs/CLAUDE-CODE-API-REQUESTS.md AC-G01/AC-G02). Pilot only, owner unconfirmed.
// The route key alone is never enough: every administrative handler re-checks the full grant set of the real principal,
// builds a billing.recordPayment/all service context only after that check, and then runs ledgerAuth (live users row).
import { ApiError, type ApiErrorReason, type Authorization } from '../../contracts/api';
import type { RouteHandler, Tx } from '../../contracts/module';
import { scopeFor, type Permission } from '../../contracts/permissions';
import type { Role } from '../../contracts/types';
import { TEACHER_IDS_OF_USER_SQL } from '../teachers/queries';
import { ledgerAuth } from './ledger-common';
import { invalid, isId } from './validation';
import type { Ctx } from './service';

type C = Parameters<RouteHandler>[0];
export interface Gate { route: Permission[]; grants: Permission[]; roles: Role[]; ownerOnly: boolean; anyRole?: boolean }
/** I invoice · E expense (addendum: route key billing.recordPayment, not payroll.manage) · A manual ad spend (owner only) · PR/PW payroll admin. */
export const GATES = {
  I: { route: ['billing.recordPayment'], grants: ['billing.read', 'billing.recordPayment'], roles: ['owner', 'admin'], ownerOnly: false },
  /** IR: قراءة حالة الشهر والعدّادات — صلاحية قراءة بس (المحاسب يقرأ، والإقفال والفتح على Gate L للمالك). roles فاضية = أي دور عنده الـgrants. */
  IR: { route: ['billing.read', 'billing.recordPayment'], grants: ['billing.read'], roles: [], ownerOnly: false },
  /** C: invoice void / credit note corrections (spec §11) — same effective access as I. */
  C: { route: ['billing.recordPayment'], grants: ['billing.read', 'billing.recordPayment'], roles: ['owner', 'admin'], ownerOnly: false },
  E: { route: ['billing.recordPayment'], grants: ['billing.read', 'billing.recordPayment'], roles: ['owner', 'admin'], ownerOnly: false },
  /** QA-I31 (ruling relayed by the parent): admin may READ the manual ad-spend accounts; every write stays gate A (owner only). */
  AR: { route: ['adSpend.read'], grants: ['adSpend.read', 'billing.recordPayment'], roles: ['owner', 'admin'], ownerOnly: false },
  A: { route: ['adSpend.read', 'adSpend.manage'], grants: ['adSpend.read', 'adSpend.manage', 'billing.recordPayment'], roles: ['owner'], ownerOnly: true },
  PR: { route: ['payroll.read'], grants: ['payroll.read', 'billing.recordPayment'], roles: ['owner', 'admin'], ownerOnly: false },
  /** V: void / return-to-draft of an issued invoice (Ahmed option A, 1:06 ص) — explicit permission, owner + admin. */
  V: { route: ['billing.voidInvoice'], grants: ['billing.read', 'billing.recordPayment', 'billing.voidInvoice'], roles: ['owner', 'admin'], ownerOnly: false },
  /** AC: قراءة دليل الحسابات — قرار 5 ديسمبر 2026 (تصويت 4-0): المالك والمحاسب. الكتابة والإعدادات Gate L للمالك. */
  AC: { route: ['billing.recordPayment'], grants: ['billing.read', 'billing.recordPayment'], roles: ['owner', 'accountant'], ownerOnly: false, anyRole: true },
  /** AF: قراءة أسعار الصرف — المالك والمحاسب (قرار 5 ديسمبر: الإدارة من باقي الأدوار، مخفية وممنوعة 403)؛ تعديل السعر وإعادة الترقيم Gate L للمالك. */
  AF: { route: ['billing.recordPayment'], grants: ['billing.read', 'billing.recordPayment'], roles: ['owner', 'accountant'], ownerOnly: false, anyRole: true },
  /** L: ledger source switches (A05) — owner only, human session, audited by the service. */
  L: { route: ['billing.recordPayment'], grants: ['billing.read', 'billing.recordPayment'], roles: ['owner'], ownerOnly: true },
  PW: { route: ['payroll.manage'], grants: ['payroll.read', 'payroll.manage', 'billing.recordPayment'], roles: ['owner', 'admin'], ownerOnly: false },
  /** X: تصدير دفتر الحركات — مفتاح صلاحية لوحده `export.full` (قرار أحمد)، بنفس بوابة قراءة الدفتر. */
  X: { route: ['export.full'], grants: ['billing.read', 'billing.recordPayment'], roles: ['owner', 'admin'], ownerOnly: false },
} as const satisfies Record<string, Gate>;
export type GateName = keyof typeof GATES;
const denied = (): never => { throw new ApiError('forbidden', 'ledger administration required'); };
export const notFound = (message: string, reason?: ApiErrorReason): never => { throw new ApiError('not_found', message, reason); };

function routeAuth(c: C): Authorization {
  const auth = c.var.auth;
  if (!auth) throw new ApiError('unauthorized', 'login required');
  return auth;
}
/** Pure gate check (unit-testable layer by layer): route key, scope all, human role, every grant on the real role. No DB access. */
export function assertGate(gate: Gate, auth: Authorization, lookup: (role: Role, p: Permission) => string | null = scopeFor) {
  const p = auth.principal;
  if (p.kind !== 'user') return denied();
  if (!gate.route.includes(auth.permission)) return denied();
  if (auth.scope !== 'all') return denied();
  if (gate.roles.length > 0 && !gate.roles.includes(p.role)) return denied();
  for (const g of gate.grants) if (lookup(p.role, g) !== 'all') return denied();
  return p;
}
/** Administrative finance context: gate verified on the real principal, then live ledgerAuth (ownerOnly per gate) before any financial read. */
export async function gateCtx(c: C, gate: Gate, lookup?: (role: Role, p: Permission) => string | null): Promise<Ctx> {
  const p = assertGate(gate, routeAuth(c), lookup);
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  const ctx: Ctx = { db: c.env.DB, tx: c.var.tx, now: new Date(), appEnv:c.env.APP_ENV, auth: { principal: p, permission: 'billing.recordPayment', scope: 'all' } };
  await ledgerAuth(ctx, gate.ownerOnly, false, gate.anyRole === true);
  return ctx;
}
export const financeCtx = (c: C, name: GateName) => gateCtx(c, GATES[name]);
/** قراءة مالية: نفس بوابة الصلاحية من غير شرط الدور ومن غير ledgerAuth الإداري — الخدمة نفسها بتفحص المستخدم الحقيقي (ledgerAuth anyRole). */
export async function financeReadCtx(c: C, name: GateName, lookup?: (role: Role, p: Permission) => string | null): Promise<Ctx> {
  const p = assertGate(GATES[name], routeAuth(c), lookup);
  return { db: c.env.DB, tx: c.var.tx, now: new Date(), appEnv: c.env.APP_ENV, auth: { principal: p, permission: 'billing.recordPayment', scope: 'all' } };
}
// م229 (رِلي المنسق 3:21:01 م، بند 4): سياق مرتبات العاملين بصلاحية payroll.* — gate زي المدرسين بس الـ ctx نفسه payroll مش billing.
export async function staffPayrollCtx(c: C, write: boolean): Promise<Ctx> {
  const p = assertGate(write ? GATES.PW : GATES.PR, routeAuth(c));
  return { db: c.env.DB, tx: c.var.tx, now: new Date(), appEnv: c.env.APP_ENV, auth: { principal: p, permission: write ? 'payroll.manage' : 'payroll.read', scope: 'all' } };
}

/** GET handlers run on a read-only Tx; services that stage read assertions (discountPolicy) get a discard shim, never committed. */
export function readShim(ctx: Ctx): Ctx {
  const actor = ctx.tx.actor, no = (): never => { throw new ApiError('internal', 'internal error'); };
  const tx: Tx = { actor, pending: 0, assert() { return tx; }, run: no, expect: no, emit: no, enqueueJob: no, commit: no } as unknown as Tx;
  return { ...ctx, tx };
}
const OWN_USER = "SELECT 1 FROM users WHERE id=?1 AND role='teacher' AND active=1 AND deleted_at IS NULL";
const OPEN_SUSPENSION = 'SELECT 1 FROM teacher_suspensions WHERE user_id=?1 AND lifted_at IS NULL AND deleted_at IS NULL LIMIT 1';
/** PO: teacher-own payroll. Never ledgerAuth and never a fabricated admin principal; teacher_id comes from the session only. */
export async function ownTeacher(c: C, lookup: (role: Role, p: Permission) => string | null = scopeFor): Promise<{ db: D1Database; teacherId: string }> {
  const auth = routeAuth(c), p = auth.principal;
  if (p.kind !== 'user' || p.role !== 'teacher' || auth.permission !== 'payroll.read' || auth.scope !== 'own' || lookup(p.role, 'payroll.read') !== 'own') return denied();
  const db = c.env.DB;
  if (!await db.prepare(OWN_USER).bind(p.userId).first() || await db.prepare(OPEN_SUSPENSION).bind(p.userId).first()) return denied();
  const rows = (await db.prepare(TEACHER_IDS_OF_USER_SQL + ' LIMIT 2').bind(p.userId).all<{ id: string }>()).results;
  if (rows.length !== 1) return notFound('linked teacher profile unavailable');
  return { db, teacherId: rows[0]!.id };
}
export function pathId(c: C): string { const id = c.req.param('id'); if (!isId(id)) return invalid('invalid path id'); return id; }
export function noQuery(c: C, allowed: readonly string[] = []) {
  const q = c.req.queries();
  if (Object.keys(q).some((k) => !allowed.includes(k) || q[k]?.length !== 1)) return invalid('invalid query parameters');
  return q;
}
export function body(v: unknown): Record<string, unknown> { if (!v || typeof v !== 'object' || Array.isArray(v)) return invalid('invalid request body'); return v as Record<string, unknown>; }
/** AC-G03: inject the trusted path id; a body id, if the contract carries one, must match exactly. */
export function bindId(v: Record<string, unknown>, field: string, id: string, required: boolean) {
  if (Object.prototype.hasOwnProperty.call(v, field)) { if (v[field] !== id) return invalid('path and body id differ'); }
  else if (required) return invalid(field + ' required');
  return { ...v, [field]: id };
}
