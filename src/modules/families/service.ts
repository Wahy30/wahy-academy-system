import { MAX_NAME_UNITS, normalizedMultilineText } from '../../shared/text';
import { nameSearchClause, phoneSearchClause } from '../../shared/search';
// منطق وحدة families — الكاتب الوحيد لجداولها.
// قاعدة الـ race (TASKS.md مهمة ٣): أي UPDATE بيعتمد على قيمة اتقرت قبله ← `WHERE updated_at = ?` في الـ UPDATE نفسه
// + tx.expect() اللي بيحوّل «الصف اتغير» (changes = 0) لـ conflict ويرفض الـ batch كله (مفيش audit ولا حدث كذابين).
// مفيش log لأي بيانات شخصية أو أرقام.
import { ApiError, type Authorization } from '../../contracts/api';
import type { Tx } from '../../contracts/module';
import { CURRENCIES } from '../../contracts/types';
import { phoneDefaults } from '../../shared/phone';
import { readConfig } from '../../config/read';
import { parseLimit } from '../../shared/limit';
import { assignee, bool, childFields, contactsInput, email, expected, fail, me, nextStepAt, oneOf, phone, queueChild, queueFamily, text, timeZone } from './create-ops';
export { NEXT_STEP_PAST_GRACE_MS } from './create-ops';
import { mergeImportRows, eraseImportRows, invalidateRemovedPhone } from './import-privacy';
import { isUlid, ulid } from '../../shared/ulid';
import { maskRedacted, redactAudit, redactRelated, REDACTED, type RedactionTarget } from '../../worker/audit-redaction';
import { cardSuppressionIdentities, isSuppressed, liftSuppression, suppressionIdentities, suppressionMatchIdentities, writeSuppression, type OptOutChannel } from './opt-out';
import { getUserRef, settingNumber } from '../core/queries';
import {
  ANONYMIZE_REASON_KEYS,
  CHILD_GOAL_KEYS,
  CHILD_LEVEL_KEYS,
  OBJECTION_KEYS,
  PRIORITIES,
  QUALIFICATION_QUESTION_KEYS,
  RELATIONS,
  SOURCE_KEYS,
  TEACHER_GENDER_PREFS,
} from './keys';
import { canonicalFamilyId, CANONICAL_FAMILY_SQL, canSeePhones, FAMILY_AND_MERGED_SQL, getFamilyScoped, MERGED_CHAIN_SQL, scopeWhere, type ContactRow, type FamilyRow } from './queries';

type Input = Record<string, unknown>;

export interface Ctx {
  db: D1Database;
  tx: Tx;
  auth: Authorization;
  now: Date;
}

// ---------- تحقق المدخلات ----------

/** commit مع تحويل قيود الـ DB لـ conflict (نفس الرقم في كارتين، سباق على نفس الصف). */
async function commit(tx: Tx): Promise<void> {
  try {
    await tx.commit();
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    // migration 0010: كتابة بيانات شخصية على كارت مخفي (سباق مع الإخفاء) ← الـ batch كله اترفض.
    if (msg.includes('family_anonymized')) throw new ApiError('conflict', 'card was anonymized');
    // migration 0012: سطر جديد على كارت اتدمج/اتمسح في نفس اللحظة.
    if (msg.includes('family_closed')) throw new ApiError('conflict', 'card was merged or deleted');
    if (/UNIQUE constraint failed: family_contacts\.phone_e164/i.test(msg)) throw new ApiError('conflict', 'الرقم مسجل');
    if (/UNIQUE constraint failed/i.test(msg)) throw new ApiError('conflict', 'duplicate record');
    throw e;
  }
}

// ---------- القراءة ----------

function contactView(c: ContactRow, phones: boolean) {
  return {
    id: c.id,
    relation: c.relation,
    is_primary: c.is_primary === 1,
    has_whatsapp: c.has_whatsapp === null ? null : c.has_whatsapp === 1,
    updated_at: c.updated_at,
    ...(phones ? { phone_e164: c.phone_e164 } : {}),
  };
}

function familyView(f: FamilyRow) {
  return {
    ...f,
    next_step: maskRedacted(f.next_step), // Gemini 134: تفاصيل أسرة مخفية مفيهاش «[REDACTED]» خام
    out_of_market: f.out_of_market === 1,
    contact_opt_out: f.contact_opt_out === 1,
    ads_opt_out: f.ads_opt_out === 1,
  };
}

// First name only. Arabic compound first names ("عبد الله", "أبو بكر") keep their second word; everything else keeps the first word.
const COMPOUND_FIRST = new Set(['عبد', 'عبيد', 'أبو', 'ابو', 'أم', 'ام', 'ابن', 'بن', 'ذو', 'ذي']);
const firstWord = (v: unknown): string | null => {
  if (typeof v !== 'string' || !v.trim()) return null;
  const w = v.trim().split(/\s+/);
  return COMPOUND_FIRST.has(w[0]!) && w[1] ? w[0] + ' ' + w[1] : w[0]!;
};
/** One call for list screens: first names only (parent and children), only for families inside the caller's scope. Out-of-scope or unknown ids are simply absent. Marketing gets none (the card blanks names for that role). */
export async function familyNames(ctx: Ctx, rawIds: string | undefined) {
  if ((rawIds ?? '').length > 100 * 65) throw new ApiError('validation', 'ids must be 1 to 100 comma-separated family ids');
  const ids = [...new Set((rawIds ?? '').split(',').map((x) => x.trim()).filter(Boolean))];
  if (ids.length === 0 || ids.length > 100 || ids.some((x) => x.length > 64 || !/^[A-Za-z0-9_-]+$/.test(x))) throw new ApiError('validation', 'ids must be 1 to 100 comma-separated family ids');
  // Null-prototype maps: ids like "__proto__" are plain keys, never the object prototype.
  const names = new Map<string, { parent_name: string | null; children: Map<string, string> }>();
  const render = () => ({ names: Object.fromEntries([...names].map(([id, v]) => [id, { parent_name: v.parent_name, children: Object.fromEntries(v.children) }])) });
  if (ctx.auth.principal.kind === 'user' && ctx.auth.principal.role === 'marketing') return render();
  const sc = scopeWhere(ctx.auth, 'f.assignee_id');
  // One JSON parameter for the ids (D1 allows 100 bound variables per statement), same visibility as the family card: not deleted/merged, not anonymized, inside scope.
  const idsJson = JSON.stringify(ids);
  // استعلامين مستقلين ← batch واحد (رحلة واحدة لـ D1 بدل اتنين ورا بعض)؛ الأطفال بيتفلتروا بنفس شروط الأسرة فمفيش اعتماد على النتيجة الأولى.
  const [famRes, kidRes] = await ctx.db.batch<any>([
    ctx.db.prepare(`SELECT f.id, f.parent_name FROM families f WHERE f.id IN (SELECT value FROM json_each(?)) AND f.deleted_at IS NULL AND f.merged_into_id IS NULL AND f.anonymized_at IS NULL AND ${sc.sql}`).bind(idsJson, ...sc.params),
    ctx.db.prepare(`SELECT c.id, c.family_id, c.name FROM children c JOIN families f ON f.id = c.family_id WHERE c.family_id IN (SELECT value FROM json_each(?)) AND c.deleted_at IS NULL AND f.deleted_at IS NULL AND f.merged_into_id IS NULL AND f.anonymized_at IS NULL AND ${sc.sql}`).bind(idsJson, ...sc.params),
  ]);
  const fams = famRes!.results as { id: string; parent_name: string | null }[];
  if (fams.length === 0) return render();
  const kids = kidRes!.results as { id: string; family_id: string; name: string | null }[];
  for (const f of fams) names.set(f.id, { parent_name: firstWord(f.parent_name), children: new Map() });
  for (const k of kids) { const n = firstWord(k.name); const e = names.get(k.family_id); if (n && e) e.children.set(k.id, n); }
  return render();
}

export async function getCard(ctx: Ctx, id: string) {
  const f = await getFamilyScoped(ctx.db, ctx.auth, id);
  const phones = canSeePhones(ctx.auth);
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  const marketing = ctx.auth.principal.kind === 'user' && ctx.auth.principal.role === 'marketing';
  const [contacts, children, answers, objections, referrals, attribution] = await ctx.db.batch<Record<string, unknown>>([
    ctx.db.prepare('SELECT * FROM family_contacts WHERE family_id = ?1 AND deleted_at IS NULL ORDER BY is_primary DESC, created_at').bind(id),
    ctx.db.prepare('SELECT * FROM children WHERE family_id = ?1 AND deleted_at IS NULL ORDER BY created_at').bind(id),
    ctx.db.prepare('SELECT id, question_key, answer, answered_at, updated_at FROM qualification_answers WHERE family_id = ?1 AND deleted_at IS NULL').bind(id),
    ctx.db.prepare('SELECT id, objection_key, note, at FROM family_objections WHERE family_id = ?1 AND deleted_at IS NULL ORDER BY at').bind(id),
    ctx.db
      .prepare('SELECT * FROM referrals WHERE (referrer_family_id = ?1 OR referred_family_id = ?1) AND deleted_at IS NULL ORDER BY created_at')
      .bind(id),
    ctx.db.prepare('SELECT * FROM ads_attribution WHERE family_id = ?1 AND deleted_at IS NULL ORDER BY clicked_at').bind(id),
  ]);
  return {
    family: familyView(marketing ? { ...f, email: null, notes: null } : f),
    contacts: (contacts!.results as unknown as ContactRow[]).map((c) => contactView(c, phones)),
    children: marketing ? children!.results.map(c => ({ ...c, name: null })) : children!.results,
    qualification_answers: answers!.results,
    objections: marketing ? objections!.results.map(o => ({ ...o, note: null })) : objections!.results,
    // B-referral decided by delegation (revocable): marketing sees that a referral exists, not the reward amount.
    referrals: marketing ? referrals!.results.map(r => ({ ...r, reward_value: null, reward_currency: null })) : referrals!.results,
    attribution: attribution!.results,
  };
}

export async function listFamilies(ctx: Ctx, q: { limit?: string; cursor?: string; stage?: string; phone?: string; name?: string }) {
  const s = scopeWhere(ctx.auth, 'f.assignee_id');
  const where = ['f.deleted_at IS NULL', s.sql];
  const params: unknown[] = [...s.params];
  if (q.stage) {
    where.push('f.stage_key = ?');
    params.push(q.stage);
  }
  // بحث الاسم والرقم من الطبقة المشتركة (src/shared/search.ts) — نفس السلوك في كل الشاشات.
  // بحث واحد للاسم أو اسم الطفل (قرار ٤/٤): نفس تطبيع الأسماء، والأسر المخفية ما بترجعش من مطابقة الطفل.
  const nameClause = q.name ? nameSearchClause('f.parent_name', q.name) : null;
  const childClause = q.name ? nameSearchClause('c.name', q.name) : null;
  // طلب المالك ٤/١٢ (ب): نفس الخانة تدوّر كمان بآخر أرقام الموبايل — بنفس الـscope وبنفس صلاحية الأرقام.
  const phoneInName = q.name && canSeePhones(ctx.auth) ? phoneSearchClause('phone_e164', q.name) : null;
  if (nameClause || phoneInName) {
    const ors: string[] = [];
    if (nameClause) {
      ors.push(nameClause.sql, `(f.anonymized_at IS NULL AND f.id IN (SELECT c.family_id FROM children c WHERE c.deleted_at IS NULL AND ${childClause!.sql}))`);
      params.push(...nameClause.params, ...childClause!.params);
    }
    if (phoneInName) {
      ors.push(`f.id IN (SELECT family_id FROM family_contacts WHERE deleted_at IS NULL AND ${phoneInName.sql})`);
      params.push(...phoneInName.params);
    }
    where.push(`(${ors.join(' OR ')})`);
  }
  if (q.phone) {
    if (!canSeePhones(ctx.auth)) throw new ApiError('forbidden', 'phone search needs families.phones.read');
    const phoneClause = phoneSearchClause('phone_e164', q.phone);
    if (!phoneClause) fail('رقم البحث قصير');
    where.push(`f.id IN (SELECT family_id FROM family_contacts WHERE deleted_at IS NULL AND ${phoneClause!.sql})`);
    params.push(...phoneClause!.params);
  }
  // بند 5 من دفعة الأرقام (رِلي المنسق): إجمالي حقيقي بنفس الفلاتر من غير مؤشر الصفحة، زي المهام.
  const total = (await ctx.db.prepare(`SELECT COUNT(*) AS n FROM families f WHERE ${where.join(' AND ')}`).bind(...params).first<{ n: number }>())!.n;
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  if (q.cursor !== undefined) {
    if (!isUlid(q.cursor)) fail('مؤشر الصفحة غير صالح');
    where.push('f.id < ?');
    params.push(q.cursor);
  }
  const limit = parseLimit(q.limit);
  const phones = canSeePhones(ctx.auth);
  const { results } = await ctx.db
    .prepare(
      `SELECT f.id, f.parent_name, f.source_key, f.stage_key, f.priority, f.next_step, f.next_step_at, f.assignee_id,
              f.out_of_market, f.contact_opt_out, f.timezone, f.updated_at
              ${phones ? ', (SELECT phone_e164 FROM family_contacts c WHERE c.family_id = f.id AND c.is_primary = 1 AND c.deleted_at IS NULL) AS primary_phone' : ''}
       FROM families f WHERE ${where.join(' AND ')} ORDER BY f.id DESC LIMIT ?`,
    )
    .bind(...params, limit)
    .all<{ id: string; out_of_market: number; contact_opt_out: number }>();
  // اسم الطفل المطابق (لو المطابقة جت من الطفل) — استعلام واحد للصفحة كلها، مش استعلام لكل صف.
  const matchedChild = new Map<string, string>();
  if (childClause && results.length > 0) {
    const rows = await ctx.db
      .prepare(`SELECT c.family_id, c.name FROM children c WHERE c.deleted_at IS NULL AND c.family_id IN (${results.map(() => '?').join(',')}) AND ${childClause.sql} ORDER BY c.name`)
      .bind(...results.map((r) => r.id), ...childClause.params)
      .all<{ family_id: string; name: string }>();
    for (const row of rows.results) if (!matchedChild.has(row.family_id)) matchedChild.set(row.family_id, row.name);
  }
  return {
    // Gemini 134: أسرة مخفية الهوية بتفضل في القائمة، و next_step المخزن «[REDACTED]» ممنوع يخرج خام — نفس تسمية الستر المعتمدة.
    families: results.map((r) => ({ ...r, next_step: maskRedacted((r as { next_step?: string | null }).next_step), out_of_market: r.out_of_market === 1, contact_opt_out: r.contact_opt_out === 1, matched_child: matchedChild.get(r.id) ?? null })),
    next_cursor: results.length === limit ? results[results.length - 1]!.id : null,
    total,
  };
}

/** فحص قبل الإنشاء: الرقم ده عليه كارت؟ (الـ id بيرجع بس لو الكارت جوه نطاقك). */
export async function lookupPhone(ctx: Ctx, raw: unknown) {
  if (!canSeePhones(ctx.auth)) throw new ApiError('forbidden', 'needs families.phones.read');
  const e164 = phone(raw);
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  // Preserve reserved contacts and follow any merge chain (TASKS.md:59); check liveness and scope on the final card.
  const r = await ctx.db
    .prepare(
      `SELECT f.id, f.assignee_id, f.merged_into_id, f.deleted_at, f.anonymized_at FROM family_contacts c JOIN families f ON f.id = c.family_id WHERE c.phone_e164 = ?1`,
    )
    .bind(e164)
    .first<Pick<FamilyRow, 'id' | 'assignee_id' | 'merged_into_id' | 'deleted_at' | 'anonymized_at'>>();
  if (!r) return { phone_e164: e164, exists: false, family_id: null };
  const finalId = r.merged_into_id ? await canonicalFamilyId(ctx.db, r.id) : r.id;
  const final = r.merged_into_id ? await ctx.db.prepare('SELECT assignee_id, deleted_at, anonymized_at FROM families WHERE id = ?1').bind(finalId).first<Pick<FamilyRow, 'assignee_id' | 'deleted_at' | 'anonymized_at'>>() : r;
  if (!final || final.deleted_at !== null || final.anonymized_at !== null) return { phone_e164: e164, exists: false, family_id: null };
  const visible = ctx.auth.scope === 'all' || final.assignee_id === me(ctx.auth);
  return { phone_e164: e164, exists: true, family_id: visible ? finalId : null };
}

// ---------- إنشاء الكارت ----------

export async function createFamily(ctx: Ctx, input: Input) {
  const id = await queueFamily(ctx, input);
  await commit(ctx.tx);
  return getCard({ ...ctx }, id);
}

// ---------- تعديل الكارت ----------

export async function updateFamily(ctx: Ctx, id: string, input: Input) {
  const { db, tx, auth, now } = ctx;
  const before = await getFamilyScoped(db, auth, id);
  const exp = expected(input.expected_updated_at);
  if (exp !== before.updated_at) throw new ApiError('conflict', 'card changed since you loaded it; reload');
  if (before.anonymized_at) throw new ApiError('conflict', 'card was anonymized');

  const set: Record<string, unknown> = {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(input, k);
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  if (has('parent_name')) set.parent_name = text(input.parent_name, 'parent_name', MAX_NAME_UNITS, true);
  if (has('email')) set.email = email(input.email);
  if (has('country')) set.country = text(input.country, 'country', 2);
  if (has('state_city')) set.state_city = text(input.state_city, 'state_city', 120);
  if (has('language')) set.language = text(input.language, 'language', 20);
  if (has('notes')) set.notes = text(input.notes, 'notes', 2000);
  if (has('source_key')) set.source_key = oneOf(input.source_key, SOURCE_KEYS, 'source_key', true);
  if (has('priority')) set.priority = oneOf(input.priority, PRIORITIES, 'priority');
  if (has('next_step')) set.next_step = text(input.next_step, 'next_step', 300, true);
  if (has('next_step_at')) set.next_step_at = nextStepAt(input.next_step_at, now);
  if (has('assignee_id')) set.assignee_id = await assignee(db, auth, input.assignee_id);
  if (has('out_of_market')) set.out_of_market = bool(input.out_of_market, 'out_of_market') ? 1 : 0;
  if (has('timezone') && input.timezone !== null) {
    // الموظف غيّرها ← manual.
    set.timezone = timeZone(input.timezone);
    set.timezone_source = 'manual';
  } else if (input.timezone_source === 'auto') {
    // رجوع للافتراضي من الرقم الأساسي الحالي.
    const p = await db
      .prepare('SELECT phone_e164 FROM family_contacts WHERE family_id = ?1 AND is_primary = 1 AND deleted_at IS NULL')
      .bind(id)
      .first<{ phone_e164: string }>();
    set.timezone = p ? phoneDefaults(p.phone_e164, { canada: (await readConfig(db, 'crm_sales.market_canada')) === 1 }).timezone : null;
    set.timezone_source = 'auto';
  } else if (has('timezone_source')) fail('timezone_source: send timezone to set manual, or "auto"');

  const fields = Object.keys(set).filter((k) => set[k] !== (before as unknown as Input)[k]);
  if (fields.length === 0) return getCard(ctx, id);
  // تغيير إيميل دخول البوابة بيلغي كل لينكات وجلسات الإيميل القديم (portal_auth_version بتترفع مع التغيير).
  const normMail = (v: unknown) => String(v ?? '').trim().toLowerCase();
  const emailChanged = fields.includes('email') && normMail(set.email) !== normMail(before.email);
  const at = now.toISOString();
  const cols = fields.map((k, i) => `${k} = ?${i + 3}`).join(', ') + (emailChanged ? ', portal_auth_version = portal_auth_version + 1' : '');
  tx.expect('families', id, exp);
  tx.run(
    `UPDATE families SET ${cols}, updated_at = ?2 WHERE id = ?1 AND updated_at = ?${fields.length + 3}`,
    [id, at, ...fields.map((k) => set[k]), exp],
    {
      entity: 'families', entityId: id, action: 'update',
      before: Object.fromEntries(fields.map((k) => [k, (before as unknown as Input)[k]])),
      after: Object.fromEntries(fields.map((k) => [k, set[k]])),
    },
  );
  // بند التشديد ٢ (S7): تعديل الإيميل بيتعامل زي إضافة رقم — الاتجاهين.
  if (emailChanged) {
    const mailIds = await suppressionIdentities({ email: set.email as string | null });
    const mailMatch = await suppressionMatchIdentities({ email: set.email as string | null });
    if (mailIds.length) {
      if (before.contact_opt_out === 1) writeSuppression(tx, 'messages', mailIds, id, at);
      if (before.ads_opt_out === 1) writeSuppression(tx, 'ads', mailIds, id, at);
      if (before.contact_opt_out !== 1 && (await isSuppressed(db, 'messages', mailMatch))) {
        tx.run(`UPDATE families SET contact_opt_out = 1, contact_opt_out_at = COALESCE(contact_opt_out_at, ?2), updated_at = ?2 WHERE id = ?1 AND contact_opt_out = 0`, [id, at], {
          entity: 'families', entityId: id, action: 'opt_out', after: { contact_opt_out: true, source: 'suppression' },
        });
        writeSuppression(tx, 'messages', await cardSuppressionIdentities(db, [id], { email: set.email as string | null }), id, at);
      }
      if (before.ads_opt_out !== 1 && (await isSuppressed(db, 'ads', mailMatch))) {
        tx.run(`UPDATE families SET ads_opt_out = 1, ads_opt_out_at = COALESCE(ads_opt_out_at, ?2), updated_at = ?2 WHERE id = ?1 AND ads_opt_out = 0`, [id, at], {
          entity: 'families', entityId: id, action: 'ads_opt_out', after: { ads_opt_out: true, source: 'suppression' },
        });
        writeSuppression(tx, 'ads', await cardSuppressionIdentities(db, [id], { email: set.email as string | null }), id, at);
      }
    }
  }
  tx.emit('family.updated', { familyId: id, fields });
  await commit(tx);
  return getCard(ctx, id);
}

/** «ماتتواصلوش معايا». مبيمسحش حاجة — بيوقف المتابعة والرسايل (tasks/conversations بيقروا isOptedOut).
 * بند التشديد ٢: قناة الإعلانات (channel:'ads') منفصلة عن قناة الرسايل؛ المنع بيتسجل في سجل كبت بالـ hash
 * (بيعيش بعد إخفاء الهوية وبيخلي أي كارت جديد بنفس الرقم/الإيميل يبدأ ممنوع)، ورجوع الموافقة محتاج دليل
 * بيتسجل في الـ audit وبيترفع الكبت المطابق. */
export async function setOptOut(ctx: Ctx, id: string, input: Input) {
  const { db, tx, auth, now } = ctx;
  if (input.channel !== undefined && input.channel !== 'ads' && input.channel !== 'messages') throw new ApiError('validation', 'unknown channel');
  const channel: OptOutChannel = input.channel === 'ads' ? 'ads' : 'messages';
  const flag = channel === 'ads' ? 'ads_opt_out' : 'contact_opt_out';
  const flagAt = channel === 'ads' ? 'ads_opt_out_at' : 'contact_opt_out_at';
  const before = await getFamilyScoped(db, auth, id);
  const exp = expected(input.expected_updated_at);
  const optOut = bool(input.opt_out, 'opt_out');
  if (before.anonymized_at && !optOut) throw new ApiError('conflict', 'card was anonymized');
  if ((before[flag] === 1) === optOut) return getCard(ctx, id);
  // رجوع الموافقة بدليل (الافتراضي الأأمن لحد قرار المالك): الدليل إجباري ومقروء في الـ audit.
  // رجوع الموافقة (الأشد أمانًا لحد قرار المالك): مالك/إدارة بس، ودليل بطول معقول (مرجع رسالة/لقطة مش كلمة).
  if (!optOut && (auth.principal.kind !== 'user' || !['owner', 'admin'].includes(auth.principal.role))) throw new ApiError('forbidden', 'role cannot lift an opt-out');
  const evidence = optOut ? null : text(input.evidence, 'evidence', 500, true);
  if (evidence !== null && evidence.length < 10) throw new ApiError('validation', 'evidence too short');
  const at = now.toISOString();
  tx.expect('families', id, exp);
  tx.run(
    `UPDATE families SET ${flag} = ?2, ${flagAt} = ?3, updated_at = ?4 WHERE id = ?1 AND updated_at = ?5`,
    [id, optOut ? 1 : 0, optOut ? at : null, at, exp],
    { entity: 'families', entityId: id, action: `${channel === 'ads' ? 'ads_' : ''}opt_${optOut ? 'out' : 'in'}`, before: { [flag]: !optOut }, after: optOut ? { [flag]: true } : { [flag]: false, evidence } },
  );
  const phones = (
    await db.prepare('SELECT phone_e164 FROM family_contacts WHERE family_id = ?1 AND deleted_at IS NULL AND phone_e164 IS NOT NULL').bind(id).all<{ phone_e164: string }>()
  ).results.map((r) => r.phone_e164);
  const ids = await suppressionIdentities({ email: before.email, phones });
  if (optOut) writeSuppression(tx, channel, ids, id, at);
  else {
    // رفع الكبت بيشمل كمان الصفوف اللي الكارت ده نفسه كتبها (مثلًا هويات كارت اندمج فيه) عشان متفضلش يتيمة.
    const own = (await db.prepare(`SELECT identity_kind AS kind, identity_hash AS hash FROM opt_out_suppression WHERE family_id IN (SELECT ?1 UNION SELECT id FROM families WHERE merged_into_id = ?1) AND channel = ?2 AND lifted_at IS NULL AND reason <> 'erasure'`).bind(id, channel).all<{ kind: 'email' | 'phone'; hash: string }>()).results;
    // كارت تاني لسه ممنوع على نفس القناة وبيشارك نفس الرقم/الإيميل ← الـ hash ده بيفضل مكبوت (مراجعة Gemini N1 على جزء ٣٩).
    const flagCol = channel === 'ads' ? 'ads_opt_out' : 'contact_opt_out';
    // الحماية بالهاش القانوني: كل كارت تاني لسه ممنوع على القناة (حي، مش مندمج) هوياته (وهويات الكروت المندمجة فيه) كلها بتفضل مكبوتة،
    // من غير مطابقة إيميل/رقم بـ SQL (lower/trim مش هو المُطبّع القانوني).
    const others = (await db.prepare(
      `SELECT id FROM families WHERE ${flagCol} = 1 AND id <> ?1 AND deleted_at IS NULL AND merged_into_id IS NULL AND anonymized_at IS NULL`,
    ).bind(id).all<{ id: string }>()).results;
    const keep = new Set<string>();
    for (const o of others) {
      for (const i of await cardSuppressionIdentities(db, [o.id])) keep.add(i.kind + ':' + i.hash);
      // الكارت الناتج من دمج: هويات الكروت المندمجة فيه (وصفوف الكبت اللي كتبها) لسه مطلوبة.
      const merged = (await db.prepare(MERGED_CHAIN_SQL).bind(o.id).all<{ id: string }>()).results.map((r) => r.id);
      if (merged.length) for (const i of await cardSuppressionIdentities(db, merged)) keep.add(i.kind + ':' + i.hash);
    }
    const liftIds = [...(await suppressionMatchIdentities({ email: before.email, phones })), ...own].filter((i) => !keep.has(i.kind + ':' + i.hash));
    await liftSuppression(db, tx, channel, liftIds, evidence!, at);
  }
  tx.emit('family.updated', { familyId: id, fields: [flag] });
  await commit(tx);
  return getCard(ctx, id);
}

/** م1112/P1: ملء رجعي لسجل الكبت للكروت اللي اتمنعت قبل وجود السجل (ترحيل 0118).
 * Job وليس SQL لأن الهاش محتاج sha256. بيكتب لكل كارت ممنوع (غير مخفي) كل هوياته الحية،
 * وبيعدّ الكروت المخفية الممنوعة اللي ميقدرش يسترجع هوياتها (رقمها/إيميلها اتمسحوا). */
export async function backfillOptOutSuppression(ctx: Ctx) {
  const { db, tx, auth, now } = ctx;
  // الافتراضي الأأمن لحد قرار المالك: تشغيلة الملء لمالك/إدارة بس.
  if (auth.principal.kind !== 'user' || !['owner', 'admin'].includes(auth.principal.role)) throw new ApiError('forbidden', 'role cannot run the backfill');
  const at = now.toISOString();
  const flagged = (
    await db
      .prepare(`SELECT id, contact_opt_out, ads_opt_out, email FROM families WHERE (contact_opt_out = 1 OR ads_opt_out = 1) AND anonymized_at IS NULL AND deleted_at IS NULL`)
      .all<{ id: string; contact_opt_out: number; ads_opt_out: number; email: string | null }>()
  ).results;
  let rows = 0, skipped = 0, unhashable = 0;
  // العدّ الحقيقي مش بيشوف كتابة الـ tx: هوية مشتركة بين كارتين في نفس التشغيلة كانت بتتعدّ جديدة مرتين.
  // Set في الذاكرة للي اتكتب خلال التشغيلة + عدّ قاعدة البيانات للباقي.
  const written = new Set<string>();
  for (const f of flagged) {
    const phones = (
      await db.prepare('SELECT phone_e164 FROM family_contacts WHERE family_id = ?1 AND phone_e164 IS NOT NULL').bind(f.id).all<{ phone_e164: string }>()
    ).results.map((r) => r.phone_e164);
    const rawIds = await suppressionIdentities({ email: f.email, phones });
    // هوية مكررة جوه نفس الكارت (رقم متسجل مرتين مثلًا) بتضلل العدّ — إزالة تكرار لكل كارت.
    const seenIds = new Set<string>();
    const ids = rawIds.filter((i) => (seenIds.has(i.hash) ? false : (seenIds.add(i.hash), true)));
    if (!ids.length) unhashable++; // كارت ممنوع بلا هوية قابلة للتجزئة — يتراجع بشريًا قبل الإطلاق (G-OPS)
    for (const channel of ['messages', 'ads'] as const) {
      if ((channel === 'messages' ? f.contact_opt_out : f.ads_opt_out) !== 1) continue;
      // العدّ حقيقي: الصف الموجود أصلًا (حتى لو مرفوع) بيتحدث مش بيتكتب من جديد.
      const freshIds = ids.filter((i) => !written.has(`${channel}:${i.hash}`));
      const existingDb = freshIds.length
        ? (await db.prepare(`SELECT COUNT(*) AS n FROM opt_out_suppression WHERE channel = ?1 AND identity_hash IN (SELECT value FROM json_each(?2))`).bind(channel, JSON.stringify(freshIds.map((i) => i.hash))).first<{ n: number }>())!.n
        : 0;
      const existing = ids.length - freshIds.length + existingDb;
      writeSuppression(tx, channel, ids, f.id, at);
      for (const i of ids) written.add(`${channel}:${i.hash}`);
      rows += ids.length - existing;
      skipped += existing;
    }
  }
  const unrecoverable = (
    await db
      .prepare(`SELECT COUNT(*) AS n FROM families WHERE (contact_opt_out = 1 OR ads_opt_out = 1) AND anonymized_at IS NOT NULL`)
      .first<{ n: number }>()
  )!.n;
  // تسجيل التشغيل كحدث (جدول settings ملك موديول core — الحارس بيمنع الكتابة فيه من هنا).
  tx.emit('families.optOutSuppressionBackfilled', { at, families: flagged.length, rows, skipped, unrecoverableAnonymized: unrecoverable, unhashable });
  await commit(tx);
  return { families: flagged.length, rows, skipped, unrecoverable_anonymized: unrecoverable, unhashable };
}

// ---------- الأرقام ----------

export async function addContact(ctx: Ctx, familyId: string, input: Input) {
  const { db, tx, auth, now } = ctx;
  const f = await getFamilyScoped(db, auth, familyId);
  if (f.anonymized_at) throw new ApiError('conflict', 'card was anonymized');
  const [c] = contactsInput([input]);
  c!.is_primary = input.is_primary === true;
  // decided by Ahmed's delegation (1:13 AM) with ChatGPT/engineer agreement; owners have NOT seen it
  const owner = await db.prepare('SELECT id, family_id, deleted_at, updated_at FROM family_contacts WHERE phone_e164 = ?1').bind(c!.phone_e164).first<Pick<ContactRow, 'id' | 'family_id' | 'deleted_at' | 'updated_at'>>();
  if (owner && (owner.family_id !== familyId || owner.deleted_at === null)) throw new ApiError('conflict', 'الرقم مسجل');
  const at = now.toISOString();
  const cid = owner?.id ?? ulid();
  if (c!.is_primary) {
    tx.run(
      `UPDATE family_contacts SET is_primary = 0, updated_at = ?2 WHERE family_id = ?1 AND is_primary = 1 AND deleted_at IS NULL`,
      [familyId, at],
      { entity: 'family_contacts', entityId: familyId, action: 'unset_primary' },
    );
  }
  if (owner) {
    // Restore only this family's reserved number; tx.expect excludes soft-deleted rows.
    tx.assert('SELECT 1 FROM family_contacts WHERE id = ?1 AND family_id = ?2 AND phone_e164 = ?3 AND updated_at = ?4 AND deleted_at IS NOT NULL', [cid, familyId, c!.phone_e164, owner.updated_at]);
    tx.run(
      `UPDATE family_contacts SET relation = ?2, is_primary = ?3, has_whatsapp = ?4, deleted_at = NULL, updated_at = ?5
       WHERE id = ?1 AND family_id = ?6 AND updated_at = ?7 AND deleted_at IS NOT NULL`,
      [cid, c!.relation, c!.is_primary ? 1 : 0, c!.has_whatsapp === null ? null : c!.has_whatsapp ? 1 : 0, at, familyId, owner.updated_at],
      { entity: 'family_contacts', entityId: cid, action: 'restore', before: { deleted_at: owner.deleted_at }, after: { family_id: familyId, ...c, deleted_at: null } },
    );
  } else {
    tx.run(
      `INSERT INTO family_contacts (id, family_id, phone_e164, relation, is_primary, has_whatsapp, created_at, created_by, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?7)`,
      [cid, familyId, c!.phone_e164, c!.relation, c!.is_primary ? 1 : 0, c!.has_whatsapp === null ? null : c!.has_whatsapp ? 1 : 0, at, tx.actor],
      { entity: 'family_contacts', entityId: cid, action: 'create', after: { family_id: familyId, ...c } },
    );
  }
  // بند التشديد ٢: رقم متسجل في سجل الكبت بيفرض opt-out على الكارت (الأشد أمانًا) — القناتين.
  const supNew = await suppressionIdentities({ phones: [c!.phone_e164] });
  const supNewMatch = await suppressionMatchIdentities({ phones: [c!.phone_e164] });
  if (await isSuppressed(db, 'messages', supNewMatch)) {
    tx.run(`UPDATE families SET contact_opt_out = 1, contact_opt_out_at = COALESCE(contact_opt_out_at, ?2), updated_at = ?2 WHERE id = ?1 AND contact_opt_out = 0`, [familyId, at], {
      entity: 'families', entityId: familyId, action: 'opt_out', after: { contact_opt_out: true, source: 'suppression' },
    });
    tx.emit('family.updated', { familyId, fields: ['contact_opt_out'] });
    writeSuppression(tx, 'messages', await cardSuppressionIdentities(db, [familyId], { phones: [c!.phone_e164] }), familyId, at);
  }
  if (await isSuppressed(db, 'ads', supNewMatch)) {
    tx.run(`UPDATE families SET ads_opt_out = 1, ads_opt_out_at = COALESCE(ads_opt_out_at, ?2), updated_at = ?2 WHERE id = ?1 AND ads_opt_out = 0`, [familyId, at], {
      entity: 'families', entityId: familyId, action: 'ads_opt_out', after: { ads_opt_out: true, source: 'suppression' },
    });
    tx.emit('family.updated', { familyId, fields: ['ads_opt_out'] });
    writeSuppression(tx, 'ads', await cardSuppressionIdentities(db, [familyId], { phones: [c!.phone_e164] }), familyId, at);
  }
  // والعكس: كارت ممنوع واتضافله رقم جديد ← الرقم الجديد ينكتب في سجل الكبت للقناة الممنوعة.
  const famFlags = await db.prepare('SELECT contact_opt_out, ads_opt_out FROM families WHERE id = ?1').bind(familyId).first<{ contact_opt_out: number; ads_opt_out: number }>();
  if (famFlags?.contact_opt_out === 1) writeSuppression(tx, 'messages', supNew, familyId, at);
  if (famFlags?.ads_opt_out === 1) writeSuppression(tx, 'ads', supNew, familyId, at);
  tx.emit('family.updated', { familyId, fields: ['contacts'] });
  await commit(tx);
  return getCard(ctx, familyId);
}

async function contactOf(ctx: Ctx, familyId: string, contactId: string): Promise<ContactRow> {
  const f = await getFamilyScoped(ctx.db, ctx.auth, familyId);
  if (f.anonymized_at) throw new ApiError('conflict', 'card was anonymized');
  const c = await ctx.db
    .prepare('SELECT * FROM family_contacts WHERE id = ?1 AND family_id = ?2 AND deleted_at IS NULL')
    .bind(contactId, familyId)
    .first<ContactRow>();
  if (!c) throw new ApiError('not_found', 'contact not found');
  return c;
}

/** تعديل العلاقة/واتساب/الأساسي. الرقم نفسه ميتعدلش — رقم جديد = سطر جديد (CLAUDE.md §٦). */
export async function updateContact(ctx: Ctx, familyId: string, contactId: string, input: Input) {
  const { tx, now } = ctx;
  const c = await contactOf(ctx, familyId, contactId);
  const exp = expected(input.expected_updated_at);
  if (input.phone !== undefined || input.phone_e164 !== undefined) fail('a number cannot be edited; add the new number as a new contact');
  const relation = input.relation === undefined ? c.relation : oneOf(input.relation, RELATIONS, 'relation', true);
  const has_whatsapp = input.has_whatsapp === undefined ? c.has_whatsapp : input.has_whatsapp === null ? null : bool(input.has_whatsapp, 'has_whatsapp') ? 1 : 0;
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  if (input.is_primary !== undefined) bool(input.is_primary, 'is_primary');
  const makePrimary = input.is_primary === true && c.is_primary !== 1;
  if (input.is_primary === false && c.is_primary === 1) fail('set another number as primary instead');
  const at = now.toISOString();
  tx.expect('family_contacts', contactId, exp);
  if (makePrimary) {
    tx.run(
      `UPDATE family_contacts SET is_primary = 0, updated_at = ?2 WHERE family_id = ?1 AND is_primary = 1 AND deleted_at IS NULL`,
      [familyId, at],
      { entity: 'family_contacts', entityId: familyId, action: 'unset_primary' },
    );
  }
  tx.run(
    `UPDATE family_contacts SET relation = ?2, has_whatsapp = ?3, is_primary = ?4, updated_at = ?5 WHERE id = ?1 AND updated_at = ?6`,
    [contactId, relation, has_whatsapp, makePrimary ? 1 : c.is_primary, at, exp],
    {
      entity: 'family_contacts', entityId: contactId, action: 'update',
      before: { relation: c.relation, has_whatsapp: c.has_whatsapp, is_primary: c.is_primary === 1 },
      after: { relation, has_whatsapp, is_primary: makePrimary || c.is_primary === 1 },
    },
  );
  tx.emit('family.updated', { familyId, fields: ['contacts'] });
  await commit(tx);
  return getCard(ctx, familyId);
}

/** إزالة الرقم غير الأساسي مع الاحتفاظ بحجزه للأسرة؛ إخفاء الهوية يظل يمسحه. */
// decided by Ahmed's delegation (1:13 AM) with ChatGPT/engineer agreement; owners have NOT seen it
// TODO: admin transfer with a recorded reason (later, no route here).
export async function removeContact(ctx: Ctx, familyId: string, contactId: string, input: Input) {
  const { tx, now } = ctx;
  const c = await contactOf(ctx, familyId, contactId);
  const exp = expected(input.expected_updated_at);
  if (c.is_primary === 1) fail('cannot remove the primary number; set another number as primary first');
  const at = now.toISOString();
  tx.expect('family_contacts', contactId, exp);
  invalidateRemovedPhone(tx, contactId, at);
  tx.run(
    `UPDATE family_contacts SET deleted_at = ?2, updated_at = ?2 WHERE id = ?1 AND updated_at = ?3`,
    [contactId, at, exp],
    { entity: 'family_contacts', entityId: contactId, action: 'delete', before: { phone_e164: c.phone_e164, relation: c.relation } },
  );
  tx.emit('family.updated', { familyId, fields: ['contacts'] });
  await commit(tx);
  return getCard(ctx, familyId);
}

// ---------- الأطفال ----------

export async function addChild(ctx: Ctx, familyId: string, input: Input) {
  await queueChild(ctx, familyId, input, true);
  await commit(ctx.tx);
  return getCard(ctx, familyId);
}

async function childOf(ctx: Ctx, familyId: string, childId: string) {
  const f = await getFamilyScoped(ctx.db, ctx.auth, familyId);
  if (f.anonymized_at) throw new ApiError('conflict', 'card was anonymized');
  const c = await ctx.db
    .prepare('SELECT * FROM children WHERE id = ?1 AND family_id = ?2 AND deleted_at IS NULL')
    .bind(childId, familyId)
    .first<Record<string, unknown> & { updated_at: string }>();
  if (!c) throw new ApiError('not_found', 'child not found');
  return c;
}

export async function updateChild(ctx: Ctx, familyId: string, childId: string, input: Input) {
  const { tx, now } = ctx;
  const c = await childOf(ctx, familyId, childId);
  const exp = expected(input.expected_updated_at);
  const set = childFields(input, now, true);
  const fields = Object.keys(set).filter((k) => set[k] !== c[k]);
  if (!fields.length) return getCard(ctx, familyId);
  const at = now.toISOString();
  tx.expect('children', childId, exp);
  tx.run(
    `UPDATE children SET ${fields.map((k, i) => `${k} = ?${i + 3}`).join(', ')}, updated_at = ?2 WHERE id = ?1 AND updated_at = ?${fields.length + 3}`,
    [childId, at, ...fields.map((k) => set[k]), exp],
    {
      entity: 'children', entityId: childId, action: 'update',
      before: Object.fromEntries(fields.map((k) => [k, c[k]])),
      after: Object.fromEntries(fields.map((k) => [k, set[k]])),
    },
  );
  tx.emit('family.updated', { familyId, fields: ['children'] });
  await commit(tx);
  return getCard(ctx, familyId);
}

// decided by Ahmed's delegation (1:13 AM) with ChatGPT/engineer agreement; owners have NOT seen it
const CHILD_WITHOUT_ACTIVE_BOOKINGS_SQL = `SELECT 1 WHERE NOT EXISTS (
  SELECT 1 FROM subscriptions WHERE child_id = ?1 AND deleted_at IS NULL AND status IN ('active', 'paused')
) AND NOT EXISTS (
  SELECT 1 FROM lessons l JOIN subscriptions s ON s.id = l.subscription_id
  WHERE s.child_id = ?1 AND l.deleted_at IS NULL AND l.status = 'scheduled' AND l.starts_at >= ?2
) AND NOT EXISTS (
  SELECT 1 FROM trials WHERE child_id = ?1 AND deleted_at IS NULL AND status = 'booked'
)`;
const CHILD_BOOKING_CONFLICT = 'أنهِ الاشتراك أو ألغِ الحصة أو التجربة أولاً';
export async function removeChild(ctx: Ctx, familyId: string, childId: string, input: Input) {
  const { db, tx, now } = ctx;
  await childOf(ctx, familyId, childId);
  const exp = expected(input.expected_updated_at);
  const at = now.toISOString();
  const free = () => db.prepare(CHILD_WITHOUT_ACTIVE_BOOKINGS_SQL).bind(childId, at).first();
  if (!await free()) throw new ApiError('conflict', CHILD_BOOKING_CONFLICT);
  tx.expect('children', childId, exp);
  tx.assert(CHILD_WITHOUT_ACTIVE_BOOKINGS_SQL, [childId, at]);
  tx.run(`UPDATE children SET deleted_at = ?2, updated_at = ?2 WHERE id = ?1 AND updated_at = ?3`, [childId, at, exp], {
    entity: 'children', entityId: childId, action: 'delete',
  });
  tx.emit('family.updated', { familyId, fields: ['children'] });
  try {
    await commit(tx);
  } catch (e) {
    if (e instanceof ApiError && e.code === 'conflict' && !await free()) throw new ApiError('conflict', CHILD_BOOKING_CONFLICT);
    throw e;
  }
  return getCard(ctx, familyId);
}

// ---------- التأهيل والاعتراضات ----------

/** إجابة واحدة سارية لكل سؤال: أول مرة INSERT، بعد كده UPDATE بـ optimistic check. */
export async function answerQuestion(ctx: Ctx, familyId: string, input: Input) {
  const { db, tx, auth, now } = ctx;
  const f = await getFamilyScoped(db, auth, familyId);
  if (f.anonymized_at) throw new ApiError('conflict', 'card was anonymized');
  const question_key = oneOf(input.question_key, QUALIFICATION_QUESTION_KEYS, 'question_key', true);
  const answer = text(input.answer, 'answer', 500, true);
  const at = now.toISOString();
  const cur = await db
    .prepare('SELECT id, answer, updated_at FROM qualification_answers WHERE family_id = ?1 AND question_key = ?2 AND deleted_at IS NULL')
    .bind(familyId, question_key)
    .first<{ id: string; answer: string; updated_at: string }>();
  if (!cur) {
    const id = ulid();
    tx.run(
      `INSERT INTO qualification_answers (id, family_id, question_key, answer, answered_at, created_at, created_by, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6, ?5)`,
      [id, familyId, question_key, answer, at, tx.actor],
      { entity: 'qualification_answers', entityId: id, action: 'create', after: { family_id: familyId, question_key, answer } },
    );
  } else {
    if (cur.answer === answer) return getCard(ctx, familyId);
    const exp = input.expected_updated_at === undefined ? cur.updated_at : expected(input.expected_updated_at);
    tx.expect('qualification_answers', cur.id, exp);
    tx.run(
      `UPDATE qualification_answers SET answer = ?2, answered_at = ?3, updated_at = ?3 WHERE id = ?1 AND updated_at = ?4`,
      [cur.id, answer, at, exp],
      { entity: 'qualification_answers', entityId: cur.id, action: 'update', before: { question_key, answer: cur.answer }, after: { question_key, answer } },
    );
  }
  tx.emit('family.updated', { familyId, fields: ['qualification_answers'] });
  await commit(tx);
  return getCard(ctx, familyId);
}

export async function addObjection(ctx: Ctx, familyId: string, input: Input) {
  const { db, tx, auth, now } = ctx;
  const f = await getFamilyScoped(db, auth, familyId);
  if (f.anonymized_at) throw new ApiError('conflict', 'card was anonymized');
  const objection_key = oneOf(input.objection_key, OBJECTION_KEYS, 'objection_key', true);
  const note = text(input.note, 'note', 500);
  const id = ulid();
  const at = now.toISOString();
  tx.run(
    `INSERT INTO family_objections (id, family_id, objection_key, note, at, created_at, created_by, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6, ?5)`,
    [id, familyId, objection_key, note, at, tx.actor],
    { entity: 'family_objections', entityId: id, action: 'create', after: { family_id: familyId, objection_key, note } },
  );
  tx.emit('family.updated', { familyId, fields: ['objections'] });
  await commit(tx);
  return getCard(ctx, familyId);
}

// ---------- الترشيحات ----------
// decided by Ahmed's delegation (1:13 AM) with ChatGPT/engineer agreement; owners have NOT seen it
const DEFAULT_REFERRAL_REWARD_MAX_MINOR = 10_000;
const REFERRAL_REWARD_MAX_KEY = 'finance.referral_reward_max_minor';
const REFERRAL_ACYCLIC_SQL = `SELECT 1 WHERE NOT EXISTS (WITH RECURSIVE ancestors(id) AS (
  SELECT ?1 UNION SELECT r.referrer_family_id FROM referrals r JOIN ancestors a ON r.referred_family_id = a.id WHERE r.deleted_at IS NULL
) SELECT 1 FROM ancestors WHERE id = ?2)`;

export async function createReferral(ctx: Ctx, input: Input) {
  const { db, tx, auth, now } = ctx;
  const referred = text(input.referred_family_id, 'referred_family_id', 40, true);
  const referrer = text(input.referrer_family_id, 'referrer_family_id', 40, true);
  if (referred === referrer) fail('a family cannot refer itself');
  await getFamilyScoped(db, auth, referred); // الأسرة الجديدة لازم تكون جوه نطاقك
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  // Both ends use the same not-found and authorization rule, including own-scope reassignment at commit.
  await getFamilyScoped(db, auth, referrer);
  const scope = scopeWhere(auth);
  for (const familyId of [referred, referrer]) tx.assert(`SELECT 1 FROM families WHERE id = ? AND deleted_at IS NULL AND ${scope.sql}`, [familyId, ...scope.params]);
  const dup = await db.prepare('SELECT id FROM referrals WHERE referred_family_id = ?1 AND deleted_at IS NULL').bind(referred).first();
  if (dup) throw new ApiError('conflict', 'this family already has a referrer');
  // decided by Ahmed's delegation (1:13 AM) with ChatGPT/engineer agreement; owners have NOT seen it
  if (!(await db.prepare(REFERRAL_ACYCLIC_SQL).bind(referrer, referred).first())) throw new ApiError('conflict', 'ترشيح دائري غير مسموح');
  tx.assert(REFERRAL_ACYCLIC_SQL, [referrer, referred]);
  const id = ulid();
  const at = now.toISOString();
  tx.run(
    `INSERT INTO referrals (id, referrer_family_id, referred_family_id, reward_status, created_at, created_by, updated_at)
     VALUES (?1, ?2, ?3, 'open', ?4, ?5, ?4)`,
    [id, referrer, referred, at, tx.actor],
    { entity: 'referrals', entityId: id, action: 'create', after: { referrer_family_id: referrer, referred_family_id: referred } },
  );
  tx.emit('family.updated', { familyId: referred, fields: ['referral'] });
  await commit(tx);
  return db.prepare('SELECT * FROM referrals WHERE id = ?1').bind(id).first();
}

/** open ← approved ← paid. القيمة بيحطها اللي بيعتمد (TODO §١٤ س٦: مفيش قيمة افتراضية في الكود). */
export async function setReferralReward(ctx: Ctx, id: string, input: Input) {
  const { db, tx, auth, now } = ctx;
  const userId = me(auth);
  if (!userId) throw new ApiError('forbidden', 'a staff user must approve rewards');
  const cur = await db.prepare('SELECT * FROM referrals WHERE id = ?1 AND deleted_at IS NULL').bind(id).first<{
    reward_status: string; reward_value: number | null; reward_currency: string | null; updated_at: string; created_by: string | null;
  }>();
  if (!cur) throw new ApiError('not_found', 'referral not found');
  const exp = expected(input.expected_updated_at);
  const status = oneOf(input.reward_status, ['approved', 'paid'] as const, 'reward_status', true);
  const allowed = (cur.reward_status === 'open' && status === 'approved') || (cur.reward_status === 'approved' && status === 'paid');
  if (!allowed) throw new ApiError('conflict', `cannot move reward from ${cur.reward_status} to ${status}`);
  let value = cur.reward_value;
  let currency = cur.reward_currency;
  if (status === 'approved') {
    // decided by Ahmed's delegation (1:13 AM) with ChatGPT/engineer agreement; owners have NOT seen it
    if (!cur.created_by || cur.created_by === `user:${userId}`) throw new ApiError('conflict', 'لازم اعتماد المكافأة من غير المنشئ');
    // decided by Ahmed's delegation (1:13 AM) with ChatGPT/engineer agreement; owners have NOT seen it
    const amount = input.reward_value, max = await settingNumber(db, REFERRAL_REWARD_MAX_KEY, DEFAULT_REFERRAL_REWARD_MAX_MINOR);
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0 || amount > max) fail('مبلغ المكافأة خارج الحد المسموح');
    value = amount as number;
    currency = oneOf(input.reward_currency, CURRENCIES, 'reward_currency', true);
  }
  const at = now.toISOString();
  tx.expect('referrals', id, exp);
  tx.run(
    `UPDATE referrals SET reward_status = ?2, reward_value = ?3, reward_currency = ?4,
       approved_by = CASE WHEN ?2 = 'approved' THEN ?5 ELSE approved_by END,
       approved_at = CASE WHEN ?2 = 'approved' THEN ?6 ELSE approved_at END, updated_at = ?6
     WHERE id = ?1 AND updated_at = ?7`,
    [id, status, value, currency, userId, at, exp],
    { entity: 'referrals', entityId: id, action: `reward_${status}`, before: { reward_status: cur.reward_status }, after: { reward_status: status, reward_value: value, reward_currency: currency } },
  );
  await commit(tx);
  return db.prepare('SELECT * FROM referrals WHERE id = ?1').bind(id).first();
}

// ---------- خريطة الرسائل الجاهزة ----------

export async function listPreapproved(db: D1Database) {
  const { results } = await db.prepare('SELECT * FROM preapproved_map WHERE deleted_at IS NULL ORDER BY active DESC, created_at DESC').all();
  return results;
}

export async function createPreapproved(ctx: Ctx, input: Input) {
  const { tx, now } = ctx;
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  const message_text = normalizedMultilineText(input.message_text, 'message_text', 500);
  const campaign_id = text(input.campaign_id, 'campaign_id', 64);
  const ad_id = text(input.ad_id, 'ad_id', 64);
  const id = ulid();
  const at = now.toISOString();
  tx.run(
    `INSERT INTO preapproved_map (id, message_text, campaign_id, ad_id, active, created_at, created_by, updated_at) VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6, ?5)`,
    [id, message_text, campaign_id, ad_id, at, tx.actor],
    { entity: 'preapproved_map', entityId: id, action: 'create', after: { message_text, campaign_id, ad_id } },
  );
  await commit(tx);
  return ctx.db.prepare('SELECT * FROM preapproved_map WHERE id = ?1').bind(id).first();
}

export async function updatePreapproved(ctx: Ctx, id: string, input: Input) {
  const { db, tx, now } = ctx;
  const cur = await db.prepare('SELECT * FROM preapproved_map WHERE id = ?1 AND deleted_at IS NULL').bind(id).first<Record<string, unknown> & { updated_at: string }>();
  if (!cur) throw new ApiError('not_found', 'ready message not found');
  const exp = expected(input.expected_updated_at);
  const has = (k: string) => Object.prototype.hasOwnProperty.call(input, k);
  const set: Record<string, unknown> = {};
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  if (has('message_text')) set.message_text = normalizedMultilineText(input.message_text, 'message_text', 500);
  if (has('campaign_id')) set.campaign_id = text(input.campaign_id, 'campaign_id', 64);
  if (has('ad_id')) set.ad_id = text(input.ad_id, 'ad_id', 64);
  if (has('active')) set.active = bool(input.active, 'active') ? 1 : 0;
  const fields = Object.keys(set).filter((k) => set[k] !== cur[k]);
  if (fields.length) {
    const at = now.toISOString();
    tx.expect('preapproved_map', id, exp);
    tx.run(
      `UPDATE preapproved_map SET ${fields.map((k, i) => `${k} = ?${i + 3}`).join(', ')}, updated_at = ?2 WHERE id = ?1 AND updated_at = ?${fields.length + 3}`,
      [id, at, ...fields.map((k) => set[k]), exp],
      { entity: 'preapproved_map', entityId: id, action: 'update', before: Object.fromEntries(fields.map((k) => [k, cur[k]])), after: Object.fromEntries(fields.map((k) => [k, set[k]])) },
    );
    await commit(tx);
  }
  return db.prepare('SELECT * FROM preapproved_map WHERE id = ?1').bind(id).first();
}

// ---------- دمج كارتين (الإدارة) ----------

const ids = async (db: D1Database, sql: string, ...p: unknown[]) =>
  (await db.prepare(sql).bind(...p).all<{ id: string }>()).results.map((r) => r.id);

/**
 * بيدمج source في target: الأرقام والأطفال والتأهيل والاعتراضات والإسناد والترشيحات بتتنقل لـ target،
 * و source بيتقفل (deleted_at + merged_into_id). الوحدات التانية بتنقل صفوفها من الحدث family.merged.
 * كله في batch واحد بعد optimistic check على الكارتين — يا الدمج كله يحصل يا ولا حاجة.
 */
export async function mergeFamilies(ctx: Ctx, targetId: string, input: Input) {
  const { db, tx, auth, now } = ctx;
  const sourceId = text(input.source_family_id, 'source_family_id', 40, true);
  if (sourceId === targetId) fail('cannot merge a card into itself');
  const target = await getFamilyScoped(db, auth, targetId);
  const source = await getFamilyScoped(db, auth, sourceId);
  const tExp = expected(input.expected_updated_at);
  const sExp = expected(input.source_expected_updated_at);
  if (target.anonymized_at || source.anonymized_at) throw new ApiError('conflict', 'cannot merge an anonymized card');
  const at = now.toISOString();
  const T = targetId;
  const S = sourceId;

  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  // Reuse ids() for an exact versioned snapshot, including deleted children (the UPDATE moves them too).
  const childSnapshot = await ids(db, 'SELECT json_array(id, updated_at, deleted_at) AS id FROM children WHERE family_id = ?1 ORDER BY id', S);
  const moved = {
    contacts: await ids(db, 'SELECT id FROM family_contacts WHERE family_id = ?1', S),
    children: childSnapshot.map(x => JSON.parse(x) as [string,string,string|null]).filter(x => x[2] === null).map(x => x[0]),
    qualification_answers: await ids(db, 'SELECT id FROM qualification_answers WHERE family_id = ?1 AND deleted_at IS NULL', S),
    objections: await ids(db, 'SELECT id FROM family_objections WHERE family_id = ?1 AND deleted_at IS NULL', S),
    attribution: await ids(db, 'SELECT id FROM ads_attribution WHERE family_id = ?1 AND deleted_at IS NULL', S),
    referrals: await ids(db, 'SELECT id FROM referrals WHERE (referrer_family_id = ?1 OR referred_family_id = ?1) AND deleted_at IS NULL', S),
  };
  const m = (what: string, extra?: unknown) => ({ entity: 'families', entityId: T, action: `merge_${what}`, after: { source_family_id: S, ...(extra as object) } });

  tx.expect('families', T, tExp).expect('families', S, sExp);
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  const live = CANONICAL_FAMILY_SQL + ' AND anonymized_at IS NULL';
  tx.assert(live, [T]).assert(live, [S]);
  tx.assert(`SELECT 1 WHERE (SELECT COUNT(*) FROM children WHERE family_id = ?1) = json_array_length(?2) AND NOT EXISTS (SELECT 1 FROM children WHERE family_id = ?1 AND json_array(id, updated_at, deleted_at) NOT IN (SELECT value FROM json_each(?2)))`, [S, JSON.stringify(childSnapshot)]);
  // الحقول الفاضية في target بتتملى من source. opt-out من أي واحد فيهم بيفضل (الأمان الأول).
  tx.run(
    `UPDATE families SET
       parent_name = COALESCE(parent_name, (SELECT parent_name FROM families WHERE id = ?2)),
       email = COALESCE(email, (SELECT email FROM families WHERE id = ?2)),
       country = COALESCE(country, (SELECT country FROM families WHERE id = ?2)),
       state_city = COALESCE(state_city, (SELECT state_city FROM families WHERE id = ?2)),
       language = COALESCE(language, (SELECT language FROM families WHERE id = ?2)),
       notes = CASE WHEN (SELECT notes FROM families WHERE id = ?2) IS NULL THEN notes
                    WHEN notes IS NULL THEN (SELECT notes FROM families WHERE id = ?2)
                    ELSE notes || char(10) || (SELECT notes FROM families WHERE id = ?2) END,
       portal_auth_version = portal_auth_version + CASE WHEN lower(trim(COALESCE(COALESCE(email, (SELECT email FROM families WHERE id = ?2)), ''))) IS NOT lower(trim(COALESCE(email, ''))) THEN 1 ELSE 0 END,
       contact_opt_out = MAX(contact_opt_out, (SELECT contact_opt_out FROM families WHERE id = ?2)),
       contact_opt_out_at = COALESCE(contact_opt_out_at, (SELECT contact_opt_out_at FROM families WHERE id = ?2)),
       ads_opt_out = MAX(ads_opt_out, (SELECT ads_opt_out FROM families WHERE id = ?2)),
       ads_opt_out_at = COALESCE(ads_opt_out_at, (SELECT ads_opt_out_at FROM families WHERE id = ?2)),
       updated_at = ?3
     WHERE id = ?1 AND updated_at = ?4`,
    [T, S, at, tExp],
    {
      entity: 'families', entityId: T, action: 'merge',
      before: { target: target, source: source },
      after: { source_family_id: S, moved },
    },
  );
  tx.run(
    `UPDATE families SET deleted_at = ?3, merged_into_id = ?2, updated_at = ?3 WHERE id = ?1 AND updated_at = ?4`,
    [S, T, at, sExp],
    { entity: 'families', entityId: S, action: 'merged_into', after: { merged_into_id: T } },
  );
  tx.run(`UPDATE family_contacts SET family_id = ?2, is_primary = 0, updated_at = ?3 WHERE family_id = ?1`, [S, T, at], m('contacts', { ids: moved.contacts }));
  tx.run(`UPDATE children SET family_id = ?2, updated_at = ?3 WHERE family_id = ?1`, [S, T, at], m('children', { ids: moved.children }));
  // سؤال اتجاوب في الكارتين ← إجابة target هي اللي بتفضل، والتانية بتتقفل.
  tx.run(
    `UPDATE qualification_answers SET deleted_at = ?3, updated_at = ?3
     WHERE family_id = ?1 AND deleted_at IS NULL
       AND question_key IN (SELECT question_key FROM qualification_answers WHERE family_id = ?2 AND deleted_at IS NULL)`,
    [S, T, at],
    m('qualification_dupes'),
  );
  tx.run(`UPDATE qualification_answers SET family_id = ?2, updated_at = ?3 WHERE family_id = ?1`, [S, T, at], m('qualification_answers', { ids: moved.qualification_answers }));
  tx.run(`UPDATE family_objections SET family_id = ?2, updated_at = ?3 WHERE family_id = ?1`, [S, T, at], m('objections', { ids: moved.objections }));
  // مرحلة ٢: طلبات الترشيح وموافقات الآراء بتتنقل مع الكارت.
  tx.run(`UPDATE referral_asks SET family_id = ?2, updated_at = ?3 WHERE family_id = ?1`, [S, T, at], m('referral_asks'));
  tx.run(`UPDATE testimonial_consents SET family_id = ?2, updated_at = ?3 WHERE family_id = ?1`, [S, T, at], m('testimonial_consents'));
  // أول لمسة = الأقدم بين الكارتين.
  tx.run(
    `UPDATE ads_attribution SET touch = 'subsequent', updated_at = ?3 WHERE family_id IN (?1, ?2) AND deleted_at IS NULL AND touch = 'first'`,
    [S, T, at],
    m('attribution_reset'),
  );
  tx.run(`UPDATE ads_attribution SET family_id = ?2, updated_at = ?3 WHERE family_id = ?1`, [S, T, at], m('attribution', { ids: moved.attribution }));
  tx.run(
    `UPDATE ads_attribution SET touch = 'first', updated_at = ?2
     WHERE id = (SELECT id FROM ads_attribution WHERE family_id = ?1 AND deleted_at IS NULL ORDER BY clicked_at, id LIMIT 1)`,
    [T, at],
    m('attribution_first'),
  );
  // الترشيحات: ترشيح بين الكارتين نفسهم بيتقفل؛ لو الاتنين مترشحين ← ترشيح target بيفضل.
  tx.run(
    `UPDATE referrals SET deleted_at = ?3, updated_at = ?3 WHERE deleted_at IS NULL
       AND ((referrer_family_id = ?1 AND referred_family_id = ?2) OR (referrer_family_id = ?2 AND referred_family_id = ?1)
            OR (referred_family_id = ?1 AND EXISTS (SELECT 1 FROM referrals r2 WHERE r2.referred_family_id = ?2 AND r2.deleted_at IS NULL)))`,
    [S, T, at],
    m('referrals_dupes'),
  );
  tx.run(`UPDATE referrals SET referred_family_id = ?2, updated_at = ?3 WHERE referred_family_id = ?1 AND deleted_at IS NULL`, [S, T, at], m('referrals_referred'));
  tx.run(`UPDATE referrals SET referrer_family_id = ?2, updated_at = ?3 WHERE referrer_family_id = ?1 AND deleted_at IS NULL`, [S, T, at], m('referrals_referrer', { ids: moved.referrals }));
  mergeImportRows(tx, S, T, at);
  // الكارت الناتج بيورّث علم الكبت من أي الكارتين ← هويات الكارتين كلها تتكتب للقناة الممنوعة.
  const mergeIds = await cardSuppressionIdentities(db, [T, S]);
  if (target.contact_opt_out === 1 || source.contact_opt_out === 1) writeSuppression(tx, 'messages', mergeIds, T, at);
  if (target.ads_opt_out === 1 || source.ads_opt_out === 1) writeSuppression(tx, 'ads', mergeIds, T, at);
  tx.emit('family.merged', { targetFamilyId: T, sourceFamilyId: S });
  tx.emit('family.updated', { familyId: T, fields: ['merge'] });
  await commit(tx);
  return getCard(ctx, T);
}

// ---------- إخفاء الهوية (طلب مسح بيانات — الإدارة) ----------

/**
 * CLAUDE.md §١١: بيمسح الاسم والأرقام والإيميل ونصوص الرسايل، ويسيب المفاتيح والتواريخ والأرقام المجمعة.
 * الترتيب مقصود (مراجعة PR #4 نقطة ١) — كل خطوة idempotent، وإعادة الطلب بعد أي فشل بتكمل:
 * ١) events/jobs/tasks (redactRelated) **قبل** مسح الأرقام، لأنه بيدوّر على الأرقام نفسها في النصوص.
 *    لو وقع هنا، الأرقام لسه موجودة في family_contacts وإعادة الطلب بتلاقيها.
 * ٢) بيانات الأسرة (والكروت اللي اتدمجت فيها) في batch واحد + حدث family.anonymized للوحدات التانية.
 * ٣) audit_log (متداخل) — بالـ ids بس، مش محتاج الأرقام. لو وقع، إعادة الطلب بتكمله.
 * الحقول اللي بتتمسح ثابتة من PERSONAL_FIELDS — مفيش حقول من الطلب (نقطة ٥).
 * TODO(الواجهة): خانة «السبب» تقول للأدمن ميكتبش فيها اسم أو رقم (السبب بيتسجل في audit).
 */
/** خطوات البنية التحتية للإخفاء — object عشان اختبار «فشل في النص» يقدر يوقّع خطوة (vi.spyOn). */
export const anonymizeSteps = { redactAudit, redactRelated };

export async function anonymizeFamily(ctx: Ctx, id: string, input: Input) {
  const { db, tx, auth, now } = ctx;
  // مفتاح من قائمة ثابتة (نقطة ٤) — مفيش نص حر ممكن يتكتب فيه اسم طفل في audit_log / audit_redactions.
  const reason = oneOf(input.reason, ANONYMIZE_REASON_KEYS, 'reason', true);
  const f = await getFamilyScoped(db, auth, id);
  const at = now.toISOString();
  // كل الكروت اللي اتدمجت فيه بأي عمق (A ← B ← C) — نقطة ٢.
  // مراجعة ChatGPT (أ): كل UPDATE وكل جمع للـ audit على المجموعة دي، مش الكارت النهائي بس —
  // سطر ممكن يكون فضل على كارت وسيط (سباق مع الدمج قبل migration 0012، أو حدث دمج لسه متعالجش).
  const family = FAMILY_AND_MERGED_SQL;
  const familyIds = [id, ...(await ids(db, MERGED_CHAIN_SQL, id))];
  const phones = (
    await db.prepare(`SELECT phone_e164 FROM family_contacts WHERE family_id IN ${family} AND phone_e164 IS NOT NULL`).bind(id).all<{ phone_e164: string }>()
  ).results.map((r) => r.phone_e164);
  // بند التشديد ٢: الكبت بيتسجل بالـ hash قبل المسح عشان يعيش بعد إخفاء الهوية (القناتين: رسايل وإعلانات، وكل إيميلات السلسلة).
  const chainEmails = (
    await db.prepare(`SELECT email FROM families WHERE id IN ${family} AND email IS NOT NULL`).bind(id).all<{ email: string }>()
  ).results.map((r) => r.email);
  const suppressionIds = await suppressionIdentities({ phones });
  for (const em of chainEmails) suppressionIds.push(...(await suppressionIdentities({ email: em })));

  const userId = me(auth);
  // ١) قبل مسح الأرقام.
  const related = { events: 0, jobs: 0, tasks: 0 };
  const scrubRelated = async () => {
    for (const fid of familyIds) {
      const r = await anonymizeSteps.redactRelated(db, { familyId: fid, phones, actor: tx.actor, userId, now });
      related.events += r.events;
      related.jobs += r.jobs;
      related.tasks += r.tasks;
    }
  };
  await scrubRelated();

  // إعادة الطلب على كارت مخفي بتنضف تاني (أي بيانات فضلت) بدل ما تتخطى — نقطة ١.
  {
    const first = !f.anonymized_at;
    const exp = first ? expected(input.expected_updated_at) : f.updated_at;
    if (first) tx.expect('families', id, exp);
    // من غير قيم في الـ audit (عشان منكتبش البيانات الشخصية تاني).
    tx.run(
      `UPDATE families SET parent_name = NULL, email = NULL, state_city = NULL, notes = NULL, next_step = ?3, portal_auth_version = portal_auth_version + 1,
         priority_suggested_reason = NULL, contact_opt_out = 1, contact_opt_out_at = COALESCE(contact_opt_out_at, ?2),
         ads_opt_out = 1, ads_opt_out_at = COALESCE(ads_opt_out_at, ?2),
         anonymized_at = COALESCE(anonymized_at, ?2), updated_at = ?2
       WHERE id IN ${family} AND (id <> ?1 OR updated_at = ?4 OR anonymized_at IS NOT NULL)`,
      [id, at, REDACTED, exp],
      { entity: 'families', entityId: id, action: first ? 'anonymize' : 'anonymize_again', after: { reason, cleared: ['parent_name', 'email', 'state_city', 'notes', 'next_step'], merged_cards: familyIds.length - 1 } },
    );
    writeSuppression(tx, 'messages', suppressionIds, id, at, 'erasure');
    writeSuppression(tx, 'ads', suppressionIds, id, at, 'erasure');
    // evidence is free text and may name the person: erase it, keep the hash rows (the suppression itself must survive erasure).
    tx.run(`UPDATE opt_out_suppression SET evidence = NULL, updated_at = ?2, updated_by = ?3 WHERE family_id IN ${family} AND evidence IS NOT NULL`, [id, at, tx.actor], { entity: 'opt_out_suppression', entityId: id, action: 'anonymize', after: { cleared: ['evidence'] } });
    eraseImportRows(tx, id, at);
    tx.run(
      `UPDATE family_contacts SET phone_e164 = NULL, is_primary = 0, deleted_at = COALESCE(deleted_at, ?2), updated_at = ?2 WHERE family_id IN ${family}`,
      [id, at],
      { entity: 'family_contacts', entityId: id, action: 'anonymize', after: { cleared: ['phone_e164'], count: phones.length } },
    );
    tx.run(`UPDATE children SET name = ?3, notes = NULL, updated_at = ?2 WHERE family_id IN ${family}`, [id, at, REDACTED], {
      entity: 'children', entityId: id, action: 'anonymize', after: { cleared: ['name', 'notes'] },
    });
    tx.run(`UPDATE qualification_answers SET answer = ?3, updated_at = ?2 WHERE family_id IN ${family}`, [id, at, REDACTED], {
      entity: 'qualification_answers', entityId: id, action: 'anonymize', after: { cleared: ['answer'] },
    });
    tx.run(`UPDATE family_objections SET note = NULL, updated_at = ?2 WHERE family_id IN ${family}`, [id, at], {
      entity: 'family_objections', entityId: id, action: 'anonymize', after: { cleared: ['note'] },
    });
    // موافقات الآراء: الدليل والمحتوى بيتمسحوا، والموافقة بتتسحب (مفيش رأي متاح للإعلانات من كارت متخفي).
    tx.run(`UPDATE testimonial_consents SET evidence_ref = ?3, content_ref = NULL, withdrawn_at = COALESCE(withdrawn_at, ?2), updated_at = ?2 WHERE family_id IN ${family}`, [id, at, REDACTED], {
      entity: 'testimonial_consents', entityId: id, action: 'anonymize', after: { cleared: ['evidence_ref', 'content_ref'] },
    });
    // ctwa_clid معرّف ميتا مربوط بالشخص (نقطة ٢) — campaign_id/ad_id بيفضلوا للتقارير.
    tx.run(`UPDATE ads_attribution SET ctwa_clid = NULL, updated_at = ?2 WHERE family_id IN ${family} AND ctwa_clid IS NOT NULL`, [id, at], {
      entity: 'ads_attribution', entityId: id, action: 'anonymize', after: { cleared: ['ctwa_clid'] },
    });
    tx.emit('family.anonymized', { familyId: id });
    await commit(tx);
  }

  // كل الكيانات اللي ممكن يكون ليها audit فيه بيانات الأسرة دي.
  const targets: RedactionTarget[] = familyIds.map((x) => ({ entity: 'families', entityId: x }));
  const child = async (table: string, entity = table) =>
    (await ids(db, `SELECT id FROM ${table} WHERE family_id IN ${family}`, id)).forEach((x) => targets.push({ entity, entityId: x }));
  await child('family_contacts');
  await child('children');
  await child('qualification_answers');
  await child('family_objections');
  await child('invoices');
  await child('ads_attribution');
  await child('testimonial_consents');
  await child('referral_asks');
  (await ids(db, `SELECT id FROM referrals WHERE referrer_family_id IN ${family} OR referred_family_id IN ${family}`, id)).forEach((x) =>
    targets.push({ entity: 'referrals', entityId: x }),
  );
  // ٣) audit_log بالـ ids — الحقول الافتراضية (PERSONAL_FIELDS) بس، مفيش fields من الطلب.
  const audit = await anonymizeSteps.redactAudit(db, { targets, reason, actor: tx.actor, userId, now });
  return { ok: true, family_id: id, audit_rows: audit.rows, ...related };
}
