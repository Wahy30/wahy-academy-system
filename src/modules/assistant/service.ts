// المساعد الذكي (مرحلة ٢ — CLAUDE.md §١٠): مسودات متابعة يراجعها الموظف، ملخص أسبوعي، اقتراح أولوية الكارت.
// ممنوع يبعت أي حاجة لوحده: المسودة بتتعرض للموظف وهو اللي بيبعتها من شاشة المحادثة.
// اقتراح الأولوية حدث (family.prioritySuggested) ← families هي اللي بتكتبه، والموظف بيأكد. حد يومي للـ neurons من settings.
import { ApiError, type Authorization } from '../../contracts/api';
import type { DailyHook, EventHandler, HandlerCtx, HandlerTx, JobBatchResult, JobRecord, Tx } from '../../contracts/module';
import { readConfigs } from '../../config/read';
import { ulid } from '../../shared/ulid';
import { addDays, weekdayOf, zonedToUtc, CAIRO_TZ } from '../../shared/time';
import { AiUnavailable, assistantModel, estimateNeurons, scrub } from '../../integrations/workers-ai';
import { runTool, TOOL_LIST } from './tools';
import { NAME_PLACEHOLDER, buildDataBlock, createNameMasker, randomTokenSalt, cutPreservingTokens, buildSafeHistory, SAFE_HISTORY_VERSION, draftClean, redactNamesIn } from './prompt';
import type { Role } from '../../contracts/types';
import { getLabels } from '../core/labels';
import { PRIORITY_REASON_KEYS } from '../families/keys';
import { awaitingCount, inboundCount, recentMessages } from '../conversations/queries';
import { CANONICAL_FAMILY_SQL, FAMILY_AND_MERGED_SQL, childNames, getFamily, getFamilyScoped, isAnonymized, mergePath, newFamiliesCount } from '../families/queries';

export const DRAFT_JOB = 'assistant.draft';
export const PRIORITY_JOB = 'assistant.priority';
export const CHAT_JOB = 'assistant.chat';
const REDACTED = '[REDACTED]';
const MAX_OUT = { followup: 220, weekly_summary: 350, priority: 80, chat: 400 } as const;

export interface Ctx { db: D1Database; tx: Tx; auth: Authorization; now: Date }

// ===== الحد اليومي =====
const cairoDay = (now: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: CAIRO_TZ }).format(now);
async function budget(db: D1Database, now: Date) {
  const cfg = await readConfigs(db, ['integrations.ai_enabled', 'integrations.ai_daily_neuron_limit']);
  const used = await db.prepare('SELECT neurons, calls FROM assistant_usage WHERE day = ?1').bind(cairoDay(now)).first<{ neurons: number; calls: number }>();
  return { enabled: cfg['integrations.ai_enabled'] === 1, limit: cfg['integrations.ai_daily_neuron_limit'], used: used?.neurons ?? 0, calls: used?.calls ?? 0 };
}
function charge(tx: HandlerTx, now: Date, neurons: number) {
  const day = cairoDay(now), at = now.toISOString();
  tx.run(`INSERT INTO assistant_usage (day, neurons, calls, updated_at) VALUES (?1, ?2, 1, ?3)
          ON CONFLICT (day) DO UPDATE SET neurons = neurons + excluded.neurons, calls = calls + 1, updated_at = excluded.updated_at`,
    [day, neurons, at], { entity: 'assistant_usage', entityId: day, action: 'charge', after: { neurons } });
}

/** بيكلم الموديل لو فيه ميزانية. null = الحد خلص النهارده (يكمل بكرة) أو المساعد مقفول. */
// audit-28: نداءان في نفس الـ job بيشاركوا نفس المعاملة — الشحن المرحّل (لسه مش committed) لازم يتحسب في فحص النداء التاني.
const stagedNeurons = new WeakMap<object, number>();
// شات: الشحن بيتأجل لحد نجاح الرد (مفيش شحن لسؤال انتهى failed من غير رد) — flushDeferred بيتنده من finish('ready').
const deferredCharges = new WeakMap<object, number[]>();
/** سبب فشل سؤال الشات: كود من قائمة ثابتة بس (مفيش نص). ask() بتسجله قبل ما ترجع null. */
export type ChatFailureReason = 'inactive' | 'names_overflow' | 'ai_disabled' | 'budget' | 'no_model' | 'unavailable' | 'no_answer';
const askReasons = new WeakMap<object, ChatFailureReason>();
// الشحن شرطي في نفس المعاملة: بيتكتب بس لو الصف لسه pending وغير ممسوح وصاحبه فعّال (نفس شرط UPDATE الـ finish) — شات اتمسح أو حساب اتعطل أثناء النداء مبيتشحنش.
function flushDeferred(ctx: HandlerCtx, chatId: string) {
  const day = cairoDay(ctx.now), at = ctx.now.toISOString();
  for (const n of deferredCharges.get(ctx.tx) ?? []) {
    ctx.tx.run(`INSERT INTO assistant_usage (day, neurons, calls, updated_at)
      SELECT ?1, ?2, 1, ?3 WHERE EXISTS (SELECT 1 FROM assistant_chats c JOIN users u ON u.id = c.user_id WHERE c.id = ?4 AND c.status = 'pending' AND c.deleted_at IS NULL AND u.active = 1 AND u.deleted_at IS NULL)
      ON CONFLICT (day) DO UPDATE SET neurons = neurons + excluded.neurons, calls = calls + 1, updated_at = excluded.updated_at`,
      [day, n, at, chatId], { entity: 'assistant_usage', entityId: day, action: 'charge', after: { neurons: n } });
  }
  deferredCharges.delete(ctx.tx);
}
async function ask(ctx: HandlerCtx, prompt: string, maxOut: number, system?: string, deferCharge = false): Promise<string | null> {
  const b = await budget(ctx.env.DB, ctx.now);
  const chars = prompt.length + (system?.length ?? 0);
  const cost = estimateNeurons(chars, maxOut);
  if (!b.enabled) { askReasons.set(ctx.tx, 'ai_disabled'); return null; }
  if (b.used + (stagedNeurons.get(ctx.tx) ?? 0) + cost > b.limit) { askReasons.set(ctx.tx, 'budget'); return null; }
  const model = assistantModel(ctx.env);
  if (!model) { askReasons.set(ctx.tx, 'no_model'); return null; }
  const text = await model.complete(prompt, maxOut, system);
  // الشحن بعد نجاح النداء بس (نداء فشل = مفيش شحن) وبيتكتب في نفس معاملة الـ job مع الـ finish، فمفيش شحن من غير نتيجة ولا العكس.
  const actual = estimateNeurons(chars, Math.min(maxOut, Math.ceil(text.length / 3)));
  if (deferCharge) deferredCharges.set(ctx.tx, [...(deferredCharges.get(ctx.tx) ?? []), actual]); else charge(ctx.tx, ctx.now, actual);
  stagedNeurons.set(ctx.tx, (stagedNeurons.get(ctx.tx) ?? 0) + actual);
  return cutPreservingTokens(text, 2000); // تدقيق ٣١ Low 6: حد الرد ميكسرش رمز اسم — القص بيحافظ على الرموز زي باقي المسارات
}

export async function status(ctx: Omit<Ctx, 'tx'>, env: { AI?: unknown; APP_ENV: string }) {
  const b = await budget(ctx.db, ctx.now);
  return { enabled: b.enabled, available: !!env.AI || env.APP_ENV === 'local', provider: 'workers_ai', neurons_today: b.used, calls_today: b.calls, daily_limit: b.limit };
}

// ===== بيانات الـ prompt (أقل بيانات شخصية) =====
const firstName = (n: string | null) => (n && n !== REDACTED ? n.trim().split(/\s+/)[0]! : ''); // تدقيق ٣١ High 2: قاموس الستر بياخد الاسم الأول كاملًا — القص عند ٣٠ حرف كان بيسيب الاسم الطويل من غير مطابقة
async function familyContext(db: D1Database, familyId: string) {
  const f = await getFamily(db, familyId);
  if (!f || f.anonymized_at || f.deleted_at) return null;
  const stage = (await getLabels(db, 'stages')).find((l) => l.key === f.stage_key)?.label ?? f.stage_key;
  const msgs = (await recentMessages(db, familyId, 12)).filter((m) => m.body && m.body !== REDACTED);
  const names = [ // أسماء تتستر من الحقول الـ redacted (R2): الأهل + الأطفال + سلسلة الدمج (R2-06: الرسايل الأديمة) + المعلمين والموظفين (R2-02)
    f.parent_name ?? '',
    ...(await childNames(db, familyId)),
    ...(await mergedFamilyNames(db, familyId)),
    ...(await academyStaffNames(db)),
  ].filter(Boolean);
  const convo = msgs.map((m) => `${m.direction === 'in' ? 'ولي الأمر' : 'الأكاديمية'}: ${cutPreservingTokens(scrub(redactNamesIn(m.body!, names)), 300)}`).join('\n'); // R2: الستر قبل الاقتطاع عشان الاسم ميترمّلش على الحافة
  return { f, stage, convo, msgCount: msgs.length, names };
}

/** أسماء الأهل والأطفال في سلسلة الدمج — رسايل ما قبل الدمج/تصحيح الاسم لسه فيها الاسم الأديم (R2-06). */
async function mergedFamilyNames(db: D1Database, familyId: string): Promise<string[]> {
  const parents = await db.prepare(`SELECT parent_name FROM families WHERE id IN ${FAMILY_AND_MERGED_SQL} AND parent_name IS NOT NULL`).bind(familyId).all<{ parent_name: string }>();
  const kids = await db.prepare(`SELECT name FROM children WHERE family_id IN ${FAMILY_AND_MERGED_SQL} AND deleted_at IS NULL`).bind(familyId).all<{ name: string | null }>();
  return [...parents.results.map((r) => r.parent_name), ...kids.results.map((r) => r.name ?? '')].filter(Boolean);
}
/** أسماء المعلمين والموظفين — المحادثات العادية بتذكرهم بالاسم (R2-02). */
async function academyStaffNames(db: D1Database): Promise<string[]> {
  const u = await db.prepare('SELECT name FROM users WHERE deleted_at IS NULL').all<{ name: string }>();
  const t = await db.prepare('SELECT name FROM teachers WHERE deleted_at IS NULL').all<{ name: string }>();
  return [...u.results.map((r) => r.name), ...t.results.map((r) => r.name)].filter(Boolean);
}

/** مصدر أسماء الشات (H3): أهل وأطفال الكروت الحية + الموظفين والمعلمين. الستر واسع عمدًا (خصوصية أولى) وبحد أقصى بترتيب ثابت؛ امتلاء الحد = overflow ← الشات بيفشل مغلق بدل ما يبعت أسماء بلا ستر. */
export const CHAT_NAME_CAP = 2000;
async function chatNames(db: D1Database): Promise<{ names: string[]; overflow: boolean }> {
  const parents = await db.prepare(`SELECT parent_name FROM families WHERE deleted_at IS NULL AND anonymized_at IS NULL AND parent_name IS NOT NULL ORDER BY id LIMIT ${CHAT_NAME_CAP}`).all<{ parent_name: string }>();
  const kids = await db.prepare(`SELECT c.name FROM children c JOIN families f ON f.id = c.family_id WHERE c.deleted_at IS NULL AND f.deleted_at IS NULL AND f.anonymized_at IS NULL AND c.name IS NOT NULL ORDER BY c.id LIMIT ${CHAT_NAME_CAP}`).all<{ name: string }>();
  const overflow = parents.results.length >= CHAT_NAME_CAP || kids.results.length >= CHAT_NAME_CAP;
  return { names: [...parents.results.map((r) => r.parent_name), ...kids.results.map((r) => r.name), ...(await academyStaffNames(db))].filter(Boolean), overflow };
}
/** إرجاع الرموز لأسمائها في مدخلات الأداة (الموديل بيقتبس الرمز اللي شافه في السؤال). */
const PLACEHOLDER_LIKE = /\[[^\]]*اسم[^\]]*\]|الاسم محجوب|\[اسم\]/;
/** قرار أحمد 4 Dec 2026 (D-ADD-02): الحجب على العرض بس. لو الموديل رجّع رمز/placeholder في وسيط أداة، بنحط مكانه
 *  الاسم الحقيقي اللي المستخدم كتبه بنفسه في سؤاله — البحث بالاسم المركّب لازم يشتغل. */
function fillPlaceholders(v: unknown, realName: string): unknown {
  if (!realName) return v;
  if (typeof v === 'string') return PLACEHOLDER_LIKE.test(v) ? v.replace(new RegExp(PLACEHOLDER_LIKE.source, 'g'), realName) : v;
  if (Array.isArray(v)) return v.map((x) => fillPlaceholders(x, realName));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([a, b]) => [a, fillPlaceholders(b, realName)]));
  return v;
}
function restoreArgs(v: unknown, restore: (s: string) => string): unknown {
  if (typeof v === 'string') return restore(v);
  if (Array.isArray(v)) return v.map((x) => restoreArgs(x, restore));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([a, b]) => [a, restoreArgs(b, restore)]));
  return v;
}

// ===== مسودة متابعة =====
export async function requestDraft(ctx: Ctx, familyId: string) {
  const f = await getFamilyScoped(ctx.db, ctx.auth, familyId);
  if (f.anonymized_at) throw new ApiError('conflict', 'card was anonymized');
  const b = await budget(ctx.db, ctx.now);
  if (!b.enabled) throw new ApiError('conflict', 'assistant_disabled');
  if (b.used >= b.limit) throw new ApiError('conflict', 'assistant_daily_limit');
  const id = ulid(), at = ctx.now.toISOString();
  const by = ctx.auth.principal.kind === 'user' ? ctx.auth.principal.userId : null;
  ctx.tx.assert(CANONICAL_FAMILY_SQL + ' AND anonymized_at IS NULL', [f.id]);
  const jobId = ctx.tx.enqueueJob(DRAFT_JOB, { draftId: id });
  ctx.tx.run(`INSERT INTO assistant_drafts (id, family_id, kind, status, job_id, requested_by, created_at, created_by, updated_at) VALUES (?1, ?2, 'followup', 'pending', ?3, ?4, ?5, ?6, ?5)`,
    [id, f.id, jobId, by, at, ctx.tx.actor], { entity: 'assistant_drafts', entityId: id, action: 'request', after: { family_id: f.id, kind: 'followup' } });
  await ctx.tx.commit();
  return { id, status: 'pending' as const };
}

interface DraftRow { id: string; family_id: string | null; kind: 'followup' | 'weekly_summary'; body: string | null; status: string; created_at: string; updated_at: string }
const getDraft = (db: D1Database, id: string) => db.prepare('SELECT id, family_id, kind, body, status, created_at, updated_at FROM assistant_drafts WHERE id = ?1 AND deleted_at IS NULL').bind(id).first<DraftRow>();

export async function draftView(ctx: Omit<Ctx, 'tx'>, id: string) {
  const d = await getDraft(ctx.db, id);
  if (!d || !d.family_id) throw new ApiError('not_found', 'draft not found');
  await getFamilyScoped(ctx.db, ctx.auth, d.family_id);
  return d;
}

export async function familyDrafts(ctx: Omit<Ctx, 'tx'>, familyId: string) {
  const f = await getFamilyScoped(ctx.db, ctx.auth, familyId);
  const { results } = await ctx.db.prepare(`SELECT id, kind, body, status, created_at, updated_at FROM assistant_drafts WHERE family_id = ?1 AND deleted_at IS NULL AND status IN ('pending', 'ready', 'failed') ORDER BY created_at DESC LIMIT 5`).bind(f.id).all();
  return { items: results };
}

export async function closeDraft(ctx: Ctx, id: string, input: Record<string, unknown>) {
  if (input.status !== 'used' && input.status !== 'dismissed') throw new ApiError('validation', 'status: used / dismissed');
  const d = await draftView(ctx, id);
  if (d.status !== 'ready' && d.status !== 'failed') throw new ApiError('conflict', 'draft not ready');
  const at = ctx.now.toISOString();
  ctx.tx.run(`UPDATE assistant_drafts SET status = ?2, updated_at = ?3 WHERE id = ?1 AND status IN ('ready', 'failed')`, [d.id, input.status, at], { entity: 'assistant_drafts', entityId: d.id, action: String(input.status) });
  await ctx.tx.commit();
  return { id: d.id, status: input.status };
}

export async function latestWeeklySummary(db: D1Database) {
  return (await db.prepare(`SELECT id, body, status, created_at FROM assistant_drafts WHERE kind = 'weekly_summary' AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1`).first()) ?? null;
}

/** job المسودة/الملخص: نداء واحد للموديل. الحد خلص ← يستنى لبكرة (إعادة لحد ٥ مرات، وبعدها failed). */
export async function runDraft(job: JobRecord, ctx: HandlerCtx): Promise<JobBatchResult> {
  const id = (job.payload as { draftId?: unknown } | null)?.draftId;
  if (typeof id !== 'string') return { cursor: 'invalid', done: true };
  const d = await getDraft(ctx.env.DB, id);
  if (!d || d.status !== 'pending') return { cursor: 'skipped', done: true };
  const at = ctx.now.toISOString();
  const finish = (status: 'ready' | 'failed', body: string | null): JobBatchResult => {
    ctx.tx.run(`UPDATE assistant_drafts SET status = ?2, body = ?3, updated_at = ?4 WHERE id = ?1 AND status = 'pending'`, [d.id, status, body, at],
      { entity: 'assistant_drafts', entityId: d.id, action: status });
    return { cursor: status, done: true };
  };
  let prompt: string;
  let parentFirst = '';
  if (d.kind === 'followup') {
    const c = d.family_id ? await familyContext(ctx.env.DB, d.family_id) : null;
    if (!c) return finish('failed', null);
    parentFirst = firstName(c.f.parent_name);
    prompt = [
      'أنت مساعد لفريق مبيعات أكاديمية وحي لتعليم القرآن والتجويد أونلاين. اكتب مسودة رسالة واتساب قصيرة (٣ جمل بحد أقصى) بالعربي المهذب لمتابعة ولي الأمر.',
      'الهدف: حجز حصة تجريبية أو الخطوة الجاية. ممنوع وعود بأسعار أو خصومات. ممنوع تخترع معلومات. اكتب الرسالة نفسها بس من غير مقدمة.',
      'اسم ولي الأمر الأول / المرحلة / الخطوة الجاية / آخر الرسايل:',
      buildDataBlock('sales', [
        { key: 'family.name', value: c.f.parent_name ?? '' },
        { key: 'family.stage', value: c.stage },
        { key: 'family.next_step', value: c.f.next_step ?? '', cap: 200 },
        { key: 'family.conversation', value: c.convo, cap: 3000 },
      ], { redactNames: c.names }),
    ].join('\n');
  } else {
    const stats = (job.payload as { stats?: unknown }).stats;
    if (!stats || typeof stats !== 'object') return finish('failed', null);
    prompt = weeklyPrompt(stats as Record<string, number>);
  }
  try {
    const text = await ask(ctx, prompt, MAX_OUT[d.kind]);
    if (text === null) {
      if (job.attempts < 4) throw new Error('assistant budget exhausted or disabled');
      return finish('failed', null);
    }
    if (d.kind === 'followup') {
      const body = text.split(NAME_PLACEHOLDER).join(parentFirst || 'ولي الأمر'); // R2-01: الاسم الحقيقي بيتركب محليًا بعد رد الموديل — مبيوصلش للموديل أبدًا
      // المسودة اللي فيها لينك/تليفون/إيميل/سعر أو خصم (ممنوعات التعليمات) مبتتعرضش: failed بدل ready.
      if (!draftClean(body)) return finish('failed', null);
      return finish('ready', body);
    }
    return finish('ready', text);
  } catch (e) {
    if (e instanceof AiUnavailable && job.attempts >= 4) return finish('failed', null);
    throw e;
  }
}

// ===== ملخص الأسبوع (أرقام مجمعة بس — مفيش بيانات أسر) =====
const weeklyPrompt = (stats: Record<string, number>) =>
  `أنت محلل لأكاديمية وحي. اكتب ملخص أسبوعي بالعربي في ٤ نقط قصيرة من الأرقام دي بس، ونقطة أخيرة باقتراح عملي واحد. ممنوع تخترع أرقام.\n${buildDataBlock('owner', [{ key: 'report.summary', value: JSON.stringify(stats), cap: 2000 }], { redactNames: [] })}`; // أرقام مجمعة بس — مفيش نص حر يتستر
export const weeklySummaryDaily: DailyHook = async (ctx) => {
  if (weekdayOf(ctx.today) !== 6) return; // السبت الصبح: ملخص الأسبوع اللي فات (من السبت للجمعة)
  const b = await budget(ctx.env.DB, ctx.now);
  if (!b.enabled) return;
  const from = zonedToUtc(addDays(ctx.today, -7), '00:00', CAIRO_TZ).toISOString();
  const to = zonedToUtc(ctx.today, '00:00', CAIRO_TZ).toISOString();
  const key = 'weekly:' + ctx.today;
  if (await ctx.env.DB.prepare('SELECT 1 FROM assistant_drafts WHERE job_id = ?1').bind(key).first()) return;
  const stats = {
    new_cards: await newFamiliesCount(ctx.env.DB, from, to),
    inbound_messages: await inboundCount(ctx.env.DB, from, to),
    parents_waiting_now: await awaitingCount(ctx.env.DB),
  };
  const id = ulid(), at = ctx.now.toISOString();
  ctx.tx.enqueueJob(DRAFT_JOB, { draftId: id, stats });
  ctx.tx.run(`INSERT INTO assistant_drafts (id, family_id, kind, status, job_id, created_at, created_by, updated_at) VALUES (?1, NULL, 'weekly_summary', 'pending', ?2, ?3, ?4, ?3)`,
    [id, key, at, ctx.tx.actor], { entity: 'assistant_drafts', entityId: id, action: 'request', after: { kind: 'weekly_summary', stats } });
};

// ===== اقتراح الأولوية =====
export async function requestPriority(ctx: Ctx, familyId: string) {
  const f = await getFamilyScoped(ctx.db, ctx.auth, familyId);
  if (f.anonymized_at) throw new ApiError('conflict', 'card was anonymized');
  if (!(await budget(ctx.db, ctx.now)).enabled) throw new ApiError('conflict', 'assistant_disabled');
  ctx.tx.enqueueJob(PRIORITY_JOB, { familyId: f.id });
  await ctx.tx.commit();
  return { queued: true };
}

/** رسالة جديدة على كارت ← اقتراح أولوية (مرة كل ٢٤ ساعة للكارت بالكتير، ولو المساعد شغال). */
export const onMessageResolved: EventHandler<'whatsapp.familyResolved'> = async (event, ctx) => maybePriority(event.payload.familyId, ctx);
/** رسالة على كارت معروف (اتربطت وقت الـ webhook). */
export const onMessageReceived: EventHandler<'whatsapp.messageReceived'> = async (event, ctx) => { if (event.payload.familyId) await maybePriority(event.payload.familyId, ctx); };
async function maybePriority(familyId: string, { env, tx, now }: HandlerCtx) {
  if (!(await budget(env.DB, now)).enabled) return;
  const f = await getFamily(env.DB, familyId);
  if (!f || f.anonymized_at || f.contact_opt_out) return;
  if (f.priority_suggested_at && Date.parse(f.priority_suggested_at) > now.getTime() - 86_400_000) return;
  tx.enqueueJob(PRIORITY_JOB, { familyId: f.id });
}

export async function runPriority(job: JobRecord, ctx: HandlerCtx): Promise<JobBatchResult> {
  const familyId = (job.payload as { familyId?: unknown } | null)?.familyId;
  if (typeof familyId !== 'string') return { cursor: 'invalid', done: true };
  const c = await familyContext(ctx.env.DB, familyId);
  if (!c || c.msgCount === 0) return { cursor: 'no_signal', done: true };
  const system = [
    'صنّف اهتمام ولي الأمر ده بحصص القرآن من إشارات المحادثة: hot (سأل عن السعر أو حدد مواعيد أو بيرد بسرعة) أو warm (مهتم بس متردد) أو cold (سكت أو مش مهتم).',
    `رد بسطر JSON بس بالشكل ده: {"priority":"hot|warm|cold","reason":"<واحد من: ${PRIORITY_REASON_KEYS.join(', ')}>"}`,
  ].join('\n'); // التعليمات في الـ system الثابت؛ محتوى المحادثة (غير موثوق) في رسالة الـ user كبيانات بس
  const prompt = [
    'المرحلة والمحادثة:',
    buildDataBlock('sales', [{ key: 'family.stage', value: c.stage }, { key: 'family.conversation', value: c.convo, cap: 3000 }], { redactNames: c.names }),
  ].join('\n');
  let text: string | null;
  try { text = await ask(ctx, prompt, MAX_OUT.priority, system); } catch (e) {
    if (e instanceof AiUnavailable && job.attempts >= 4) return { cursor: 'unavailable', done: true };
    throw e;
  }
  if (text === null) return { cursor: 'budget', done: true };
  const m = text.match(/\{[\s\S]*\}/);
  let out: { priority?: unknown; reason?: unknown } = {};
  try { out = m ? JSON.parse(m[0]) : {}; } catch { out = {}; }
  if (out.priority !== 'hot' && out.priority !== 'warm' && out.priority !== 'cold') return { cursor: 'unparsed', done: true };
  const reason = (PRIORITY_REASON_KEYS as readonly unknown[]).includes(out.reason) ? (out.reason as string) : out.priority === 'cold' ? 'went_silent' : 'interested_hesitant';
  ctx.tx.emit('family.prioritySuggested', { familyId, priority: out.priority, reason });
  return { cursor: 'suggested', done: true };
}

// ===== الدمج وإخفاء الهوية =====
export const onFamilyMerged: EventHandler<'family.merged'> = async (event, { env, tx, now }) => {
  const S = event.payload.sourceFamilyId;
  if (!(await env.DB.prepare('SELECT 1 FROM assistant_drafts WHERE family_id = ?1').bind(S).first())) return;
  const path = await mergePath(env.DB, S);
  const final = path[path.length - 1]!;
  if (final === S) return;
  const anonymized = await isAnonymized(env.DB, final);
  tx.assert(CANONICAL_FAMILY_SQL + (anonymized ? ' AND anonymized_at IS NOT NULL' : ' AND anonymized_at IS NULL'), [final]);
  tx.run(`UPDATE assistant_drafts SET family_id = ?2, body = CASE WHEN ?4 = 1 AND body IS NOT NULL THEN '${REDACTED}' ELSE body END, updated_at = ?3 WHERE family_id = ?1`,
    [S, final, now.toISOString(), anonymized ? 1 : 0], { entity: 'assistant_drafts', entityId: final, action: 'merge', after: { source_family_id: S, cleared: anonymized } });
};

export const onFamilyAnonymized: EventHandler<'family.anonymized'> = async (event, { env, tx, now }) => {
  const id = event.payload.familyId;
  const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM assistant_drafts WHERE family_id IN ${FAMILY_AND_MERGED_SQL} AND ((body IS NOT NULL AND body <> '${REDACTED}') OR status = 'pending')`).bind(id).first<{ n: number }>();
  if (!n?.n) return;
  tx.run(`UPDATE assistant_drafts SET body = CASE WHEN body IS NULL THEN NULL ELSE '${REDACTED}' END, status = CASE WHEN status = 'pending' THEN 'failed' ELSE status END, updated_at = ?2 WHERE family_id IN ${FAMILY_AND_MERGED_SQL}`,
    [id, now.toISOString()], { entity: 'assistant_drafts', entityId: id, action: 'anonymize', after: { cleared: ['body'] } });
};

// ===== شات المساعد العائم =====
// المساعد بيقرا من بيانات السيستم بأدوات ثابتة بصلاحية المستخدم (tools.ts)، ومبيعملش أي حاجة لوحده.
const ROLE_AR: Record<string, string> = { owner: 'المالك', admin: 'الإدارة', marketing: 'التسويق', sales: 'المبيعات والمتابعة', coordinator: 'التنسيق', teacher: 'مدرس' };
const SYSTEM_GUIDE = [
  'سيستم وحي: نظام إدارة أكاديمية قرآن وتجويد أونلاين (المدرسين في مصر والعملاء في أمريكا).',
  'المراحل بالترتيب: محادثة جديدة، عميل مؤهل، تجربة محجوزة، تجربة حضرت، عرض اتقدم، مشترك (مستني الدفع)، مدفوع (أول دفعة = التحويل النهائي)، مستمر. والقفل: خسارة أو غير مؤهل وبسبب إجباري.',
  'المؤهل: جوه السوق + رد على أسئلة التأهيل + مهتم بخدمة بنقدمها. كل كارت لازم عليه مصدر وخطوة جاية بتاريخ ومسؤول.',
  'الشاشات: الأسر (الكارت، الأطفال، الأرقام، الدمج)، مراحل المبيعات، المحادثات (رسايل respond.io، مستني رد، مسودات المساعد)، الإرسال لشريحة (معاينة ثم موافقة الإدارة ثم إرسال)، التجارب، الاشتراكات والحصص، تقارير التقدم (المدرس يكتب والمتابعة تراجع وتبعت)، المهام، فواتير الأسر، لوحة القرارات والتقارير، الإعدادات (كل ربط ببيانات دخول بيتعمل منها للمالك، وكل تغيير محتاج سبب).',
  'قواعد: التجربة والاشتراك على مستوى الطفل والدفع على مستوى الأسرة. السيستم بيسجل الدفع ومبيحصّلش. ممنوع قوالب تسويقية لأرقام أمريكا برّه شباك ٢٤ ساعة. الأسرة اللي طالبة عدم التواصل مبيتبعتلهاش حاجة.',
].join('\n');

export async function chatList(ctx: Omit<Ctx, 'tx'>) {
  if (ctx.auth.principal.kind !== 'user') throw new ApiError('forbidden', 'users only');
  const { results } = await ctx.db.prepare(`SELECT id, question, answer, status, created_at, updated_at FROM assistant_chats WHERE user_id = ?1 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 20`).bind(ctx.auth.principal.userId).all();
  return { items: results.reverse() };
}

export async function chatAsk(ctx: Ctx, input: Record<string, unknown>) {
  if (ctx.auth.principal.kind !== 'user') throw new ApiError('forbidden', 'users only');
  const q = typeof input.question === 'string' ? input.question.trim() : '';
  if (!q || q.length > 1000) throw new ApiError('validation', 'question: 1..1000 chars');
  const page = typeof input.page === 'string' ? input.page.slice(0, 60) : null;
  const b = await budget(ctx.db, ctx.now);
  if (!b.enabled) throw new ApiError('conflict', 'assistant_disabled');
  if (b.used >= b.limit) throw new ApiError('conflict', 'assistant_daily_limit');
  const pending = await ctx.db.prepare(`SELECT COUNT(*) AS n FROM assistant_chats WHERE user_id = ?1 AND status = 'pending' AND deleted_at IS NULL`).bind(ctx.auth.principal.userId).first<{ n: number }>();
  if ((pending?.n ?? 0) >= 2) throw new ApiError('conflict', 'assistant_busy');
  const id = ulid(), at = ctx.now.toISOString();
  const jobId = ctx.tx.enqueueJob(CHAT_JOB, { chatId: id });
  ctx.tx.run(`INSERT INTO assistant_chats (id, user_id, question, page, status, job_id, created_at, created_by, updated_at) VALUES (?1, ?2, ?3, ?4, 'pending', ?5, ?6, ?7, ?6)`,
    [id, ctx.auth.principal.userId, q, page, jobId, at, ctx.tx.actor], { entity: 'assistant_chats', entityId: id, action: 'ask' });
  await ctx.tx.commit();
  return { id, status: 'pending' as const };
}

export async function chatClear(ctx: Ctx) {
  if (ctx.auth.principal.kind !== 'user') throw new ApiError('forbidden', 'users only');
  const at = ctx.now.toISOString();
  ctx.tx.run(`UPDATE assistant_chats SET deleted_at = ?2, question = '[REDACTED]', answer = NULL, safe_history = NULL, updated_at = ?2 WHERE user_id = ?1 AND deleted_at IS NULL`, [ctx.auth.principal.userId, at],
    { entity: 'assistant_chats', entityId: ctx.auth.principal.userId, action: 'clear' });
  await ctx.tx.commit();
  return { cleared: true };
}

export async function runChat(job: JobRecord, ctx: HandlerCtx): Promise<JobBatchResult> {
  const id = (job.payload as { chatId?: unknown } | null)?.chatId;
  if (typeof id !== 'string') return { cursor: 'invalid', done: true };
  const db = ctx.env.DB;
  const row = await db.prepare(`SELECT c.id, c.user_id, c.question, c.page, c.status, u.role, u.active, u.deleted_at AS user_deleted_at FROM assistant_chats c JOIN users u ON u.id = c.user_id WHERE c.id = ?1 AND c.deleted_at IS NULL`).bind(id).first<{ id: string; user_id: string; question: string; page: string | null; status: string; role: string; active: number; user_deleted_at: string | null }>();
  if (!row || row.status !== 'pending') return { cursor: 'skipped', done: true };
  const at = ctx.now.toISOString();
  const finish = (status: 'ready' | 'failed', answer: string | null, safe: string | null = null, reason: ChatFailureReason | null = null): JobBatchResult => {
    const why: ChatFailureReason | null = status === 'failed' ? (reason ?? askReasons.get(ctx.tx) ?? 'no_answer') : null; // سبب بس، مفيش محتوى
    if (status === 'ready') flushDeferred(ctx, row.id); else deferredCharges.delete(ctx.tx); // سياسة: سؤال انتهى failed مبيتشحنش على الحد اليومي
    ctx.tx.run(`UPDATE assistant_chats SET status = CASE WHEN (EXISTS (SELECT 1 FROM users u WHERE u.id = assistant_chats.user_id AND u.active = 1 AND u.deleted_at IS NULL)) THEN ?2 ELSE 'failed' END, answer = CASE WHEN (EXISTS (SELECT 1 FROM users u WHERE u.id = assistant_chats.user_id AND u.active = 1 AND u.deleted_at IS NULL)) THEN ?3 ELSE NULL END, updated_at = ?4, safe_history = CASE WHEN (EXISTS (SELECT 1 FROM users u WHERE u.id = assistant_chats.user_id AND u.active = 1 AND u.deleted_at IS NULL)) THEN ?5 ELSE NULL END, failure_reason = CASE WHEN (EXISTS (SELECT 1 FROM users u WHERE u.id = assistant_chats.user_id AND u.active = 1 AND u.deleted_at IS NULL)) THEN ?6 ELSE 'inactive' END WHERE id = ?1 AND status = 'pending' AND deleted_at IS NULL`, [row.id, status, answer, at, safe, why], { entity: 'assistant_chats', entityId: row.id, action: 'finish', after: { requested_status: status, failure_reason: why, note: 'الحالة الفعلية في الصف: بتفشل لو الحساب اتعطل قبل الكتابة' } });
    return { cursor: status, done: true };
  };
  // audit-28: الحساب لازم يكون لسه فعّال وقت التنفيذ (مش وقت السؤال) — حساب معطّل مبيستهلكش نداء ولا قراءة بدور.
  if (row.active !== 1 || row.user_deleted_at) return finish('failed', 'الحساب مش فعّال دلوقتي.', null, 'inactive');
  const { results: history } = await db.prepare(`SELECT question, answer, safe_history FROM assistant_chats WHERE user_id = ?1 AND status = 'ready' AND deleted_at IS NULL AND created_at < (SELECT created_at FROM assistant_chats WHERE id = ?2) ORDER BY created_at DESC LIMIT 3`).bind(row.user_id, row.id).all<{ question: string; answer: string; safe_history: string | null }>();
  const user = { id: row.user_id, role: row.role as Role };
  // H3 (مراجعة ٢٨/٢٩): ولا اسم بيوصل للموديل في الشات — السؤال والتاريخ ونتيجة الأداة بيترمّزوا برموز محلية، والعرض بيتركب بعد الرد. الافتراضي الأأمن لحد قرار المالك.
  const { names, overflow } = await chatNames(db);
  if (overflow) { // قائمة الأسماء مكتظة: فشل مغلق من غير أي استدعاء للموديل، بسبب واضح للمستخدم وتنبيه في اللوج (الافتراضي الأأمن لحد قرار المالك — بند قرار موثق)
    console.warn('assistant chat failed closed: name source cap overflow', { user: row.user_id });
    return finish('failed', 'المساعد وقف نفسه حماية للبيانات: قائمة الأسماء عدّت الحد الآمن، فمش هنبعت أي حاجة للنموذج. الإدارة هتراجع وتفعّله تاني.', null, 'names_overflow');
  }
  const masker = createNameMasker(names, randomTokenSalt()); // بادئة عشوائية لكل طلب — رموز التاريخ المخزنة والرموز الحرفية في المدخل ميصادفوش خريطة الطلب ده
  const past = history.reverse().flatMap((h) => { // تدقيق ٣١ High 1: التاريخ بيتبعت من النسخة الآمنة المخزنة وقت الإرسال (مترمّزة بقاموس وقتها) — اسم اتغيّر أو اتحذف بعدها مبيكشفوش
    let q: string | null = null, a: string | null = null;
    if (h.safe_history) { try { const p = JSON.parse(h.safe_history) as { v?: unknown; q?: unknown; a?: unknown }; if (p.v === SAFE_HISTORY_VERSION) { q = typeof p.q === 'string' ? p.q : null; a = typeof p.a === 'string' ? p.a : null; } } catch { q = null; a = null; } }
    // تدقيق ٣٢ H3: صف تاريخ قديم (قبل 0121) أو مشوّه ميتبعتش للموديل خالص — قاموس النهارده مش ضامن ستر محتواه. حد القاموس نفسه (اسم مش في الكشف في نص حر) قرار مالك موثق في الخطة.
    if (q === null || a === null) return [];
    return [`سؤال سابق: ${cutPreservingTokens(q, 280)}\nردك: ${cutPreservingTokens(a, 280)}`];
  });
  const question = cutPreservingTokens(masker.mask(scrub(row.question)), 950);
  // الأسماء اللي المستخدم كتبها بنفسه في السؤال — دي اللي بترجع في وسطاء الأدوات بدل الرمز (D-ADD-02).
  const askedName = names.filter((n) => n.length >= 2 && row.question.includes(n)).join(' ');
  // خطوة ١: الموديل يختار أداة قراءة واحدة (أو ولا حاجة). مفيش SQL حر.
  let toolResult = '';
  try {
    const route = await ask(ctx, [
      'سياق المستخدم والسؤال:',
      buildDataBlock(row.role as Role, [...past.slice(-1).map((t) => ({ key: 'staff.chat_text', value: t, cap: 700 })), { key: 'staff.chat_text', value: `السؤال: ${question}`, cap: 1000 }], { redactNames: names }), // النص مترمّز فوق، وredactNames حارس إضافي على أي تسريب
      'JSON:',
    ].join('\n'), 60, [
      'اختار أداة واحدة من القائمة تجيب البيانات اللازمة للرد على سؤال مستخدم سيستم أكاديمية وحي. رد بسطر JSON واحد بس من غير أي كلام تاني، بالشكل {"tool":"اسم","args":{}}، أو {"tool":"none"} لو السؤال عن طريقة استخدام السيستم ومش محتاج بيانات.',
      'الأدوات:', TOOL_LIST,
    ].join('\n'), true); // التعليمات في الـ system الثابت، البيانات بس في رسالة الـ user
    const m = route?.match(/\{[\s\S]*\}/);
    if (m) {
      const pick = JSON.parse(m[0]) as { tool?: unknown; args?: unknown };
      if (typeof pick.tool === 'string' && pick.tool !== 'none') {
        const args = pick.args && typeof pick.args === 'object' ? pick.args as Record<string, unknown> : {};
        try { // خطأ الأداة مبيوصلش للموديل أبدًا — بيتحول ل«مفيش بيانات» من غير نص الخطأ، وبيتسجل بنوعه بس من غير محتوى
          toolResult = cutPreservingTokens(masker.mask(await runTool(ctx.env.DB, user, pick.tool, fillPlaceholders(restoreArgs(args, masker.restore), askedName) as Record<string, unknown>, ctx.now)), 1900); // النتيجة بترجع بأسماء ← تترمّز قبل الموديل
        } catch (toolErr) { console.warn('assistant tool failed:', toolErr instanceof Error ? toolErr.constructor.name : 'unknown'); toolResult = ''; }
      }
    }
  } catch (e) {
    if (e instanceof AiUnavailable) { if (job.attempts >= 2) return finish('failed', null, null, 'unavailable'); throw e; } // نفس سياسة خطوة الرد: بعد المحاولات الصف بيتقفل failed
    toolResult = '';
  }
  // خطوة ٢: الرد من نتيجة الأداة بس.
  const system = [
    'أنت «مساعد وحي»، مساعد ذكي جوه سيستم إدارة أكاديمية وحي. رد بالعربي المصري البسيط والمهذب، باختصار وبشكل منظم (نقط قصيرة لو فيه أكتر من معلومة). متكررش نفس الجملة.',
    'ممنوع تخترع أرقام أو أسماء أو بيانات مش مكتوبة في بلوك البيانات. مبتقدرش تعمل أي تغيير أو تبعت أي رسالة؛ بتقرا وتشرح بس. لو البيانات مش كفاية قول كده واقترح الشاشة اللي فيها التفاصيل. معندكش تليفونات أو إيميلات.',
    SYSTEM_GUIDE,
    `دور المستخدم: ${ROLE_AR[row.role] ?? row.role}. النهارده بتوقيت القاهرة: ${cairoDay(ctx.now)}.`,
  ].join('\n');
  const prompt = [
    toolResult ? '' : 'بيانات من السيستم: مفيش بيانات اتجابت للسؤال ده.',
    buildDataBlock(row.role as Role, [
      ...(row.page ? [{ key: 'system.page', value: row.page, cap: 100 }] : []),
      ...(toolResult ? [{ key: 'system.tool_result', value: 'بيانات من السيستم (بصلاحية المستخدم):\n' + toolResult, cap: 2000 }] : []),
      ...past.map((t) => ({ key: 'staff.chat_text', value: t, cap: 700 })),
      { key: 'staff.chat_text', value: question, cap: 1000 },
    ], { redactNames: names }), // زي خطوة التوجيه: مترمّز + حارس إضافي
  ].filter(Boolean).join('\n');
  try {
    const text = await ask(ctx, prompt, MAX_OUT.chat, system, true);
    if (text === null) return finish('failed', null);
    // النسخة الآمنة بتتخزن مترمّزة ومغسولة بقاموس اللحظة (حتى لو الموديل لفظ اسمًا من عنده) — العرض بيتركب من الأصل.
    // مراجعة جزء ٢٠ N1: رمز مقتبس من التاريخ أو حرفي مش في خريطة الطلب ده مبيطلعش خام — بيتحول لـ [اسم] في العرض.
    const display = displayText(masker.restore(text));
    return finish('ready', display, buildSafeHistory(question, masker.mask(scrub(text)))); // تركيب محلي: الرموز بترجع أسماء في العرض المخزن
  } catch (e) {
    if (e instanceof AiUnavailable && job.attempts >= 2) return finish('failed', null, null, 'unavailable');
    throw e;
  }
}

/**
 * عرض رد المساعد: أي رمز اسم (مملح، متداخل، أو ناقص) بيتحول لـ «الاسم»، وأي قوس مربع خام بيتشال.
 * قرار أحمد 4 Dec 2026: ممنوع أي رد فيه [ أو ] أو رمز خام يوصل للمستخدم.
 */
export function displayText(text: string): string {
  // ١) أي شكل لرمز الاسم (مملح، متداخل، أو ناقص) ← «الاسم محجوب». ٢) أي قوس مربع فاضل بيتشال خالص.
  const out = text.replace(/\[[0-9A-Za-z]{0,8}\[?اسم\]?[٠-٩0-9]*\]/g, 'الاسم محجوب');
  // قرار أحمد: ممنوع «الاسم محجوب» أكتر من مرة في نفس الجملة.
  return out.replace(/[\[\]]/g, '').replace(/(?:الاسم محجوب)(?:\s*(?:و|،|,|\/)\s*الاسم محجوب)+/g, 'الاسم محجوب');
}
