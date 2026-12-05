// مهمة ٧ — subscriptions: معايير التمام (TASKS.md) + الربط بـ teacher-busy وحماية الإتاحة وتعطيل المدرس + opt-out. بيانات وهمية بس.
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { addDays, CAIRO_TZ, localDate, weekdayOf, zonedToUtc } from '../src/shared/time';
import { offsetRegimes, recurringConflicts } from '../src/shared/recurring';
import { PACKAGE_KEYS } from '../src/modules/subscriptions/keys';
import { hoursReport, monthlyHours } from '../src/modules/subscriptions/queries';
import { handleScheduled, CRON_DAILY, CRON_EVERY_5_MIN } from '../src/worker/cron';
import { runOutbox } from '../src/worker/outbox';
import { createCard, frt, n, req, resetFamilies } from './support/families-harness';
import { expectErrorBody } from './support/reason-body';

const seedSql = () => env.TEST_STAGING_SEED.split('\n').filter((l) => !l.startsWith('--')).join('\n');
const runSeed = () => env.DB.prepare(seedSql()).run();

beforeEach(async () => {
  await resetFamilies();
  await runSeed();
});

const NY = 'America/New_York';
const TODAY = localDate(new Date());
const D1 = addDays(TODAY, 1);
const at = (time: string, date = D1) => zonedToUtc(date, time, CAIRO_TZ).toISOString();
const flush = () => runOutbox(env, frt, new Date());
const PKG = (m: number, w: number) => `pkg_m${m}_w${w}`;

async function teacher(over: Record<string, unknown> = {}, user = 'u_teacher') {
  const r = await req('POST', '/teachers', 'admin', { name: 'Fake Teacher', gender: 'female', subjects: ['tajweed'], languages: ['ar'], max_weekly_minutes: 600, user_id: user, ...over });
  if (r.status !== 201) throw new Error(`teacher ${r.status} ${JSON.stringify(r.json)}`);
  const id = r.json.teacher.id as string;
  for (let wd = 0; wd < 7; wd++) {
    const s = await req('POST', `/teachers/${id}/availability`, 'admin', { weekday: wd, start_local: '16:00', end_local: '23:00' });
    if (s.status !== 201) throw new Error(`slot ${s.status}`);
  }
  return id;
}
async function family(phone: string, over: Record<string, unknown> = {}) {
  const c = await createCard(phone, { timezone: NY, ...over });
  const ch = await req('POST', `/families/${c.family.id}/children`, 'admin', { name: 'Fake Child' });
  return { familyId: c.family.id, childId: (ch.json.children as any[])[0].id as string };
}
/** قرار المالك: مفيش باقة حصة واحدة في الأسبوع ← ميعاد واحد في التيست بيتكمّل بنفس الوقت بعد ٣ أيام (يوم تاني من الأسبوع). */
function subBody(childId: string, teacherId: string, m: number, times0: [string, string?][], over: Record<string, unknown> = {}) {
  const times: [string, string?][] = times0.length === 1 ? [times0[0]!, [times0[0]![0], addDays(times0[0]![1] ?? D1, 3)]] : times0;
  return {
    child_id: childId, teacher_id: teacherId, package_id: PKG(m, times.length), currency: 'USD', tz: CAIRO_TZ,
    schedules: times.map(([t, d]) => ({ weekday: weekdayOf(d ?? D1), start_local: t })), ...over,
  };
}
async function subscribe(childId: string, teacherId: string, m: number, times: [string, string?][], over: Record<string, unknown> = {}, role: any = 'coordinator') {
  return req('POST', '/subscriptions', role, subBody(childId, teacherId, m, times, over));
}
async function subscribed(...a: Parameters<typeof subscribe>) {
  const r = await subscribe(...a);
  if (r.status !== 201) throw new Error(`subscribe ${r.status} ${JSON.stringify(r.json)}`);
  return r.json.subscription as any;
}
const lessonsOf = (subId: string) => env.DB.prepare('SELECT * FROM lessons WHERE subscription_id = ?1 AND deleted_at IS NULL ORDER BY starts_at').bind(subId).all<any>().then((r) => r.results);
const subRow = (id: string) => env.DB.prepare('SELECT * FROM subscriptions WHERE id = ?1').bind(id).first<any>();
const bookTrial = (childId: string, teacherId: string, startsAt: string, duration = 30) =>
  req('POST', '/trials', 'sales', { child_id: childId, teacher_id: teacherId, starts_at: startsAt, duration_min: duration });

describe('seed الباقات والأسعار', () => {
  it('الباقات من الـ migration بمفاتيح الكود بالظبط، وتشغيل الـ seed تاني مبيكررش', async () => {
    const keys = (await env.DB.prepare('SELECT key FROM packages ORDER BY key').all<{ key: string }>()).results.map((r) => r.key);
    expect(keys).toEqual([...PACKAGE_KEYS].sort());
    const prices = await n('SELECT COUNT(*) AS n FROM price_list');
    expect(prices).toBe(PACKAGE_KEYS.length);
    await runSeed();
    await runSeed();
    expect(await n('SELECT COUNT(*) AS n FROM price_list')).toBe(prices);
    // نفس جملة الـ seed اللي في الـ migration (INSERT OR IGNORE بـ ids ثابتة) لو اتعادت ← مفيش تكرار.
    const mig = env.TEST_MIGRATIONS.find((m) => m.name.startsWith('0016'))!;
    const seed = mig.queries.find((q) => q.includes('INSERT OR IGNORE INTO packages'))!;
    expect(seed).toBeTruthy();
    await env.DB.prepare(seed).run();
    expect(await n('SELECT COUNT(*) AS n FROM packages')).toBe(PACKAGE_KEYS.length);
  });

  it('أسعار staging مؤقتة وواضحة (ids بـ pl_staging_) — مفيش سعر في الـ migration نفسها', async () => {
    expect(await n("SELECT COUNT(*) AS n FROM price_list WHERE id NOT LIKE 'pl_staging_%'")).toBe(0);
    const mig = env.TEST_MIGRATIONS.find((m) => m.name.startsWith('0016'))!;
    expect(mig.queries.some((q) => /INSERT[^;]*price_list/i.test(q))).toBe(false);
  });
});

describe('الاشتراك بسعر متنسخ', () => {
  it('agreed_amount بيتنسخ من القائمة، وتغيير السعر بعد كده مبيغيرهوش', async () => {
    const t = await teacher();
    const f = await family('+12125550901');
    const s = await subscribed(f.childId, t, 30, [['18:00'], ['18:00', addDays(D1, 2)]], {}, 'admin');
    const price = await env.DB.prepare("SELECT amount FROM price_list WHERE id = 'pl_staging_m30_w2_usd'").first<{ amount: number }>();
    expect(s).toMatchObject({ agreed_amount: price!.amount, currency: 'USD', price_list_id: 'pl_staging_m30_w2_usd', status: 'active', source: 'manual' });
    // سعر جديد ساري من النهارده (زي ما billing هيعمل: سطر جديد) + تعديل السطر القديم نفسه ← الاشتراك زي ما هو.
    await env.DB.prepare(`INSERT INTO price_list (id, package_id, currency, amount, effective_from, created_at, updated_at) VALUES ('pl_new', ?1, 'USD', 99999, ?2, ?3, ?3)`)
      .bind(PKG(30, 2), TODAY, new Date().toISOString()).run();
    await env.DB.prepare("UPDATE price_list SET amount = 1 WHERE id = 'pl_staging_m30_w2_usd'").run();
    expect((await subRow(s.id)).agreed_amount).toBe(price!.amount);
    // اشتراك جديد بياخد السعر الساري الجديد.
    const f2 = await family('+12125550902');
    const s2 = await subscribed(f2.childId, t, 30, [['20:00'], ['20:00', addDays(D1, 2)]], {}, 'admin');
    expect(s2.agreed_amount).toBe(99999);
  });

  it('مفيش سعر للعملة ← 409 · عدد المواعيد لازم = lessons_per_week ← 400', async () => {
    const t = await teacher();
    const f = await family('+12125550903');
    expect((await subscribe(f.childId, t, 30, [['18:00']], { currency: 'EGP' })).status).toBe(409);
    expect((await subscribe(f.childId, t, 30, [['18:00']], { package_id: PKG(30, 3) })).status).toBe(400);
    // باقة حصة واحدة في الأسبوع اتقفلت (قرار المالك) ← مش متاحة.
    expect((await req('POST', '/subscriptions', 'coordinator', { ...subBody(f.childId, t, 30, [['18:00'], ['19:00']]), package_id: PKG(30, 1), schedules: [{ weekday: 1, start_local: '18:00' }] })).status).toBe(404);
  });

  it('المبلغ بيتشال من الرد للي مش معاه billing.read (التنسيق، المدرس)', async () => {
    const t = await teacher();
    const f = await family('+12125550904');
    const s = await subscribed(f.childId, t, 30, [['18:00']]);
    expect(s.agreed_amount).toBeUndefined();
    const mine = await req('GET', `/subscriptions/${s.id}`, 'teacher');
    expect(mine.status).toBe(200);
    expect(mine.json.subscription.agreed_amount).toBeUndefined();
    expect((await req('GET', `/subscriptions/${s.id}`, 'admin')).json.subscription.agreed_amount).toBeGreaterThan(0);
  });
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  it('P1-T09-14: sales subscription list, detail and packages omit financial fields',async()=>{
    const t=await teacher(),f=await family('+12125550905'),s=await subscribed(f.childId,t,30,[['18:00']]);
    const list=await req('GET',`/subscriptions?child_id=${f.childId}`,'sales'),detail=await req('GET',`/subscriptions/${s.id}`,'sales'),packages=await req('GET','/subscriptions/packages','sales');
    for(const r of [list,detail,packages])expect(r.status).toBe(200);
    expect(list.json.subscriptions).toHaveLength(1);expect(detail.json.subscription.id).toBe(s.id);
    for(const row of [...list.json.subscriptions,detail.json.subscription])for(const key of ['agreed_amount','price_list_id','currency'])expect(row).not.toHaveProperty(key);
    expect(packages.json.packages.length).toBeGreaterThan(0);
    for(const pkg of packages.json.packages)expect(pkg).not.toHaveProperty('prices');
    expect((await req('GET','/subscriptions/packages','admin')).json.packages[0]).toHaveProperty('prices');
  });
});

describe('الجدول وتوليد الحصص', () => {
  it('بتتولد حصص لأسبوعين قدام، وتشغيل التوليد مرتين (job + Cron) مبيكررش', async () => {
    const t = await teacher();
    const f = await family('+12125550911');
    const s = await subscribed(f.childId, t, 45, [['19:00']]);
    const first = await lessonsOf(s.id);
    expect(first.length).toBe(4); // كل يوم من اليومين مرتين في ١٤ يوم
    expect(first[0]).toMatchObject({ starts_at: at('19:00'), duration_min: 45, status: 'scheduled', teacher_id: t, local_date: D1 });
    // التوليد اليومي (مرتين) + الـ job (مرتين) ← نفس العدد.
    await handleScheduled(CRON_DAILY, env, frt);
    await handleScheduled(CRON_EVERY_5_MIN, env, frt);
    await handleScheduled(CRON_DAILY, env, frt);
    await handleScheduled(CRON_EVERY_5_MIN, env, frt);
    expect((await lessonsOf(s.id)).length).toBe(4);
    // job بيكمل لما الأفق يتحرك: نرجّع cache التوليد يوم ونمسح الحصة الأخيرة ← بترجع مرة واحدة بس.
    await env.DB.prepare('UPDATE subscriptions SET lessons_generated_until = ?2 WHERE id = ?1').bind(s.id, addDays(TODAY, 5)).run();
    await env.DB.prepare('DELETE FROM lessons WHERE id = ?1').bind(first[3].id).run();
    await handleScheduled(CRON_DAILY, env, frt);
    await handleScheduled(CRON_EVERY_5_MIN, env, frt);
    await handleScheduled(CRON_EVERY_5_MIN, env, frt);
    expect((await lessonsOf(s.id)).length).toBe(4);
  });
});

describe('منع التضارب (حصة ٣٠ وحصة ٦٠ لنفس المدرس)', () => {
  it('جدول ٣٠ دقيقة جوه حصة ٦٠ لنفس المدرس ← 409، وبعدها مباشرة ← مسموح', async () => {
    const t = await teacher();
    const a = await family('+12125550921');
    const b = await family('+12125550922');
    await subscribed(a.childId, t, 60, [['19:00']]);
    expect((await subscribe(b.childId, t, 30, [['19:30']])).status).toBe(409);
    expect((await subscribe(b.childId, t, 30, [['18:45']])).status).toBe(409);
    expect((await subscribe(b.childId, t, 30, [['18:30']])).status).toBe(201); // لازقة (١٨:٣٠–١٩:٠٠) مش متداخلة
    expect((await subscribe(a.childId, t, 30, [['20:00']])).status).toBe(201);
  });

  it('تأجيل حصة ٣٠ لجوه حصة ٦٠ لنفس المدرس ← 409', async () => {
    const t = await teacher();
    const a = await family('+12125550923');
    const b = await family('+12125550924');
    await subscribed(a.childId, t, 60, [['19:00']]);
    const sb = await subscribed(b.childId, t, 30, [['21:00']]);
    const l = (await lessonsOf(sb.id))[0];
    const r = await req('POST', `/lessons/${l.id}/reschedule`, 'coordinator', { starts_at: at('19:30'), changed_by_party: 'family', expected_updated_at: l.updated_at });
    expect(r.status).toBe(409);
    const ok = await req('POST', `/lessons/${l.id}/reschedule`, 'coordinator', { starts_at: at('20:00'), changed_by_party: 'family', expected_updated_at: l.updated_at });
    expect(ok.status).toBe(201);
  });

  it('تأجيل حصة لنص ساعة بعد ميعادها (متداخل مع نفسها) ← 201 مش 409 (الحصة المنقولة مش بتتضارب مع نفسها)', async () => {
    const t = await teacher();
    const a = await family('+12125550931');
    const sa = await subscribed(a.childId, t, 60, [['19:00']]);
    const l = (await lessonsOf(sa.id))[0];
    const r = await req('POST', `/lessons/${l.id}/reschedule`, 'coordinator', { starts_at: at('19:30'), changed_by_party: 'family', expected_updated_at: l.updated_at });
    expect(r.json, JSON.stringify(r.json)).toBeTruthy(); expect(r.status, JSON.stringify(r.json)).toBe(201);
    const after = await lessonsOf(sa.id);
    expect(after.find((x: any) => x.id === l.id)).toMatchObject({ status: 'rescheduled', rescheduled_to_id: r.json.lesson.id });
    expect(after.find((x: any) => x.id === r.json.lesson.id)).toMatchObject({ status: 'scheduled', changed_by_party: null });
  });

  it('تأجيل الحصة التانية (بعد تأجيل الأولى) ومرتين ورا بعض لنفس الاشتراك ← 201 وكل مرة سبب مفهوم لو اترفض', async () => {
    const t = await teacher();
    const a = await family('+12125550932');
    const sa = await subscribed(a.childId, t, 60, [['19:00']]);
    const ls = await lessonsOf(sa.id);
    const first = await req('POST', `/lessons/${ls[0].id}/reschedule`, 'coordinator', { starts_at: at('20:00'), changed_by_party: 'teacher', expected_updated_at: ls[0].updated_at });
    expect(first.status, JSON.stringify(first.json)).toBe(201);
    const again = await req('POST', `/lessons/${first.json.lesson.id}/reschedule`, 'coordinator', { starts_at: at('20:30'), changed_by_party: 'teacher', expected_updated_at: first.json.lesson.updated_at });
    expect(again.status, JSON.stringify(again.json)).toBe(201);
    const second = await req('POST', `/lessons/${ls[1].id}/reschedule`, 'coordinator', { starts_at: at('20:00', addDays(D1, 3)), changed_by_party: 'family', expected_updated_at: ls[1].updated_at });
    expect(second.status, JSON.stringify(second.json)).toBe(201);
    const stale = await req('POST', `/lessons/${ls[0].id}/reschedule`, 'coordinator', { starts_at: at('21:00'), changed_by_party: 'family', expected_updated_at: ls[0].updated_at });
    expect(stale.status).toBe(409);
  });

  it('التأجيل: الصف المؤقت cancelled مش بيظهر بعد الـ commit ومفيش حدث إلغاء ولا عداد، والحالة النهائية متأكدة (واحدة scheduled وواحدة rescheduled)', async () => {
    const t = await teacher();
    const a = await family('+12125550934');
    const sa = await subscribed(a.childId, t, 60, [['19:00']]);
    const l = (await lessonsOf(sa.id))[0];
    const r = await req('POST', `/lessons/${l.id}/reschedule`, 'coordinator', { starts_at: at('19:30'), changed_by_party: 'family', expected_updated_at: l.updated_at });
    expect(r.status).toBe(201);
    const nid = r.json.lesson.id as string;
    const cnt = async (q: string, ...b: unknown[]) => (await env.DB.prepare(q).bind(...b).first<{ n: number }>())!.n;
    expect(await cnt("SELECT COUNT(*) AS n FROM lessons WHERE subscription_id = ?1 AND status = 'cancelled'", sa.id)).toBe(0);
    expect(await cnt("SELECT COUNT(*) AS n FROM events WHERE name = 'lesson.cancelled'")).toBe(0);
    expect(await cnt("SELECT COUNT(*) AS n FROM events WHERE name = 'lesson.rescheduled'")).toBe(1);
    const acts = (await env.DB.prepare("SELECT action FROM audit_log WHERE entity = 'lessons' AND entity_id = ?1 ORDER BY rowid").bind(nid).all<{ action: string }>()).results.map((x) => x.action);
    expect(acts).toEqual(['create', 'activate']); // مفيش 'cancel' في سجل التدقيق
    expect(await cnt("SELECT COUNT(*) AS n FROM lessons n JOIN lessons o ON o.rescheduled_to_id = n.id WHERE n.id = ?1 AND n.status = 'scheduled' AND o.status = 'rescheduled'", nid)).toBe(1);
  });

  it('الحصة بتحمل اسم الطفل بس (علشان المدرس يتعرف على الطالب) ومفيش اسم أسرة ولا رقم', async () => {
    const t = await teacher();
    const a = await family('+12125550933');
    const sa = await subscribed(a.childId, t, 60, [['19:00']]);
    const l = (await lessonsOf(sa.id))[0];
    const r = await req('GET', `/lessons?subscription_id=${sa.id}`, 'coordinator');
    const row = (r.json.lessons as any[]).find((x) => x.id === l.id);
    expect(row.child_name).toBe('Fake Child');
    expect(Object.keys(row)).not.toContain('parent_name');
  });

  it('التوقيت الصيفي: جدول بتوقيت نيويورك وجدول بتوقيت القاهرة مش متضاربين النهارده بس بيتضاربوا بعد تغيير التوقيت ← 409', () => {
    // نوفمبر ٢٠٢٦ (شتوي في الاتنين: القاهرة +2، نيويورك -5 ← فرق ٧ ساعات). مارس–أبريل: نيويورك صيفي ومصر لسه شتوي ← فرق ٦.
    const regimes = offsetRegimes([CAIRO_TZ, NY], new Date('2026-11-25T00:00:00Z'));
    const ny = { ref: 'ny', weekday: 1, start: '12:00', minutes: 60, tz: NY }; // = ١٩:٠٠ القاهرة شتاءً · ١٨:٠٠ في مارس
    const cairo = { ref: 'cai', weekday: 1, start: '18:00', minutes: 60, tz: CAIRO_TZ };
    expect(regimes.length).toBeGreaterThanOrEqual(3);
    expect(recurringConflicts([ny], [cairo], regimes)).toEqual([{ item: 'ny', with: 'cai' }]);
    expect(recurringConflicts([ny], [cairo], [regimes[0]!])).toEqual([]); // النهارده بس ← مش متضاربين
  });
});

describe('teacher-busy في الاتجاهين (التجارب والحصص)', () => {
  it('تجربة فوق حصة متولدة ← 409 · تجربة فوق ميعاد جدول لسه متولدش (بعد ٣ أسابيع) ← 409', async () => {
    const t = await teacher();
    const a = await family('+12125550931');
    const b = await family('+12125550932');
    await subscribed(a.childId, t, 60, [['19:00']]);
    expect((await bookTrial(b.childId, t, at('19:30'))).status).toBe(409);
    expect((await bookTrial(b.childId, t, at('19:30', addDays(D1, 21)))).status).toBe(409);
    expect((await bookTrial(b.childId, t, at('20:00', addDays(D1, 21)))).status).toBe(201);
  });

  it('جدول اشتراك فوق تجربة محجوزة جاية للمدرس ← 409 · وفوق تجربة للطفل نفسه مع مدرس تاني ← 409', async () => {
    const t = await teacher();
    const t2 = await teacher({confirm_duplicate:true}, 'u_teacher2');
    const a = await family('+12125550933');
    const b = await family('+12125550934');
    expect((await bookTrial(a.childId, t, at('19:00', addDays(D1, 7)))).status).toBe(201);
    expect((await subscribe(b.childId, t, 30, [['19:00']])).status).toBe(409);
    expect((await subscribe(a.childId, t2, 30, [['19:00']])).status).toBe(409);
    expect((await subscribe(a.childId, t2, 30, [['21:00']])).status).toBe(201);
  });

  it('تجربة للطفل فوق حصته هو مع مدرس تاني ← 409', async () => {
    const t = await teacher();
    const t2 = await teacher({confirm_duplicate:true}, 'u_teacher2');
    const a = await family('+12125550935');
    await subscribed(a.childId, t, 30, [['19:00']]);
    expect((await bookTrial(a.childId, t2, at('19:00'))).status).toBe(409);
  });
});

describe('الحضور والبديل والإلغاء والتأجيل', () => {
  it('الحضور بعد البداية بس · المدرس بيسجل لحصصه هو بس', async () => {
    const t = await teacher();
    const f = await family('+12125550941');
    const s = await subscribed(f.childId, t, 30, [['19:00']]);
    const l = (await lessonsOf(s.id))[0];
    expect((await req('POST', `/lessons/${l.id}/attendance`, 'teacher', { status: 'held', expected_updated_at: l.updated_at })).status).toBe(409);
    const past = new Date(Date.now() - 10 * 60_000 - 1).toISOString().replace(/\.\d{3}Z$/, '.000Z');
    await env.DB.prepare('UPDATE lessons SET starts_at = ?2 WHERE id = ?1').bind(l.id, past).run();
    const r = await req('POST', `/lessons/${l.id}/attendance`, 'teacher', { status: 'student_absent', expected_updated_at: l.updated_at });
    expect(r.status).toBe(200);
    expect(r.json.lesson.status).toBe('student_absent');
    expect(await n("SELECT COUNT(*) AS n FROM events WHERE name = 'lesson.absent'")).toBe(1);
  });

  it('المدرس البديل: teacher_id بيتغير للي هيدّيها فعلًا، والبديل لازم فاضي', async () => {
    const t = await teacher();
    const t2 = await teacher({confirm_duplicate:true}, 'u_teacher2');
    const f = await family('+12125550942');
    const s = await subscribed(f.childId, t, 30, [['19:00']]);
    const l = (await lessonsOf(s.id))[0];
    const r = await req('POST', `/lessons/${l.id}/substitute`, 'coordinator', { teacher_id: t2, expected_updated_at: l.updated_at });
    expect(r.status).toBe(200);
    expect(r.json.lesson.teacher_id).toBe(t2);
    // المدرس الأصلي ميشوفهاش؛ البديل يشوفها.
    expect((await req('GET', `/lessons?subscription_id=${s.id}`, 'teacher')).json.lessons.map((x: any) => x.id)).not.toContain(l.id);
  });

  it('الإلغاء والتأجيل من غير changed_by_party ← 400؛ بيه ← الحالة والحدث', async () => {
    const t = await teacher();
    const f = await family('+12125550943');
    const s = await subscribed(f.childId, t, 30, [['19:00']]);
    const [l1, l2] = await lessonsOf(s.id);
    expect((await req('POST', `/lessons/${l1.id}/cancel`, 'coordinator', { expected_updated_at: l1.updated_at })).status).toBe(400);
    expect((await req('POST', `/lessons/${l1.id}/cancel`, 'coordinator', { changed_by_party: 'teacher', expected_updated_at: l1.updated_at })).status).toBe(200);
    const r = await req('POST', `/lessons/${l2.id}/reschedule`, 'coordinator', { starts_at: at('21:00', addDays(D1, 8)), changed_by_party: 'family', expected_updated_at: l2.updated_at });
    expect(r.status).toBe(201);
    const old = await env.DB.prepare('SELECT * FROM lessons WHERE id = ?1').bind(l2.id).first<any>();
    expect(old).toMatchObject({ status: 'rescheduled', changed_by_party: 'family', rescheduled_to_id: r.json.lesson.id });
    expect(await n("SELECT COUNT(*) AS n FROM events WHERE name IN ('lesson.cancelled', 'lesson.rescheduled')")).toBe(2);
  });
});

describe('الإيقاف المؤقت والإيقاف وتغيير الباقة', () => {
  it('إيقاف مؤقت بتاريخ رجوع (إجباري) بيشيل الحصص الجاية، والرجوع التلقائي يوم الرجوع بيرجّعها', async () => {
    const t = await teacher();
    const f = await family('+12125550951');
    const s = await subscribed(f.childId, t, 30, [['19:00']]);
    expect((await req('POST', `/subscriptions/${s.id}/pause`, 'coordinator', { expected_updated_at: s.updated_at })).status).toBe(400);
    const p = await req('POST', `/subscriptions/${s.id}/pause`, 'coordinator', { return_date: addDays(TODAY, 3), expected_updated_at: s.updated_at });
    expect(p.status).toBe(200);
    expect(p.json.subscription).toMatchObject({ status: 'paused', pause_return_date: addDays(TODAY, 3) });
    expect((await lessonsOf(s.id)).filter((l: any) => l.local_date < addDays(TODAY, 3)).length).toBe(0);
    // الـ Cron يوم الرجوع.
    const later = new Date(zonedToUtc(addDays(TODAY, 3), '05:00', CAIRO_TZ));
    await handleScheduled(CRON_DAILY, env, frt, later);
    expect((await subRow(s.id)).status).toBe('active');
  });

  it('الإيقاف بسبب إجباري (مفتاح من القائمة؛ `changed` للنظام بس)', async () => {
    const t = await teacher();
    const f = await family('+12125550952');
    const s = await subscribed(f.childId, t, 30, [['19:00']]);
    expect((await req('POST', `/subscriptions/${s.id}/stop`, 'coordinator', { expected_updated_at: s.updated_at })).status).toBe(400);
    expect((await req('POST', `/subscriptions/${s.id}/stop`, 'coordinator', { stop_reason_key: 'changed', expected_updated_at: s.updated_at })).status).toBe(400);
    const r = await req('POST', `/subscriptions/${s.id}/stop`, 'coordinator', { stop_reason_key: 'price_too_high', expected_updated_at: s.updated_at });
    expect(r.json.subscription).toMatchObject({ status: 'stopped', stop_reason_key: 'price_too_high', end_date: TODAY });
    expect((await lessonsOf(s.id)).length).toBe(0);
  });

  it('تغيير الباقة = سطر جديد بيقفل القديم ويشاور عليه، والقديم مبيتغيرش سعره', async () => {
    const t = await teacher();
    const f = await family('+12125550953');
    const s = await subscribed(f.childId, t, 30, [['19:00']], {}, 'admin');
    const r = await req('POST', `/subscriptions/${s.id}/change`, 'admin', {
      package_id: PKG(60, 2), schedules: [{ weekday: weekdayOf(D1), start_local: '20:00' }, { weekday: weekdayOf(addDays(D1, 3)), start_local: '20:00' }],
      expected_updated_at: s.updated_at,
    });
    expect(r.status).toBe(201);
    expect(r.json.subscription).toMatchObject({ replaces_subscription_id: s.id, status: 'active', package: { key: 'm60_w2' } });
    expect(await subRow(s.id)).toMatchObject({ status: 'stopped', stop_reason_key: 'changed', end_date: TODAY, agreed_amount: s.agreed_amount });
    expect((await lessonsOf(s.id)).length).toBe(0);
    expect((await lessonsOf(r.json.subscription.id))[0]).toMatchObject({ starts_at: at('20:00'), duration_min: 60 });
    // تغيير تاني لنفس القديم ← 409.
    expect((await req('POST', `/subscriptions/${s.id}/change`, 'admin', { teacher_id: t, expected_updated_at: s.updated_at })).status).toBe(409);
  });
});

describe('الساعات الشهرية والمضافة والواقفة لشهر تجريبي = الحساب اليدوي', () => {
  it('شهر فيه اشتراك قديم، واحد جديد، واحد وقف، وواحد اتغيرت باقته', async () => {
    const at0 = '2026-01-01T00:00:00.000Z';
    const fam = await family('+12125550961');
    await env.DB.prepare(`INSERT INTO teachers (id, name, gender, max_weekly_minutes, created_at, updated_at) VALUES ('tch_h', 'Fake Teacher', 'male', 600, ?1, ?1)`).bind(at0).run();
    const ins = (id: string, pkg: string, start: string, end: string | null, reason: string | null, replaces: string | null = null) =>
      env.DB.prepare(`INSERT INTO subscriptions (id, child_id, family_id, teacher_id, package_id, agreed_amount, currency, status, start_date, end_date, stop_reason_key,
        replaces_subscription_id, schedule_tz, created_at, updated_at) VALUES (?1, ?2, ?3, 'tch_h', ?4, 1000, 'USD', ?5, ?6, ?7, ?8, ?9, 'Africa/Cairo', ?10, ?10)`)
        .bind(id, fam.childId, fam.familyId, pkg, end ? 'stopped' : 'active', start, end, reason, replaces, at0).run();
    await ins('h_old', PKG(30, 2), '2026-11-10', null, null); // نشط من قبل الشهر
    await ins('h_new', PKG(60, 3), '2027-01-15', null, null); // جديد في يناير
    await ins('h_stop', PKG(45, 2), '2026-10-01', '2027-01-20', 'schedule_not_suitable'); // وقف في يناير
    await ins('h_chg_a', PKG(30, 2), '2026-09-01', '2027-01-10', 'changed'); // اتغير في يناير…
    await ins('h_chg_b', PKG(30, 4), '2027-01-10', null, null, 'h_chg_a'); // …لباقة أكبر
    const r = await hoursReport(env.DB, '2027-01');
    const h = monthlyHours;
    const r2 = (x: number) => Math.round(x * 100) / 100;
    expect(r.active_hours_start).toBe(r2(h(30, 2) + h(45, 2) + h(30, 2)));
    expect(r.added_hours).toBe(r2(h(60, 3) + (h(30, 4) - h(30, 2))));
    expect(r.stopped_hours).toBe(r2(h(45, 2)));
    expect(r.active_hours_end).toBe(r2(h(30, 2) + h(60, 3) + h(30, 4)));
    expect(r.stopped_by_reason).toEqual([{ stop_reason_key: 'schedule_not_suitable', count: 1, hours: r2(h(45, 2)) }]);
    expect(r.opening_hours + r.added_hours - r.stopped_hours).toBeCloseTo(r.closing_hours, 1);
    // الـ route بأرقام مجمعة: التسويق آه، المبيعات لأ.
    expect((await req('GET', '/subscriptions/hours?month=2027-01', 'marketing')).json.added_hours).toBe(r.added_hours);
    expect((await req('GET', '/subscriptions/hours?month=2027-01', 'sales')).status).toBe(403);
  });
});

describe('تنبيه حد ساعات المدرس', () => {
  it('٩٠٪ ← مهمة teacher_near_capacity مرة واحدة + تحذير · عدّى ١٠٠٪ ← ممنوع إلا للإدارة بسبب مسجل', async () => {
    const t = await teacher({ max_weekly_minutes: 200 });
    const [a, b, c] = [await family('+12125550971'), await family('+12125550972'), await family('+12125550973')];
    const s1 = await subscribe(a.childId, t, 60, [['17:00']]); // ٦٠٪
    expect(s1.json.capacity).toMatchObject({ used_minutes: 120, near_limit: false });
    const s2 = await subscribe(b.childId, t, 30, [['18:00']]); // ٩٠٪
    expect(s2.json.capacity).toMatchObject({ used_minutes: 180, near_limit: true, at_limit: false });
    await flush();
    await flush();
    expect(await n("SELECT COUNT(*) AS n FROM tasks WHERE type_key = 'teacher_near_capacity' AND teacher_id = ?1 AND scope = 'teacher'", t)).toBe(1);
    expect((await req('GET', `/subscriptions/capacity?teacher_id=${t}`, 'coordinator')).json).toMatchObject({ used_minutes: 180, near_limit: true });
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    for(const role of ['owner','coordinator'] as const){
      const load=await req('GET',`/subscriptions/capacity?teacher_id=${t}`,role);
      expect(load.status).toBe(200);
      expect(load.json).toEqual({teacher_id:t,used_minutes:180,max_minutes:200,percent:90,warn_percent:90,near_limit:true,at_limit:false});
    }
    expect((await req('GET',`/subscriptions/capacity?teacher_id=${t}`,'marketing')).status).toBe(403);
    // ١٢٠٪: التنسيق ممنوع؛ الإدارة من غير سبب ممنوعة؛ بسبب ← مسموح ومتسجل في audit.
    expect((await subscribe(c.childId, t, 30, [['19:00']])).status).toBe(409);
    expect((await subscribe(c.childId, t, 30, [['19:00']], {}, 'admin')).status).toBe(409);
    // L-02: نص حر مرفوض — مفتاح ثابت بس.
    expect((await subscribe(c.childId, t, 30, [['19:00']], { capacity_override_reason_key: 'because I said so' }, 'admin')).status).toBe(400);
    const ok = await subscribe(c.childId, t, 30, [['19:00']], { capacity_override_reason_key: 'temporary_coverage' }, 'admin');
    expect(ok.status).toBe(201);
    const overloaded=await req('GET',`/subscriptions/capacity?teacher_id=${t}`,'owner');
    expect(overloaded.status).toBe(200);
    expect(overloaded.json).toEqual({teacher_id:t,used_minutes:240,max_minutes:200,percent:120,warn_percent:90,near_limit:true,at_limit:true});
    expect(await n("SELECT COUNT(*) AS n FROM audit_log WHERE entity = 'subscriptions' AND json_extract(after_json, '$.capacity_override_reason_key') = 'temporary_coverage'")).toBe(1);
    await flush();
    expect(await n("SELECT COUNT(*) AS n FROM tasks WHERE type_key = 'teacher_near_capacity'")).toBe(1);
  });
});

describe('حماية الإتاحة وتعطيل المدرس', () => {
  it('حذف فترة إتاحة تحت حصة جاية ← 409 بالعدد، وتعطيل المدرس أو فك حسابه وعليه اشتراك ← 409', async () => {
    const t = await teacher();
    const f = await family('+12125550981');
    const s = await subscribed(f.childId, t, 30, [['19:00']]);
    const slots = (await env.DB.prepare('SELECT id, weekday, updated_at FROM teacher_availability WHERE teacher_id = ?1').bind(t).all<any>()).results;
    const slot = slots.find((x: any) => x.weekday === weekdayOf(D1))!;
    const del = await req('DELETE', `/teachers/${t}/availability/${slot.id}`, 'admin', { expected_updated_at: slot.updated_at });
    expect(del.status).toBe(409);
    expect(del.json.error.message).toMatch(/affected_lessons=2 affected_schedules=1/);
    const upd = await req('PATCH', `/teachers/${t}/availability/${slot.id}`, 'admin', { start_local: '20:00', expected_updated_at: slot.updated_at });
    expect(upd.status).toBe(409);
    const prof = (await req('GET', `/teachers/${t}`, 'admin')).json.teacher;
    const off = await req('PATCH', `/teachers/${t}`, 'admin', { active: false, expected_updated_at: prof.updated_at });
    expect(off.status).toBe(409);
    expect(off.json.error.message).toMatch(/affected_lessons=4 affected_subscriptions=1/);
    expect((await req('PATCH', `/teachers/${t}`, 'admin', { user_id: null, expected_updated_at: prof.updated_at })).status).toBe(409);
    // بعد الإيقاف ← مسموح.
    await req('POST', `/subscriptions/${s.id}/stop`, 'coordinator', { stop_reason_key: 'other', expected_updated_at: s.updated_at });
    expect((await req('PATCH', `/teachers/${t}`, 'admin', { active: false, expected_updated_at: prof.updated_at })).status).toBe(200);
  });

  it('تعطيل مدرس عليه تجربة محجوزة جاية ← 409', async () => {
    const t = await teacher();
    const f = await family('+12125550982');
    expect((await bookTrial(f.childId, t, at('19:00'))).status).toBe(201);
    const prof = (await req('GET', `/teachers/${t}`, 'admin')).json.teacher;
    const off = await req('PATCH', `/teachers/${t}`, 'admin', { active: false, expected_updated_at: prof.updated_at });
    expect(off.status).toBe(409);
    expect(off.json.error.message).toMatch(/affected_trials=1/);
  });
});

describe('opt-out بعد ما المهام اتعملت', () => {
  it('مهام التواصل المفتوحة بتتلغي، ومهام المدرس بتفضل', async () => {
    const t = await teacher();
    const f = await family('+12125550991');
    expect((await bookTrial(f.childId, t, at('19:00', addDays(D1, 3)))).status).toBe(201);
    await flush();
    expect(await n("SELECT COUNT(*) AS n FROM tasks WHERE family_id = ?1 AND status = 'open'", f.familyId)).toBe(2);
    const card = (await req('GET', `/families/${f.familyId}`, 'admin')).json.family;
    expect((await req('POST', `/families/${f.familyId}/opt-out`, 'admin', { opt_out: true, expected_updated_at: card.updated_at })).status).toBe(200);
    await flush();
    expect(await n("SELECT COUNT(*) AS n FROM tasks WHERE family_id = ?1 AND status = 'open'", f.familyId)).toBe(0);
    expect(await n("SELECT COUNT(*) AS n FROM tasks WHERE family_id = ?1 AND status = 'cancelled'", f.familyId)).toBe(2);
  });
});

describe('الصلاحيات', () => {
  it('المدرس بيشوف اشتراكاته بس، والمبيعات ميقدروش يعملوا اشتراك', async () => {
    const t = await teacher();
    const t2 = await teacher({confirm_duplicate:true}, 'u_teacher2');
    const f = await family('+12125550995');
    const s = await subscribed(f.childId, t2, 30, [['19:00']]);
    expect((await req('GET', `/subscriptions/${s.id}`, 'teacher')).status).toBe(404);
    expect((await req('GET', '/subscriptions', 'teacher')).json.subscriptions).toEqual([]);
    expect((await subscribe(f.childId, t, 30, [['21:00']], {}, 'sales')).status).toBe(403);
    expect((await req('GET', `/subscriptions/${s.id}`, 'sales')).status).toBe(200);
  });
});

// E-1 (جرد رسائل الخطأ — QA 5 ديسمبر): مسارات الحجز كانت بترجّع الرسالة الإنجليزية الخام. كل سبب بقى له كود
// ونص عربي فيه خطوة الإصلاح، والجسم بيحمل الاتنين.
describe('E-1: أسباب الحجز بتوصل للواجهة بالكود والنص العربي', () => {
  it('ميعاد برّا إتاحة المدرس ← 409 teacher_unavailable', async () => {
    const t = await teacher();
    const f = await family('+12125550991');
    const r = await subscribe(f.childId, t, 30, [['10:00']]);
    expect(r.status).toBe(409);
    expectErrorBody(r.json, 'conflict', undefined, 'teacher_unavailable');
  });
  it('حجز تاني متعارض لنفس الطفل ← 409 child_booking_conflict', async () => {
    const t1 = await teacher();
    const t2 = await teacher({ confirm_duplicate: true }, 'u_teacher2');
    const f = await family('+12125550992');
    await subscribed(f.childId, t1, 30, [['19:00']]);
    const r = await subscribe(f.childId, t2, 30, [['19:00']]);
    expect(r.status).toBe(409);
    expectErrorBody(r.json, 'conflict', undefined, 'child_booking_conflict');
  });
  it('أسرة غير مؤهلة ← 409 family_disqualified', async () => {
    const t = await teacher();
    const f = await family('+12125550993');
    const h = await req('GET', `/pipeline/families/${f.familyId}/history`, 'admin');
    const mv = await req('POST', `/pipeline/families/${f.familyId}/move`, 'admin', { to_stage_key: 'disqualified', reason_key: 'not_a_customer', expected_last_history_id: h.json.current.last_history_id });
    expect(mv.status).toBe(200);
    const r = await subscribe(f.childId, t, 30, [['19:00']]);
    expect(r.status).toBe(409);
    expectErrorBody(r.json, 'conflict', undefined, 'family_disqualified');
  });
});
