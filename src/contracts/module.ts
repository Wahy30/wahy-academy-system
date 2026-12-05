// عقد الوحدة (CLAUDE.md §٤ «شكل كل وحدة»). أي وحدة جاهزة لازم تطابق ده حرفيًا.
import type { Context } from 'hono';
import type { Env } from '../worker/env';
import type { Authorization, Principal } from './api';
import type { EventEnvelope, EventName, EventPayloads } from './events';
import type { RoutePermission } from './permissions';

/**
 * الـ guards المعروفة لـ routes الـ public_guarded. التنفيذ الفعلي بيتسجل في `ModuleImpl.guards` (مهمة ٢).
 * - login_rate_limit: تسجيل الدخول و2FA — الـ CSRF (same-origin) بيفضل شغال.
 * - webhook_signature: webhooks بتوقيع — مستثناة من الـ CSRF (مفيش كوكي) بعد ما التوقيع يتحقق.
 */
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// logout_session permits only session revocation, with same-origin CSRF still required.
// المرحلة ٤: signed_link = لينك موقّع HMAC (إلغاء اشتراك الإيميل) · portal_verify = فتح لينك البوابة: حد محاولات ذري قبل فحص التوقيع · portal_session = كوكي جلسة ولي الأمر (منفصلة عن جلسات الموظفين).
export const GUARD_NAMES = ['login_rate_limit', 'webhook_signature', 'logout_session', 'signed_link', 'portal_session', 'portal_verify'] as const;
export type GuardName = (typeof GUARD_NAMES)[number];
/** guards بتعدي الـ CSRF لأنها بتتحقق من الطلب بطريقة تانية (توقيع). */
export const CSRF_EXEMPT_GUARDS: readonly GuardName[] = ['webhook_signature'];
import type { ActorRef, Ulid } from './types';

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';

export interface RouteDef {
  method: HttpMethod;
  /** تحت `/api` — مثلًا `/families/:id`. */
  path: string;
  /** اسم الدالة في `api` بتاع الوحدة. */
  handler: string;
  /** إجباري. route من غيرها بيترفض وقت التسجيل. */
  permission: RoutePermission;
  /** إجباري مع `public_guarded` بس، وممنوع مع غيرها. */
  guard?: GuardName;
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  /** Optional media declaration; public_guarded routes otherwise retain their own body format. */
  bodyMedia?: 'application/json' | 'text/csv';
}

/** نفس الشكل المكتوب في CLAUDE.md §٤. */
export interface ModuleDef {
  name: string;
  routes: RouteDef[];
  /** الجداول اللي الوحدة دي بس تكتب فيها. */
  tables: string[];
  /**
   * جداول **مملوكة لوحدة تانية** والوحدة دي بتضيف فيها صفوف من خلال **دالة الوحدة المالكة** بس.
   * مفيش كتابة SQL خام من بره: `append` هي الدالة المعلنة في الوحدة المالكة، وهي اللي بتحدد الأكواد المسموحة
   * والتحقق. الحالة الوحيدة: صف نظام للشاتر في **نفس ترانزاكشن** الإجراء اللي بيوصفه.
   */
  appends?: { table: string; append: string }[];
  emits: EventName[];
  /** اسم الـ handler في handlers.ts */
  handles: Partial<Record<EventName, string>>;
}

/** سطر audit_log المطلوب مع كل كتابة. */
export interface AuditEntry {
  entity: string;
  entityId: string;
  /** create / update / delete (حذف بعلامة) / أي فعل بيزنس واضح زي merge أو anonymize */
  action: string;
  before?: unknown;
  after?: unknown;
  /** سبب مقروء (0136) — بيتخزن في عمود audit_log.reason ويتعرض في سجل التغييرات وشاشة التصحيحات. */
  reason?: string;
}

/**
 * وحدة الكتابة (unit of work). كل اللي بيتجمع فيها بيتكتب في `db.batch()` واحد atomic:
 * التغيير + سطر audit لكل كتابة + سطور الأحداث (outbox). يا الكل يتكتب يا ولا حاجة.
 * - `run` بيرفض أي جدول مش في `ModuleDef.tables` بتاعة الوحدة.
 * - `emit` بيرفض أي حدث مش في `ModuleDef.emits`.
 */
export interface Tx {
  readonly actor: ActorRef;
  run(sql: string, params: readonly unknown[], audit: AuditEntry): Tx;
  /** حدث audit من غير كتابة جدول — لحدث بيزنس حقيقي وقائم على كتابة اتعملت في نفس الـ batch (مثال: صف ربط reissue على الفاتورة الأصلية لما المسودة البديلة بتتسجل بحدث create خاص بيها). */
  audit(entry: AuditEntry): Tx;
  /**
   * optimistic check (قاعدة الوحدات — race): الصف لازم يكون لسه `updated_at = expected` لحظة الكتابة.
   * بيتحط في أول الـ batch، ولو الصف اتغير الـ batch كله بيترفض (مفيش تغيير ولا audit ولا حدث)
   * والطلب بيرجع `conflict`. ده مع `WHERE updated_at = ?` في الـ UPDATE نفسه.
   */
  expect(table: string, id: string, expectedUpdatedAt: string): Tx;
  /**
   * شرط قراءة بس (SELECT واحد) بيتفحص جوه نفس الـ batch: لو مرجعش صفوف وقت الـ commit ← الـ batch كله يترفض.
   * مسموح على جداول وحدات تانية (قراءة). مثال: `tx.assert(CANONICAL_FAMILY_SQL, [id])` قبل نقل صفوف لكارت.
   */
  assert(selectSql: string, params: readonly unknown[]): Tx;
  /** زي assert بس بيتنفذ بعد كل كتابات الـ batch (حالة بعد التعديل): لو مرجعش صف ← الـ batch كله يتلغي. */
  assertAfter(selectSql: string, params: readonly unknown[]): Tx;
  emit<N extends EventName>(name: N, payload: EventPayloads[N]): Ulid;
  /** بعد فشل الـ batch كله (مفيش كتابة) — تصفير للسماح بمحاولة تانية في نفس الطلب (تعارض رقم عابر). */
  resetAfterFailedCommit?(): void;
  /** شغل تقيل يتقسم دفعات بالـ Cron (CLAUDE.md §٥). */
  enqueueJob(type: string, payload?: unknown): Ulid;
  /** عدد الكتابات المستنية commit. */
  readonly pending: number;
  /** بيكتب كل حاجة في batch واحد، وبعد الرد بيشغل الـ handlers (ctx.waitUntil). */
  commit(): Promise<{ eventIds: Ulid[] }>;
}

export interface RequestVars {
  requestId: Ulid;
  principal: Principal | null;
  /** null على routes الـ public والـ public_guarded بس. */
  auth: Authorization | null;
  /** Tx مربوط بالوحدة صاحبة الـ route وبالـ principal. */
  tx: Tx;
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  registeredJobNames?: readonly string[];
  /** الـ Runtime الحي (worker/registry) — للمسارات المحروسة اللي بتشغّل الـ jobs يدويًا على staging. */
  runtime?: unknown;
}

export type AppEnv = { Bindings: Env; Variables: RequestVars };
export type RouteHandler = (c: Context<AppEnv>) => Response | Promise<Response>;
/** بيرمي ApiError عشان يرفض الطلب (rate_limited / unauthorized). بيشتغل قبل الـ handler. */
export type RouteGuard = (c: Context<AppEnv>) => Promise<void>;

/**
 * Tx الـ handlers والـ jobs والـ daily hooks: من غير commit.
 * الـ dispatcher/runner هو الوحيد اللي بيعمل commit، عشان الأثر + علامة «اتنفذ» (أو تقدم الـ cursor) يتكتبوا مع بعض.
 * أي commit من جوه بيرمي خطأ وقت التشغيل كمان.
 */
export type HandlerTx = Omit<Tx, 'commit'>;

/** Ahmed 29 Nov 2026: single-request provider jobs started right after the reply (waitUntil); the Cron still retries them. */
export const RUN_AFTER_COMMIT_JOBS: readonly string[] = ['core.driveLink', 'conversations.send', 'conversations.testConnection', 'conversations.lifecycle', 'conversations.broadcast', 'assistant.draft', 'assistant.priority', 'assistant.chat', 'meta.capiTest', 'meta.capiSend', 'meta.audienceSync', 'paylinks.test', 'paylinks.create', 'paylinks.cancel', 'email.test', 'email.send', 'email.link', 'portal.sendLogin', 'auth.passwordResetEmail']; // أمر أحمد 8:47 م: كود الاستعادة يطلع فورًا بعد الرد زي أي موقع، والـ cron fallback
export interface HandlerCtx {
  env: Env;
  tx: HandlerTx;
  now: Date;
}
export type EventHandler<N extends EventName = EventName> = (event: EventEnvelope<N>, ctx: HandlerCtx) => Promise<void>;

export interface JobRecord {
  id: Ulid;
  type: string;
  cursor: string | null;
  payload: unknown;
  progress: number;
  attempts: number;
}
export interface JobBatchResult {
  /** فين وقفنا — الدفعة الجاية تبدأ منه. */
  cursor: string | null;
  done: boolean;
  /** عدد الصفوف اللي اتعملت في الدفعة دي. */
  processed?: number;
}
/** دفعة واحدة صغيرة (٥٠–١٠٠ صف). الأثر + تقدم الـ cursor بيتكتبوا في نفس الـ batch. */
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
export type JobRunner = ((job: JobRecord, ctx: HandlerCtx) => Promise<JobBatchResult>) & {
  isolate?: (job: JobRecord, ctx: Omit<HandlerCtx, 'tx'>) => Promise<{cursor: string; run: (tx: HandlerTx) => Promise<JobBatchResult>} | null>;
};

/** شغل الـ Cron اليومي (٠٣:٠٠ UTC). `today` بتوقيت Africa/Cairo. */
export type DailyHook = (ctx: HandlerCtx & { today: string }) => Promise<void>;

/**
 * شغل الـ Cron كل ٥ دقايق (بعد الـ outbox والـ jobs) — «تذكيرات قريبة» ومهل قصيرة (CLAUDE.md §٥).
 * لازم يبقى صغير (صفحة محدودة) ومبيكررش أثره لو اتشغل تاني (dedupe). مهمة ٦: مهلة لينك الجروب.
 */
export type PeriodicHook = (ctx: HandlerCtx) => Promise<void>;

/** الوحدة كاملة زي ما بتتسجل في السيستم. */
export interface ModuleImpl {
  def: ModuleDef;
  api: Record<string, RouteHandler>;
  handlers?: Record<string, EventHandler<any>>;
  jobs?: Record<string, JobRunner>;
  daily?: Record<string, DailyHook>;
  /** hooks الـ Cron كل ٥ دقايق. */
  every5m?: Record<string, PeriodicHook>;
  /** تنفيذ guards الـ public_guarded (مهمة ٢: rate limit الدخول، توقيع الـ webhooks). */
  guards?: Partial<Record<GuardName, RouteGuard>>;
  /**
   * الدوال المعلنة اللي وحدات تانية بتضيف بيها في جداول الوحدة دي (`ModuleDef.appends`).
   * الاسم هنا هو اللي بيتكتب في العقد، والـregistry بيتحقق وقت البناء إن `table` مطابق للجدول اللي الدالة بتكتب فيه.
   */
  appenders?: Record<string, { table: string; fn: (tx: Tx, payload: unknown) => unknown }>;
}
