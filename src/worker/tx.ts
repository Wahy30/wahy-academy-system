// تنفيذ Tx (src/contracts/module.ts): كل الكتابات + audit + outbox في db.batch() واحد.
import type { AuditEntry, ModuleDef, Tx } from '../contracts/module';
import { auditReason } from './audit-reason';
import { MAX_EVENT_ATTEMPTS, type EventName, type EventPayloads } from '../contracts/events';
import type { ActorRef, Ulid } from '../contracts/types';
import { isUlid, ulid } from '../shared/ulid';
import { isIsoDate } from '../shared/time';
import { ApiError } from '../contracts/api';
import { findPersonalKey } from './personal-fields';

/** الجداول اللي الوحدة تقدر تكتب فيها: بتاعتها + الجداول المشتركة اللي بتتكتب بدالة الوحدة المالكة (`appends`). */
const writable = (m: Pick<ModuleDef, 'tables' | 'appends'>): string[] => [...m.tables, ...(m.appends ?? []).map((a) => a.table)].map((t) => t.toLowerCase());

/**
 * استثناءات الـ audit (كتابات بنية تحتية مش «مين عدّل إيه»، فمبتسجلش audit_log):
 * - outbox: حالة الأحداث (events.status/attempts/locked_until) وعلامات event_handlers_done — الـ events نفسه هو السجل.
 * - jobs: تقدم الـ cursor والـ lease والمحاولات (إنشاء الـ job نفسه بيتسجل audit).
 * - heartbeat الـ Cron: settings `system.cron.last_run.*` كل ٥ دقايق.
 * أي كتابة بيزنس (من route أو handler أو job أو daily hook) بتعدي على tx.run وعليها audit إجباري.
 */

/** جداول البنية التحتية — محدش يكتب فيها بـ tx.run، حتى لو ادعاها. */
export const INFRA_TABLES = ['events', 'event_handlers_done', 'audit_log', 'audit_redactions', 'tx_guards'] as const;

const IDENT = /^[a-z_][a-z0-9_]*$/;
/** تأكيد فشل tx.expect — بيتحول لـ conflict (migration 0007: tx_guards.ok NOT NULL). */
export const isGuardViolation = (e: unknown) => /NOT NULL constraint failed: tx_guards/i.test(String((e as Error)?.message ?? e));

const WRITE_TARGET = /^\s*(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+["`[]?(\w+)/i;

/** اسم الجدول اللي الـ SQL بيكتب فيه، أو null لو مش جملة كتابة بسيطة. */
export function writeTarget(sql: string): string | null {
  const m = WRITE_TARGET.exec(sql);
  return m ? m[1]!.toLowerCase() : null;
}

export class TxError extends Error {}

export interface TxOptions {
  db: D1Database;
  module: Pick<ModuleDef, 'name' | 'tables' | 'emits'>;
  actor: ActorRef;
  userId?: string | null;
  requestId?: string | null;
  now?: () => Date;
  /** GET: أي كتابة = خطأ برمجي. */
  readOnly?: boolean;
  /** handlers/jobs/daily: الـ runtime بس اللي يعمل commit (commitByRuntime). */
  runtimeCommitOnly?: boolean;
  /** بيتنادى بعد commit ناجح بالأحداث اللي اتكتبت (عشان الـ dispatcher). */
  onCommitted?: (eventIds: Ulid[]) => void;
  /** Ahmed 29 Nov 2026: jobs enqueued in this tx, after a successful commit (so a short job can start right after the reply). */
  onJobsCommitted?: (jobs: { id: Ulid; type: string }[]) => void;
}

export class TxImpl implements Tx {
  readonly actor: ActorRef;
  private stmts: D1PreparedStatement[] = [];
  private guards: D1PreparedStatement[] = [];
  private eventIds: Ulid[] = [];
  private jobIds: { id: Ulid; type: string }[] = [];
  private writes = 0;
  private audits = 0;
  private done = false;

  constructor(private readonly o: TxOptions) {
    this.actor = o.actor;
  }

  get pending(): number {
    return this.done ? 0 : this.writes;
  }
  get committed(): boolean {
    return this.done;
  }
  /** عدد سطور audit اللي اتكتبت أو مستنية. */
  get auditCount(): number {
    return this.audits;
  }

  private nowIso(): string {
    return (this.o.now?.() ?? new Date()).toISOString();
  }

  private guard(): void {
    if (this.done) throw new TxError('tx already committed');
    if (this.o.readOnly) throw new TxError('write attempted in a read-only (GET) request');
  }

  run(sql: string, params: readonly unknown[], audit: AuditEntry): Tx {
    this.guard();
    const table = writeTarget(sql);
    if (!table) throw new TxError(`tx.run accepts a single INSERT/UPDATE/DELETE statement only: ${sql.slice(0, 60)}`);
    if ((INFRA_TABLES as readonly string[]).includes(table)) throw new TxError(`table "${table}" is infrastructure-only`);
    if (!writable(this.o.module).includes(table)) {
      throw new TxError(`module "${this.o.module.name}" cannot write table "${table}"`);
    }
    if (!audit || !audit.entity || !audit.entityId || !audit.action) throw new TxError('every write needs an audit entry');
    this.stmts.push(this.o.db.prepare(sql).bind(...params));
    this.pushAudit(audit);
    this.writes++;
    return this;
  }

  audit(entry: AuditEntry): Tx {
    this.guard();
    if (!entry || !entry.entity || !entry.entityId || !entry.action) throw new TxError('every audit entry needs entity, entityId and action');
    this.pushAudit(entry);
    return this;
  }

  /**
   * شرط قراءة بس جوه نفس الـ batch (مراجعة ChatGPT ب): لو الـ SELECT مرجعش ولا صف وقت الـ commit ← الـ batch كله يترفض.
   * لأي جدول (القراءة مسموحة بين الوحدات) — مثلًا «الكارت النهائي لسه مش مدموج» قبل ما وحدة تنقل صفوفها ليه.
   * الـ SQL لازم يبقى SELECT واحد من غير `;` (مفيش كتابة).
   */
  assert(selectSql: string, params: readonly unknown[]): Tx {
    this.guard();
    if (!/^\s*SELECT\b/i.test(selectSql) || selectSql.includes(';') || /\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|CREATE|ATTACH|PRAGMA)\b/i.test(selectSql)) {
      throw new TxError('tx.assert accepts a single read-only SELECT');
    }
    this.guards.push(this.o.db.prepare(`INSERT INTO tx_guards (ok) SELECT NULL WHERE NOT EXISTS (${selectSql})`).bind(...params));
    return this;
  }

  assertAfter(selectSql: string, params: readonly unknown[]): Tx {
    this.guard();
    if (!/^\s*SELECT\b/i.test(selectSql) || selectSql.includes(';') || /\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|CREATE|ATTACH|PRAGMA)\b/i.test(selectSql)) {
      throw new TxError('tx.assertAfter accepts a single read-only SELECT');
    }
    this.stmts.push(this.o.db.prepare(`INSERT INTO tx_guards (ok) SELECT NULL WHERE NOT EXISTS (${selectSql})`).bind(...params));
    return this;
  }

  expect(table: string, id: string, expectedUpdatedAt: string): Tx {
    this.guard();
    const t = table.toLowerCase();
    if (!IDENT.test(t) || !writable(this.o.module).includes(t)) {
      throw new TxError(`module "${this.o.module.name}" cannot expect on table "${table}"`);
    }
    // صف مش موجود/اتغير/اتمسح ← INSERT NULL في عمود NOT NULL ← الـ batch كله يترفض.
    this.guards.push(
      this.o.db
        .prepare(`INSERT INTO tx_guards (ok) SELECT NULL WHERE NOT EXISTS (SELECT 1 FROM ${t} WHERE id = ?1 AND updated_at = ?2 AND deleted_at IS NULL)`)
        .bind(id, expectedUpdatedAt),
    );
    return this;
  }

  emit<N extends EventName>(name: N, payload: EventPayloads[N]): Ulid {
    this.guard();
    // الحمولة = معرفات ومفاتيح بس (events.ts) — ممنوع أي بيانات شخصية في events.payload_json.
    const pii = findPersonalKey(payload);
    if (pii) throw new TxError(`event "${name}" payload has a personal field at ${pii}`);
    if (!this.o.module.emits.includes(name)) throw new TxError(`module "${this.o.module.name}" does not declare emit "${name}"`);
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    // Reject obvious free text/contact strings at serialization; keep legacy IDs, keys, ISO dates and numeric facts.
    // This is a lexical guard, not full event-schema validation or a guarantee of anonymity.
    const serialized = JSON.stringify(payload, (_key, value: unknown) => {
      if (typeof value === 'string' && (!value || !/^[A-Za-z0-9]/.test(value) || /[^A-Za-z0-9_.:-]/.test(value) || (/^[0-9.-]+$/.test(value) && value.replace(/\D/g, '').length >= 7 && !isIsoDate(value) && !isUlid(value)))) {
        throw new TxError('event payload contains an unsafe string value');
      }
      return value;
    });
    const id = ulid();
    const now = this.nowIso();
    this.stmts.push(
      this.o.db
        .prepare(
          `INSERT INTO events (id, name, payload_json, emitted_by, at, status, attempts, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, 'pending', 0, ?5)`,
        )
        .bind(id, name, serialized, this.actor, now),
    );
    this.eventIds.push(id);
    this.writes++;
    return id;
  }

  enqueueJob(type: string, payload?: unknown): Ulid {
    this.guard();
    // قرار مهمة ٣: حمولة الـ job مراجع بس (ids / import id)، مش صفوف فيها بيانات شخصية.
    const pii = findPersonalKey(payload);
    if (pii) throw new TxError(`job "${type}" payload has a personal field at ${pii}`);
    const id = ulid();
    const now = this.nowIso();
    this.stmts.push(
      this.o.db
        .prepare(
          `INSERT INTO jobs (id, type, payload_json, cursor, status, progress, attempts, created_at, created_by, updated_at)
           VALUES (?1, ?2, ?3, NULL, 'queued', 0, 0, ?4, ?5, ?4)`,
        )
        .bind(id, type, payload === undefined ? null : JSON.stringify(payload), now, this.actor),
    );
    this.pushAudit({ entity: 'jobs', entityId: id, action: 'create', after: { type, payload } });
    this.jobIds.push({ id, type });
    this.writes++;
    return id;
  }

  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  async requeueDeadEvent(id: Ulid): Promise<void> {
    this.guard();
    const db = this.o.db, userId = this.o.userId;
    if (this.o.module.name !== 'core' || !userId || this.actor !== 'user:' + userId || this.o.runtimeCommitOnly) throw new ApiError('forbidden', 'للإدارة والمالك فقط');
    const staff = "SELECT 1 FROM users WHERE id=?1 AND active=1 AND deleted_at IS NULL AND role IN ('owner','admin')";
    if (!await db.prepare(staff).bind(userId).first()) throw new ApiError('forbidden', 'للإدارة والمالك فقط');
    const row = await db.prepare('SELECT status, attempts, locked_until, updated_at, failure_kind, json_valid(payload_json) AS valid_payload FROM events WHERE id=?1').bind(id).first<{status:string; attempts:number; locked_until:string|null; updated_at:string; failure_kind:string|null; valid_payload:number}>();
    if (!row) throw new ApiError('not_found', 'الحدث غير متاح');
    if (row.status !== 'failed' || row.attempts < MAX_EVENT_ATTEMPTS) throw new ApiError('conflict', 'الحدث مش فشل نهائي');
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    const now = this.nowIso();
    if (row.locked_until !== null && row.locked_until > now) throw new ApiError('conflict', 'locked by a running worker');
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    if (row.failure_kind === 'invalid_payload' || row.valid_payload !== 1) throw new ApiError('conflict', 'بيانات الحدث غير صالحة لإعادة التشغيل');
    this.assert(staff, [userId]);
    this.assert("SELECT 1 FROM events WHERE id=?1 AND status='failed' AND attempts=?2 AND updated_at=?3 AND locked_until IS ?4 AND (locked_until IS NULL OR locked_until<=?5) AND failure_kind IS NOT 'invalid_payload' AND json_valid(payload_json)=1", [id,row.attempts,row.updated_at,row.locked_until,now]);
    this.stmts.push(db.prepare("UPDATE events SET status='pending', attempts=0, locked_until=NULL, next_attempt_at=NULL, last_error=NULL, failure_kind=NULL, updated_at=?2 WHERE id=?1").bind(id,this.nowIso()));
    this.pushAudit({entity:'events',entityId:id,action:'requeue',before:{status:row.status,attempts:row.attempts},after:{status:'pending',attempts:0}});
    this.writes++;
  }

  /** للبنية التحتية بس (علامة «اتنفذ»، تقدم الـ job، مهمة تنبيه). */
  addInfra(...stmts: D1PreparedStatement[]): void {
    if (this.done) throw new TxError('tx already committed');
    this.stmts.push(...stmts);
  }

  async commit(): Promise<{ eventIds: Ulid[] }> {
    if (this.o.runtimeCommitOnly) {
      throw new TxError('commit() is owned by the dispatcher/runner — handlers, jobs and daily hooks must not commit');
    }
    return this.commitByRuntime();
  }

  /**
   * بعد ما الـ batch كله يفشل (مفيش أي كتابة ولا audit ولا حدث) — تصفير يسمح بمحاولة تانية في نفس الطلب.
   * 0140 (دوت 11:43 م، نقطة ٣): إعادة المحاولة عند تعارض رقم عابر محتاجة tx جديد، والطلب عنده tx واحد.
   */
  resetAfterFailedCommit(): void {
    if (!this.done) return;
    this.done = false;
    this.stmts.length = 0; this.guards.length = 0; this.eventIds.length = 0; this.jobIds.length = 0;
    this.writes = 0; this.audits = 0;
  }

  /** للـ dispatcher والـ jobs runner والـ Cron بس. */
  async commitByRuntime(): Promise<{ eventIds: Ulid[] }> {
    if (this.done) throw new TxError('tx already committed');
    this.done = true;
    if (this.stmts.length === 0) return { eventIds: [] };
    try {
      await this.o.db.batch([...this.guards, ...this.stmts]);
    } catch (e) {
      if (isGuardViolation(e)) { const wrapped = new ApiError('conflict', 'record changed since you loaded it; reload'); (wrapped as { cause?: unknown }).cause = e; throw wrapped; }
      // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
      if (/teacher busy: overlapping lesson/i.test(String((e as Error)?.message ?? e))) throw new ApiError('conflict', 'المدرس مشغول في الموعد ده');
      throw e;
    }
    const eventIds = [...this.eventIds];
    if (eventIds.length) this.o.onCommitted?.(eventIds);
    if (this.jobIds.length) this.o.onJobsCommitted?.([...this.jobIds]);
    return { eventIds };
  }

  private pushAudit(a: AuditEntry): void {
    this.stmts.push(
      auditStatement(this.o.db, {
        actor: this.actor,
        userId: this.o.userId ?? null,
        requestId: this.o.requestId ?? null,
        at: this.nowIso(),
        ...a,
      }),
    );
    this.audits++;
  }
}

export interface AuditRow extends AuditEntry {
  actor: ActorRef;
  userId: string | null;
  requestId: string | null;
  at: string;
}

export function auditStatement(db: D1Database, r: AuditRow): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO audit_log (id, user_id, actor, entity, entity_id, action, before_json, after_json, request_id, at, reason)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
    )
    .bind(
      ulid(),
      r.userId,
      r.actor,
      r.entity,
      r.entityId,
      r.action,
      r.before == null ? null : JSON.stringify(r.before),
      r.after == null ? null : JSON.stringify(r.after),
      r.requestId,
      r.at,
      r.reason ?? auditReason(r.entity, r.action, r.before, r.after),
    );
}
