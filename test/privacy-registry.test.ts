// سجل الخصوصية (src/worker/privacy.ts) — مراجعة ChatGPT نقطة ٢ و٣ + (أ). بيانات وهمية بس.
// التيستات هنا بتتولد من السجل: عمود شخصي جديد في السجل بيتغطى لوحده (مسح بالإخفاء المتسلسل + trigger).
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { isFamilySubject, PRIVACY_REGISTRY as ALL_REGISTRY } from '../src/worker/privacy';
import { PERSONAL_FIELDS } from '../src/worker/personal-fields';
import { MODULES } from '../src/worker/modules';
import { createCard, n, req, resetFamilies } from './support/families-harness';

// Task 8a fixture cleanup (before existing family FK reset).
beforeEach(async () => {
  await env.DB.batch(['import_child_rows','import_family_rows','import_teacher_rows'].map(table=>env.DB.prepare('DELETE FROM '+table)));
  await env.DB.prepare("DELETE FROM imports WHERE id='import_fx'").run();
});
// 3A fixture cleanup, before the family FK reset; drop/delete/restore atomically in one test-only batch.
beforeEach(async () => {
  const names=['billing_request_allocation_no_delete','billing_request_no_delete'];
  const trgs=await Promise.all(names.map(name=>env.DB.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?1").bind(name).first<{sql:string}>()));
  if(trgs.some(t=>!t?.sql))throw new Error('missing billing request delete guard');
  await env.DB.batch([...names.map(name=>env.DB.prepare('DROP TRIGGER '+name)),env.DB.prepare('DELETE FROM payment_request_allocations'),env.DB.prepare('DELETE FROM payment_requests'),...trgs.map(t=>env.DB.prepare(t!.sql))]);
});
beforeEach(resetFamilies);
// مهمة ٦: fixture التجارب محتاج مدرس (FK) — بيتعمل بعد resetFamilies.
beforeEach(async () => {
  await env.DB.prepare(`INSERT INTO teachers (id, name, gender, max_weekly_minutes, created_at, updated_at) VALUES ('tch_fx', 'Fake Teacher', 'male', 600, ?1, ?1)`)
    .bind(new Date().toISOString()).run();
});
// مهمة ٧: fixture الحصص محتاج اشتراك (FK) على كارت وطفل وهميين — بيتعمل هنا (الحصة نفسها بتتحط على كل كارت في التيست).
beforeEach(async () => {
  const at = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO families (id, source_key, next_step, next_step_at, assignee_id, created_at, updated_at) VALUES ('fam_fx_sub', 'other', 'Fake step', ?1, 'u_admin', ?1, ?1)`).bind(at),
    env.DB.prepare(`INSERT INTO children (id, family_id, name, created_at, updated_at) VALUES ('ch_fx_sub', 'fam_fx_sub', 'Fake Child', ?1, ?1)`).bind(at),
    env.DB.prepare(`INSERT INTO subscriptions (id, child_id, family_id, teacher_id, package_id, agreed_amount, currency, start_date, schedule_tz, created_at, updated_at)
      VALUES ('sub_fx', 'ch_fx_sub', 'fam_fx_sub', 'tch_fx', 'pkg_m30_w2', 1000, 'USD', '2030-01-01', 'Africa/Cairo', ?1, ?1)`).bind(at),
    env.DB.prepare(`INSERT INTO schedules (id, subscription_id, weekday, start_local, tz, created_at, updated_at) VALUES ('sc_fx', 'sub_fx', 1, '18:00', 'Africa/Cairo', ?1, ?1)`).bind(at),
  ]);
});

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
beforeEach(async () => {
  const at = new Date().toISOString();
  await env.DB.prepare("INSERT INTO old_chat_batches(id,start_index,row_count,assignee_id,created_at,created_by,updated_at) VALUES ('old_chat_fx',0,10,'u_admin',?1,'user:u_admin',?1)").bind(at).run();
});
// Task 8a: staging fixtures use an isolated fake import session.
beforeEach(async () => {
  const at = new Date().toISOString();
  await env.DB.prepare("INSERT INTO imports (id,type,status,at,created_at,updated_at) VALUES ('import_fx','current_students','open',?1,?1,?1)").bind(at).run();
});

const REDACTED = '[REDACTED]';
/** التيستات المولّدة للإخفاء بتمشي على جداول الأسرة بس (subject: family) — جداول المدرسين مالهاش إخفاء أسرة. */
const PRIVACY_REGISTRY = Object.fromEntries(Object.entries(ALL_REGISTRY).filter(([, t]) => isFamilySubject(t)));
const db = () => env.DB;
const nowIso = () => new Date().toISOString();
/** الجداول (والأعمدة) اللي فيها مرجع لأسرة. */
const FAMILY_REF = /^(family_id|.+_family_id)$/;
/** مهمة ٥: أي جدول فيه بيانات مدرس (teachers نفسه أو عمود teacher_id) لازم يتسجل ويتصنف كمان. */
const refersToTeacher = (t: string, cols: string[]) => t === 'teachers' || cols.includes('teacher_id');

async function tables(): Promise<string[]> {
  const r = await db()
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'")
    .all<{ name: string }>();
  return r.results.map((x) => x.name);
}
async function columns(table: string): Promise<string[]> {
  return (await db().prepare('SELECT name FROM pragma_table_info(?1)').bind(table).all<{ name: string }>()).results.map((x) => x.name);
}

/**
 * سطر وهمي في كل جدول تابع، كل الأعمدة الشخصية فيه متملية. جدول جديد في السجل من غير fixture ← التيست بيفشل.
 * `k` بيفرّق بين الكروت (الأرقام UNIQUE).
 */
const FIXTURES: Record<string, (familyId: string, k: number) => [string, unknown[]]> = {
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  old_chats: (f,k) => [
    "INSERT INTO old_chats(id,batch_id,external_id,family_id,phone_e164,parent_name,raw_text,created_at,updated_at) VALUES (?1,'old_chat_fx',?1,?2,'+12125550109','Fake Parent','Fake chat',?3,?3)",
    ['fake_chat_fx_'+k,f,nowIso()],
  ],
  invoices: (f, k) => [
    `INSERT INTO invoices (id, family_id, reference, period_start, period_end, due_date, currency, subtotal, discount_total, total, status, created_at, created_by, updated_at, family_name_snapshot, family_name_state_snapshot) VALUES (?1, ?2, NULL, '2026-01-01', '2026-02-01', '2026-01-05', 'USD', 1000, 0, 1000, 'open', ?3, 'user:u_admin', ?3, 'Fake Parent', 'named')`,
    [`inv_fx_${k}`, f, nowIso()],
  ],
  payment_requests: (f, k) => [
    "INSERT INTO payment_requests(id,family_id,amount,currency,paid_at,idempotency_key_hash,request_hash,status,created_at,created_by,updated_at) VALUES(?1,?2,100,'USD',?3,?4,?5,'pending',?3,'user:u_sales',?3)",
    ['pr_fx_'+k,f,nowIso(),k.toString(16).padStart(64,'0'),(k+100).toString(16).padStart(64,'0')],
  ],
  import_family_rows: (f,k) => [
    "INSERT INTO import_family_rows (id,import_id,row_number,family_id,parent_name,email,next_step,phone_e164,phone2_e164,phone3_e164,phone4_e164,phone5_e164,created_at,updated_at) VALUES (?1,'import_fx',?2,?3,'Fake Parent','fake@example.test','Fake step',?4,?5,?6,?7,?8,?9,?9)",
    ['if_fx_'+k,k+1,f,...Array.from({length:5},(_,i)=>'+12125550'+String(100+k*5+i).slice(-3)),nowIso()],
  ],
  import_child_rows: (f,k) => [
    "INSERT INTO import_child_rows (id,import_id,row_number,family_id,name,created_at,updated_at) VALUES (?1,'import_fx',?2,?3,'Fake Child',?4,?4)",
    ['ic_fx_'+k,k+1,f,nowIso()],
  ],
  family_contacts: (f, k) => [
    `INSERT INTO family_contacts (id, family_id, phone_e164, relation, created_at, updated_at) VALUES (?1, ?2, ?3, 'other', ?4, ?4)`,
    [`fc_fx_${k}`, f, `+1212555078${k}`, nowIso()],
  ],
  children: (f, k) => [
    `INSERT INTO children (id, family_id, name, notes, created_at, updated_at) VALUES (?1, ?2, 'Fake Child', 'Fake child note', ?3, ?3)`,
    [`ch_fx_${k}`, f, nowIso()],
  ],
  qualification_answers: (f, k) => [
    `INSERT INTO qualification_answers (id, family_id, question_key, answer, answered_at, created_at, updated_at) VALUES (?1, ?2, 'goal', 'Fake answer', ?3, ?3, ?3)`,
    [`qa_fx_${k}`, f, nowIso()],
  ],
  family_objections: (f, k) => [
    `INSERT INTO family_objections (id, family_id, objection_key, note, at, created_at, updated_at) VALUES (?1, ?2, 'price', 'Fake objection note', ?3, ?3, ?3)`,
    [`ob_fx_${k}`, f, nowIso()],
  ],
  ads_attribution: (f, k) => [
    `INSERT INTO ads_attribution (id, family_id, ctwa_clid, clicked_at, touch, created_at, updated_at) VALUES (?1, ?2, 'fake-clid', ?3, 'subsequent', ?3, ?3)`,
    [`aa_fx_${k}`, f, nowIso()],
  ],
  stage_history: (f, k) => [
    `INSERT INTO stage_history (id, family_id, from_stage_key, to_stage_key, at, actor, note, prev_id, created_at, updated_at) VALUES (?1, ?2, 'new_conversation', 'qualified', ?3, 'test', 'Fake stage note', NULL, ?3, ?3)`,
    [`sh_fx_${k}`, f, nowIso()],
  ],
  // الطفل من fixture الأطفال لنفس الكارت (اترتب قبله في السجل).
  trials: (f, k) => [
    `INSERT INTO trials (id, child_id, family_id, teacher_id, starts_at, duration_min, report_plan, created_at, updated_at)
     VALUES (?1, ?2, ?3, 'tch_fx', '2030-01-01T18:00:00.000Z', 30, 'Fake plan for child', ?4, ?4)`,
    [`tr_fx_${k}`, `ch_fx_${k}`, f, nowIso()],
  ],
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  // UTC hour arithmetic rolls into the next date instead of producing hour 24+.
  lessons: (f, k) => [
    `INSERT INTO lessons (id, subscription_id, family_id, teacher_id, starts_at, duration_min, note, created_at, updated_at)
     VALUES (?1, 'sub_fx', ?2, 'tch_fx', ?4, 30, 'Fake lesson note', ?3, ?3)`,
    [`ls_fx_${k}`, f, nowIso(), new Date(Date.UTC(2030, 0, 2, 8 + k)).toISOString()],
  ],
  // مراجعة PR #8: ملاحظة الإيقاف/الإيقاف المؤقت (الطفل من fixture الأطفال لنفس الكارت).
  subscriptions: (f, k) => [
    `INSERT INTO subscriptions (id, child_id, family_id, teacher_id, package_id, agreed_amount, currency, status, start_date, end_date, stop_reason_key,
       stop_note, pause_note, schedule_tz, created_at, updated_at)
     VALUES (?1, ?2, ?3, 'tch_fx', 'pkg_m30_w2', 1000, 'USD', 'stopped', '2030-01-01', '2030-02-01', 'other', 'Fake stop note', 'Fake pause note', 'Africa/Cairo', ?4, ?4)`,
    [`sub_fx_${k}`, `ch_fx_${k}`, f, nowIso()],
  ],
  lesson_conflicts: (f, k) => [
    `INSERT INTO lesson_conflicts (id, subscription_id, family_id, schedule_id, local_date, teacher_id, starts_at, duration_min, reason_key, opened_at, note, created_at, updated_at)
     VALUES (?1, 'sub_fx', ?2, 'sc_fx', date('2030-01-01', '+' || ?4 || ' days'), 'tch_fx', '2030-01-02T18:00:00.000Z', 30, 'teacher_busy', ?3, 'Fake conflict note', ?3, ?3)`,
    [`lc_fx_${k}`, f, nowIso(), k],
  ],
  tasks: (f, k) => [
    `INSERT INTO tasks (id, scope, family_id, type_key, title, due_at, assignee_id, created_at, updated_at) VALUES (?1, 'family', ?2, 'followup', 'Fake task title', ?3, 'u_admin', ?3, ?3)`,
    [`tk_fx_${k}`, f, nowIso()],
  ],
  // المرحلة ٢ (migration 0087).
  message_log: (f, k) => [
    `INSERT INTO message_log (id, family_id, phone_e164, contact_name, direction, body, sent_via, status, at, ctwa_clid, ad_referral, created_at, updated_at)
     VALUES (?1, ?2, ?3, 'Fake Contact', 'in', 'Fake message body', 'respondio_webhook', 'received', ?4, 'fake-clid', 1, ?4, ?4)`,
    [`ml_fx_${k}`, f, `+1212555066${k}`, nowIso()],
  ],
  progress_reports: (f, k) => [
    `INSERT INTO progress_reports (id, subscription_id, family_id, child_id, teacher_id, month, rating, teacher_notes, submitted_at, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, 'tch_fx', '2030-01', 4, 'Fake teacher note', ?5, ?5, ?5)`,
    [`pr_fx_${k}`, `sub_fx_${k}`, f, `ch_fx_${k}`, nowIso()],
  ],
  testimonial_consents: (f, k) => [
    `INSERT INTO testimonial_consents (id, family_id, scope, consent_given_at, recorded_by, method, evidence_ref, content_ref, created_at, updated_at)
     VALUES (?1, ?2, 'ads', ?3, 'u_admin', 'whatsapp', 'Fake evidence', 'Fake testimonial', ?3, ?3)`,
    [`tc_fx_${k}`, f, nowIso()],
  ],
  assistant_drafts: (f, k) => [
    `INSERT INTO assistant_drafts (id, family_id, kind, body, status, created_at, updated_at) VALUES (?1, ?2, 'followup', 'Fake draft body', 'ready', ?3, ?3)`,
    [`ad_fx_${k}`, f, nowIso()],
  ],
};
/** جداول بمرجع أسرة ومفيهاش أعمدة شخصية — مش محتاجة fixture للمسح. */
const NO_PERSONAL = Object.entries(PRIVACY_REGISTRY).filter(([, t]) => !Object.keys(t.personal).length).map(([k]) => k);
const DEPENDENTS = Object.keys(PRIVACY_REGISTRY).filter((t) => t !== 'families' && !NO_PERSONAL.includes(t));

const insert = (table: string, familyId: string, k: number) => {
  const [sql, p] = FIXTURES[table]!(familyId, k);
  if (table === 'payment_requests') {
    return db().batch([
      db().prepare(sql).bind(...p),
      db().prepare("UPDATE payment_requests SET status='rejected',decided_by='user:u_admin',decided_at=?2,reason_code='other',reason_note='Fake rejection note',updated_at=?2 WHERE id=?1").bind(p[0],p[2]),
    ]);
  }
  return db().prepare(sql).bind(...p).run();
};
const markMerged = (src: string, tgt: string) =>
  db().prepare('UPDATE families SET deleted_at = ?3, merged_into_id = ?2, updated_at = ?3 WHERE id = ?1').bind(src, tgt, nowIso()).run();
async function anonymize(id: string) {
  const f = await db().prepare('SELECT updated_at FROM families WHERE id = ?1').bind(id).first<{ updated_at: string }>();
  return req('POST', `/families/${id}/anonymize`, 'admin', { reason: 'erasure_request', expected_updated_at: f!.updated_at });
}
async function fillFamilyPersonal(id: string) {
  const cols = Object.keys(PRIVACY_REGISTRY.families!.personal);
  await db().prepare(`UPDATE families SET ${cols.map((c, i) => `${c} = ?${i + 2}`).join(', ')}${cols.includes('email') ? ', portal_auth_version = portal_auth_version + 1' : ''} WHERE id = ?1`).bind(id, ...cols.map((c) => `Fake ${c}`)).run();
}

describe('السجل مطابق للـ DB (CI بيفشل لو عمود أو جدول جديد مش متصنف)', () => {
  it('كل جدول فيه مرجع لأسرة متسجل، وكل عمود فيه متصنف personal أو other بالظبط', async () => {
    const problems: string[] = [];
    for (const t of await tables()) {
      const cols = await columns(t);
      const reg = ALL_REGISTRY[t];
      const refersToFamily = t === 'families' || cols.some((c) => FAMILY_REF.test(c));
      if (!reg) {
        if (refersToFamily) problems.push(`${t}: فيه مرجع لأسرة ومش في PRIVACY_REGISTRY`);
        if (refersToTeacher(t, cols)) problems.push(`${t}: فيه مرجع لمدرس ومش في PRIVACY_REGISTRY`);
        continue;
      }
      const known = new Set([...Object.keys(reg.personal), ...reg.other]);
      for (const c of cols) if (!known.has(c)) problems.push(`${t}.${c}: مش متصنف`);
      for (const c of known) if (!cols.includes(c)) problems.push(`${t}.${c}: في السجل ومش في الـ DB`);
      for (const c of Object.keys(reg.personal)) if (reg.other.includes(c)) problems.push(`${t}.${c}: personal و other مع بعض`);
    }
    for (const t of Object.keys(ALL_REGISTRY)) if (!(await tables()).includes(t)) problems.push(`${t}: في السجل ومش في الـ DB`);
    expect(problems).toEqual([]);
  });

  it('كل عمود شخصي في السجل داخل PERSONAL_FIELDS (ممنوع في الأحداث، وبيتمسح من الـ audit)', () => {
    const missing = Object.values(ALL_REGISTRY).flatMap((t) => Object.keys(t.personal)).filter((c) => !PERSONAL_FIELDS.includes(c));
    expect(missing).toEqual([]);
  });

  it('صاحب كل جدول في السجل هو الوحدة اللي بتكتب فيه فعلًا (ModuleDef.tables) — مهمة ٥', () => {
    const problems: string[] = [];
    for (const [t, reg] of Object.entries(ALL_REGISTRY)) {
      const m = MODULES.find((x) => x.def.name === reg.owner);
      // tasks: الوحدة لسه متبنتش (TODO في السجل).
      if (!m) {
        if (t !== 'tasks') problems.push(`${t}: الوحدة "${reg.owner}" مش متسجلة`);
        continue;
      }
      if (!m.def.tables.includes(t)) problems.push(`${t}: مش في tables بتاعة "${reg.owner}"`);
    }
    expect(problems).toEqual([]);
  });

  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  it('lesson fixture keeps unique valid UTC times when the hour crosses midnight', () => {
    const starts = Array.from({length:49},(_,k)=>FIXTURES.lessons!('fake_family',k)[1][3] as string);
    expect(new Set(starts).size).toBe(starts.length);
    for(let k=0;k<starts.length;k++)expect(Date.parse(starts[k]!)).toBe(Date.UTC(2030,0,2,8)+k*3600_000);
    expect(starts[15]).toBe('2030-01-02T23:00:00.000Z');expect(starts[16]).toBe('2030-01-03T00:00:00.000Z');expect(starts[40]).toBe('2030-01-04T00:00:00.000Z');
  });
  it('كل جدول تابع بأعمدة شخصية ليه fixture هنا (عشان التيستات المولدة تغطيه)', () => {
    expect(DEPENDENTS.filter((t) => !FIXTURES[t])).toEqual([]);
  });
});

describe('ModuleDef: أي وحدة بتكتب في جدول فيه مرجع لأسرة لازم تتعامل مع الدمج والإخفاء (CLAUDE.md §٤)', () => {
  // families بتعمل الدمج والإخفاء نفسهم جوه الـ service (هي اللي بتطلع الحدثين).
  const PERFORMS_INLINE = new Set(['families']);
  it('handles فيه family.merged و family.anonymized', async () => {
    const problems: string[] = [];
    for (const m of MODULES) {
      if (PERFORMS_INLINE.has(m.def.name)) continue;
      for (const t of m.def.tables) {
        const cols = await columns(t);
        if (!cols.some((c) => FAMILY_REF.test(c))) continue;
        for (const ev of ['family.merged', 'family.anonymized'] as const) {
          if (!m.def.handles[ev]) problems.push(`${m.def.name} (${t}) مش بيتعامل مع ${ev}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });
});

describe('مولّد من السجل — الإخفاء المتسلسل A ← B ← C بيمسح كل عمود شخصي على كل الكروت', () => {
  it('سطور فضلت على كروت وسيطة (B و C) بتتمسح زي سطور A', async () => {
    const [a, b, c] = [await createCard('+12125550701'), await createCard('+12125550702'), await createCard('+12125550703')];
    const ids = [a.family.id, b.family.id, c.family.id];
    for (const [k, id] of ids.entries()) {
      await fillFamilyPersonal(id);
      for (const t of DEPENDENTS) await insert(t, id, k);
    }
    await markMerged(c.family.id, b.family.id);
    await markMerged(b.family.id, a.family.id);
    expect((await anonymize(a.family.id)).status).toBe(200);
    const left: string[] = [];
    for (const [t, reg] of Object.entries(PRIVACY_REGISTRY)) {
      for (const [col, p] of Object.entries(reg.personal)) {
        const key = t === 'families' ? 'id' : 'family_id';
        const rows = (await db().prepare(`SELECT ${key} AS f, ${col} AS v FROM ${t} WHERE ${key} IN (?1, ?2, ?3)`).bind(...ids).all<{ f: string; v: unknown }>()).results;
        if (!rows.length) left.push(`${t}.${col}: مفيش سطور (الـ fixture مش شغال)`);
        for (const r of rows) {
          const ok = p.cleared === 'null' ? r.v === null || r.v === REDACTED : r.v === REDACTED;
          if (!ok) left.push(`${t}.${col} على ${ids.indexOf(r.f) === 0 ? 'A' : ids.indexOf(r.f) === 1 ? 'B' : 'C'}`);
        }
      }
    }
    expect(left).toEqual([]);
    expect(await n("SELECT COUNT(*) AS n FROM audit_log WHERE after_json LIKE '%Fake %' OR before_json LIKE '%Fake %'")).toBe(0);
  });
});

describe('مولّد من السجل — الـ triggers على كارت متخفي أو مقفول', () => {
  it('كل عمود شخصي guarded: كتابة قيمة حقيقية على كارت متخفي (أو كارت وسيط في سلسلته) ← family_anonymized', async () => {
    const [a, b] = [await createCard('+12125550711'), await createCard('+12125550712')];
    for (const [k, id] of [a.family.id, b.family.id].entries()) for (const t of DEPENDENTS) await insert(t, id, k + 3);
    await markMerged(b.family.id, a.family.id);
    expect((await anonymize(a.family.id)).status).toBe(200);
    const notRejected: string[] = [];
    for (const [t, reg] of Object.entries(PRIVACY_REGISTRY)) {
      for (const [col, p] of Object.entries(reg.personal)) {
        if (!p.guarded) continue;
        for (const id of [a.family.id, b.family.id]) {
          const where = t === 'families' ? 'id = ?1' : 'family_id = ?1';
          const r = await db().prepare(`UPDATE ${t} SET ${col} = 'Fake again'${t === 'families' && col === 'email' ? ', portal_auth_version = portal_auth_version + 1' : ''} WHERE ${where}`).bind(id).run().then(
            (x) => (x.meta.changes ? 'written' : 'no rows'),
            (e: Error) => (/family_anonymized/.test(e.message) || (reg.appendOnly && /append-only/.test(e.message)) ? 'rejected' : `error: ${e.message}`),
          );
          if (r !== 'rejected') notRejected.push(`${t}.${col} (${id === a.family.id ? 'A' : 'B'}): ${r}`);
        }
      }
    }
    expect(notRejected).toEqual([]);
  });

  it('سطر جديد في أي جدول تابع: على كارت متخفي ← family_anonymized، على كارت مدموج/ممسوح ← family_closed (0012)', async () => {
    const anon = await createCard('+12125550721');
    const t = await createCard('+12125550722');
    const merged = await createCard('+12125550723');
    expect((await anonymize(anon.family.id)).status).toBe(200);
    await markMerged(merged.family.id, t.family.id);
    const problems: string[] = [];
    for (const table of DEPENDENTS) {
      if (!Object.values(PRIVACY_REGISTRY[table]!.personal).some((p) => p.guarded)) continue;
      for (const [id, k, expected] of [[anon.family.id, 6, /family_anonymized|family_closed/], [merged.family.id, 7, /family_closed/]] as const) {
        const r = await insert(table, id, k).then(
          () => 'inserted',
          (e: Error) => (expected.test(e.message) ? 'rejected' : `error: ${e.message}`),
        );
        if (r !== 'rejected') problems.push(`${table} → ${id === anon.family.id ? 'متخفي' : 'مدموج'}: ${r}`);
      }
    }
    // الترشيحات (مفيهاش أعمدة شخصية): ترشيح لكارت مدموج ← مرفوض كمان.
    await expect(
      db().prepare(`INSERT INTO referrals (id, referrer_family_id, referred_family_id, created_at, updated_at) VALUES ('rf_fx', ?1, ?2, ?3, ?3)`).bind(t.family.id, merged.family.id, nowIso()).run(),
    ).rejects.toThrow(/family_closed/);
    expect(problems).toEqual([]);
  });
});

describe('(أ) سباق الإضافة مع الدمج + lookupPhone بالكارت النهائي', () => {
  it('إضافة طفل/رقم/إجابة/اعتراض اتقرت قبل الدمج واتعملت commit بعده ← الـ batch بيترفض (409) ومفيش سطر على الكارت المقفول', async () => {
    const t = await createCard('+12125550731');
    const s = await createCard('+12125550732');
    // الطلب «قرا» الكارت وهو مفتوح؛ الدمج بيحصل قبل الـ commit (DB بيعمله أول ما الـ batch يبدأ) ← الـ trigger هو اللي بيمسك.
    const raced = async (path: string, body: unknown) => {
      const real = env.DB;
      const proxy = Object.create(real) as D1Database;
      proxy.prepare = real.prepare.bind(real);
      proxy.batch = async (stmts) => {
        await markMerged(s.family.id, t.family.id);
        return real.batch(stmts);
      };
      const r = await req('POST', path, 'admin', body, { DB: proxy });
      await real.prepare('UPDATE families SET deleted_at = NULL, merged_into_id = NULL WHERE id = ?1').bind(s.family.id).run();
      return r.status;
    };
    expect(await raced(`/families/${s.family.id}/children`, { name: 'Fake Child' })).toBe(409);
    expect(await raced(`/families/${s.family.id}/contacts`, { phone: '+12125550739', relation: 'father' })).toBe(409);
    expect(await raced(`/families/${s.family.id}/qualification`, { question_key: 'goal', answer: 'Fake' })).toBe(409);
    expect(await raced(`/families/${s.family.id}/objections`, { objection_key: 'price', note: 'Fake' })).toBe(409);
    expect(await n('SELECT COUNT(*) AS n FROM children WHERE family_id = ?1', s.family.id)).toBe(0);
    expect(await n('SELECT COUNT(*) AS n FROM family_contacts WHERE family_id = ?1 AND phone_e164 = ?2', s.family.id, '+12125550739')).toBe(0);
  });

  it('lookupPhone على رقم فضل على كارت وسيط (C ← B ← A) بيرجّع الكارت النهائي A', async () => {
    const [a, b, c] = [await createCard('+12125550741'), await createCard('+12125550742'), await createCard('+12125550743')];
    await markMerged(c.family.id, b.family.id);
    await markMerged(b.family.id, a.family.id);
    const r = await req('GET', `/families/lookup?phone=${encodeURIComponent('+12125550743')}`, 'admin');
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ exists: true, family_id: a.family.id });
  });
});

describe('مراجعة ChatGPT — الإخفاء بيوصل لكل السلف مهما كان العمق، ومع لفّة', () => {
  async function chain(len: number, tag: string): Promise<string[]> {
    const at = nowIso();
    const ids = Array.from({ length: len }, (_, i) => `01${tag}${String(i).padStart(24 - tag.length, '0')}`);
    await db().batch(ids.map((id) =>
      db().prepare(`INSERT INTO families (id, parent_name, notes, source_key, next_step, next_step_at, assignee_id, created_at, updated_at)
                    VALUES (?1, 'Fake Old Parent', 'Fake old note', 'other', 'Fake step', ?2, 'u_admin', ?2, ?2)`).bind(id, at)));
    return ids;
  }

  it('سلسلة 55 كارت (أعمق من 50) ← الإخفاء بيمسح أقدم كارت وبياناته التابعة', async () => {
    const ids = await chain(55, 'DEEPANON');
    const oldest = ids[0]!;
    const final = ids[54]!;
    for (const t of DEPENDENTS) await insert(t, oldest, 8);
    for (let i = 0; i + 1 < ids.length; i++) await markMerged(ids[i]!, ids[i + 1]!);
    expect((await anonymize(final)).status).toBe(200);
    expect(await db().prepare('SELECT parent_name, notes, anonymized_at FROM families WHERE id = ?1').bind(oldest).first<any>())
      .toMatchObject({ parent_name: null, notes: null, anonymized_at: expect.any(String) });
    expect(await n('SELECT COUNT(*) AS n FROM families WHERE id IN (SELECT value FROM json_each(?1)) AND anonymized_at IS NULL', JSON.stringify(ids))).toBe(0);
    const left: string[] = [];
    for (const t of DEPENDENTS) {
      for (const [col, p] of Object.entries(PRIVACY_REGISTRY[t]!.personal)) {
        const r = await db().prepare(`SELECT ${col} AS v FROM ${t} WHERE family_id = ?1`).bind(oldest).first<{ v: unknown }>();
        const ok = p.cleared === 'null' ? r?.v === null || r?.v === REDACTED : r?.v === REDACTED;
        if (!ok) left.push(`${t}.${col}`);
      }
    }
    expect(left).toEqual([]);
  });

  it('لفّة في بيانات الدمج (a ← x ← y ← a) ← الـ CTE العكسي بيخلص وبيرجّع كل كروت اللفّة مرة واحدة', async () => {
    // لفّة مينفعش تحصل من الدمج العادي (الدمج بيرفض كارت مقفول) — بيانات بايظة متعمدة بـ SQL.
    const [a, x, y] = await chain(3, 'CYCLE');
    await markMerged(y!, a!);
    await markMerged(x!, y!);
    await markMerged(a!, x!);
    const { MERGED_CHAIN_SQL, FAMILY_AND_MERGED_SQL } = await import('../src/modules/families/queries');
    const got = (await db().prepare(MERGED_CHAIN_SQL).bind(a!).all<{ id: string }>()).results.map((r) => r.id).sort();
    expect(got).toEqual([a!, x!, y!].sort());
    // الشكل اللي الإخفاء بيستخدمه بيغطي نفس الكروت (والتحديث بيخلص).
    await db().prepare(`UPDATE families SET notes = NULL WHERE id IN ${FAMILY_AND_MERGED_SQL}`).bind(a!).run();
    expect(await n('SELECT COUNT(*) AS n FROM families WHERE id IN (?1, ?2, ?3) AND notes IS NOT NULL', a!, x!, y!)).toBe(0);
  });
});
