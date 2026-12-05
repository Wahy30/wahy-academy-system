// استعلامات قراءة بس من جداول core — الوحدات التانية بتستخدمها بدل ما تقرا الجداول مباشرة.
import type { Role } from '../../contracts/types';

export interface UserRef {
  id: string;
  role: Role;
  active: boolean;
}

/** المستخدم ده موجود؟ (من غير أي بيانات حساسة). */
export async function getUserRef(db: D1Database, id: string): Promise<UserRef | null> {
  const r = await db
    // الدور الفعلي من role_key (المحاسب): العمود القديم role بيسجّل المحاسب coordinator، فقراءته لوحده بتخلي كود تاني يشوفه منسّق.
    .prepare('SELECT id, COALESCE(role_key, role) AS role, active FROM users WHERE id = ?1 AND deleted_at IS NULL')
    .bind(id)
    .first<{ id: string; role: Role; active: number }>();
  return r ? { id: r.id, role: r.role, active: r.active === 1 } : null;
}

/** subquery للمستخدمين النشطين — للـ JOIN/IN في استعلامات قراءة وحدات تانية. */
export const ACTIVE_USER_IDS_SQL = `SELECT id FROM users WHERE active = 1 AND deleted_at IS NULL`;

/** شرط لـ tx.assert: المستخدم ?1 لسه نشط وبالدور ?2 وقت الـ commit (مثلًا ربط ملف مدرس بحساب — مهمة ٥). */
export const ACTIVE_USER_WITH_ROLE_SQL = `SELECT 1 FROM users WHERE id = ?1 AND COALESCE(role_key, role) = ?2 AND active = 1 AND deleted_at IS NULL`;

/**
 * قيمة رقمية من settings (المهل والحدود — CLAUDE.md §٣)، أو الافتراضي من الكود لو مش متظبطة أو مش رقم صحيح موجب.
 * المفتاح ثابت في الكود؛ الإدارة بتغير القيمة بس.
 */
export async function settingNumber(db: D1Database, key: string, fallback: number): Promise<number> {
  const r = await db.prepare('SELECT value_json FROM settings WHERE key = ?1 AND deleted_at IS NULL').bind(key).first<{ value_json: string }>();
  if (!r) return fallback;
  try {
    const v = JSON.parse(r.value_json) as unknown;
    return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : fallback;
  } catch {
    return fallback;
  }
}

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Commit-time equivalent of settingNumber for positive safe integers.
export const NUMBER_SETTING_EQUALS_SQL = `SELECT 1 WHERE COALESCE((SELECT CASE WHEN json_valid(value_json) THEN CASE WHEN json_type(value_json) IN ('integer','real') AND json_extract(value_json,'$') BETWEEN 1 AND 9007199254740991 AND json_extract(value_json,'$')=CAST(json_extract(value_json,'$') AS INTEGER) THEN CAST(json_extract(value_json,'$') AS INTEGER) END END FROM settings WHERE key=?1 AND deleted_at IS NULL),?2)=?3`;

/** قيمة نصية من settings (مثلًا user id محدد)، أو null. */
export async function settingString(db: D1Database, key: string): Promise<string | null> {
  const r = await db.prepare('SELECT value_json FROM settings WHERE key = ?1 AND deleted_at IS NULL').bind(key).first<{ value_json: string }>();
  if (!r) return null;
  try {
    const v = JSON.parse(r.value_json) as unknown;
    return typeof v === 'string' && v ? v : null;
  } catch {
    return null;
  }
}

/** المستخدمين النشطين بدور معين (التوزيع التلقائي للكروت الجديدة من respond.io). مرتبين بالـ id. */
export async function activeUserIdsByRole(db: D1Database, roles: readonly Role[]): Promise<string[]> {
  const r = await db.prepare('SELECT id FROM users WHERE active = 1 AND deleted_at IS NULL AND role IN (SELECT value FROM json_each(?1)) ORDER BY id').bind(JSON.stringify(roles)).all<{ id: string }>();
  return r.results.map((x) => x.id);
}
