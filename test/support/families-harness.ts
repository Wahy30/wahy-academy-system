// أدوات اختبار مهمة ٣ — بيانات وهمية بس (أسماء وهمية وأرقام 555-01xx).
import type { Env } from '../../src/worker/env';
import { env } from 'cloudflare:test';
import type { Role } from '../../src/contracts/types';
import { buildRuntime } from '../../src/worker/registry';
import { MODULES } from '../../src/worker/modules';
import { call, clearTeacherSuspensions } from './harness';

export const frt = buildRuntime(MODULES);

const STAFF: [string, Role][] = [
  ['u_owner', 'owner'], ['u_admin', 'admin'], ['u_sales', 'sales'], ['u_marketing', 'marketing'],
  ['u_coordinator', 'coordinator'], ['u_teacher', 'teacher'], ['u_sales2', 'sales'], ['u_teacher2', 'teacher'],
];

export async function resetFamilies() {
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  await env.DB.batch([env.DB.prepare('DELETE FROM old_chats'),env.DB.prepare('DELETE FROM old_chat_batches')]);
  // stage_history append-only (trigger) — الاختبارات بس بتشيل الـ trigger مؤقتًا عشان تفضّي الجدول.
  const trg = await env.DB.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'stage_history_no_delete'").first<{ sql: string }>();
  await env.DB.batch([
    env.DB.prepare('DROP TRIGGER IF EXISTS stage_history_no_delete'),
    env.DB.prepare('DELETE FROM stage_history'),
    ...(trg ? [env.DB.prepare(trg.sql)] : []),
  ]);
  // المرحلة ٢: الرسايل والإرسال لشريحة وتقارير التقدم والموافقات والمساعد بيشاوروا على الكروت والاشتراكات ← تتمسح الأول.
  await env.DB.batch(['broadcast_recipients', 'message_log', 'broadcasts', 'segments', 'message_templates', 'whatsapp_windows', 'progress_reports',
    'referral_asks', 'testimonial_consents', 'assistant_drafts', 'assistant_usage', 'respondio_credentials',
    // المرحلة ٣: سجل تحويلات ميتا بيشاور على الكروت.
    'meta_events', 'meta_audience_runs', 'meta_capi_credentials',
    // المرحلة ٤: الإيميل واللينكات والبوابة بيشاوروا على الكروت.
    'email_log', 'payment_links', 'portal_sessions', 'portal_logins'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  // مهمة ٧: الحصص والجداول والاشتراكات بتشاور على الكروت والمدرسين (والحصص على نفسها) ← تتمسح الأول. الباقات (seed) بتفضل.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM lesson_conflicts'), env.DB.prepare('DELETE FROM lessons WHERE rescheduled_to_id IS NOT NULL OR makeup_of_id IS NOT NULL'), env.DB.prepare('DELETE FROM lessons'),
    env.DB.prepare('DELETE FROM schedules'), env.DB.prepare('UPDATE subscriptions SET replaces_subscription_id = NULL'), env.DB.prepare('DELETE FROM subscriptions'),
    env.DB.prepare('DELETE FROM price_list'),
  ]);
  // مهمة ٦: التجارب بتشاور على الأطفال والكروت والمدرسين ← تتمسح الأول (الـ FK لنفسها: rescheduled_from_id).
  await env.DB.batch([env.DB.prepare('UPDATE trials SET rescheduled_from_id = NULL'), env.DB.prepare('DELETE FROM trials')]);
  // مهمة ٥: جداول المدرسين بتشاور على users ← تتمسح الأول.
  await clearTeacherSuspensions();
  await env.DB.prepare('DELETE FROM assistant_chats').run();
  await env.DB.batch(['teacher_rates', 'teacher_availability', 'teachers'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  await env.DB.batch(
    // الفواتير بتشاور على الكروت (FK) — بتتمسح قبل الأسر، والأبناء قبلها بالترتيب.
    ['invoice_reviews', 'invoice_issuances', 'invoice_lines', 'invoices', 'referrals', 'ads_attribution', 'preapproved_map', 'family_objections', 'qualification_answers', 'children', 'family_contacts', 'opt_out_suppression']
      .map((t) => env.DB.prepare(`DELETE FROM ${t}`))
      .concat([
        env.DB.prepare('UPDATE families SET merged_into_id = NULL'),
        env.DB.prepare('DELETE FROM families'),
        env.DB.prepare('DELETE FROM event_handlers_done'),
        env.DB.prepare('DELETE FROM events'),
        env.DB.prepare('DELETE FROM jobs'),
        env.DB.prepare('DELETE FROM tasks'),
        env.DB.prepare('DELETE FROM user_sessions'),
        env.DB.prepare('DELETE FROM login_attempts'),
        env.DB.prepare('DELETE FROM users'),
      ]),
  );
  const at = new Date().toISOString();
  await env.DB.batch(
    STAFF.map(([id, role]) =>
      env.DB.prepare(
        `INSERT INTO users (id, name, username, email, password_hash, role, active, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'x', ?5, 1, ?6, ?6)`,
      ).bind(id, `Fake ${role}`, id, `${id}@example.test`, role, at),
    ),
  );
}

export const future = (days = 1) => new Date(Date.now() + days * 86400_000).toISOString();
export const past = (days = 1) => new Date(Date.now() - days * 86400_000).toISOString();

export function cardInput(phone: string, over: Record<string, unknown> = {}) {
  return {
    parent_name: 'Fake Parent',
    email: 'fake.parent@example.test',
    contacts: [{ phone, relation: 'mother' }],
    source_key: 'whatsapp_ad',
    next_step: 'call back',
    next_step_at: future(),
    assignee_id: 'u_sales',
    ...over,
  };
}

export async function req(method: string, path: string, role: Role | null, body?: unknown, envOverride?: Partial<Env>) {
  const res = await call(frt, method, `/api${path}`, { role: role ?? undefined, body, envOverride });
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

export async function createCard(phone: string, over: Record<string, unknown> = {}, role: Role = 'admin') {
  const r = await req('POST', '/families', role, cardInput(phone, over));
  if (r.status !== 201) throw new Error(`create failed ${r.status} ${JSON.stringify(r.json)}`);
  return r.json as { family: { id: string; updated_at: string; [k: string]: unknown }; contacts: any[]; children: any[] };
}

export const n = async (sql: string, ...p: unknown[]) => (await env.DB.prepare(sql).bind(...p).first<{ n: number }>())!.n;
