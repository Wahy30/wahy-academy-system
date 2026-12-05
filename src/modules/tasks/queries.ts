// استعلامات قراءة بس من tasks — الوحدات التانية (reports، صحة السيستم) بتستخدمها بدل ما تقرا الجدول.
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
import { type Authorization } from '../../contracts/api';
import { TASK_TYPE_KEYS } from '../../contracts/types';
import { scopeWhere } from '../families/queries';
import { ACTIVE_USER_IDS_SQL } from '../core/queries';
import { CONTACT_TASK_TYPES, FALLBACK_ASSIGNEE } from './keys';
import { DEFAULT_SYSTEM_ALERT_ASSIGNEE } from '../../worker/alerts';

export interface TaskRow {
  id: string;
  scope: 'family' | 'teacher' | 'system';
  family_id: string | null;
  subscription_id: string | null;
  teacher_id: string | null;
  type_key: string;
  title: string;
  due_at: string;
  assignee_id: string;
  status: 'open' | 'done' | 'cancelled';
  template_id: string | null;
  dedupe_key: string | null;
  created_at: string;
  updated_at: string;
}

/** المهام اللي بالـ dedupe keys دي (أي حالة). */
export async function tasksByDedupe(db: D1Database, keys: readonly string[]): Promise<TaskRow[]> {
  if (!keys.length) return [];
  const { results } = await db
    .prepare('SELECT * FROM tasks WHERE dedupe_key IN (SELECT value FROM json_each(?1)) AND deleted_at IS NULL')
    .bind(JSON.stringify(keys))
    .all<TaskRow>();
  return results;
}

/** شرط SQL: «فيه مهمة بالـ dedupe key ده» — `keyExpr` تعبير SQL (مثلًا `'group_link_timeout:' || trials.id`). */
export const taskExistsSql = (keyExpr: string) => `EXISTS (SELECT 1 FROM tasks WHERE dedupe_key = ${keyExpr})`;

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Q17 UNCONFIRMED. All reads share this predicate; no raw titles, dedupe keys or diagnostic payloads are selected.
export interface TaskReadRow {
  id: string; scope: TaskRow['scope']; family_id: string|null; teacher_id: string|null; subscription_id: string|null;
  type_key: string; due_at: string; assignee_id: string|null; assignee_name?: string|null; family_name?: string|null; status: TaskRow['status'];
  version: number; // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
}
export interface TaskReadFilters {
  status?: string; scope?: string; typeKey?: string; assignee?: string; from?: string; to?: string;
  cursor?: { dueAt: string; id: string };
}
// Reviewed existing operational catalog only. New sensitive/unknown types stay admin-only until classified.
export const OPERATIONAL_TYPES = [
  'next_step','followup','escalation','rebook_trial','renewal','early_warning_absence','early_warning_reschedules','satisfaction_call',
  'referral_ask','group_link_timeout','progress_report_send','teacher_near_capacity','trial_reminder','trial_offer','lesson_conflict','teacher_reassign','pause_hold_warning',
] as const satisfies readonly (typeof TASK_TYPE_KEYS)[number][];
const ASSIGNEE = "CASE WHEN t.assignee_id IN ('"+FALLBACK_ASSIGNEE+"','"+DEFAULT_SYSTEM_ALERT_ASSIGNEE+"') OR a.id IS NOT NULL THEN t.assignee_id ELSE NULL END";
const READ_COLUMNS = `t.id,t.scope,CASE WHEN t.scope<>'system' THEN t.family_id END AS family_id,
  CASE WHEN t.scope<>'system' THEN t.teacher_id END AS teacher_id,CASE WHEN t.scope<>'system' THEN t.subscription_id END AS subscription_id,
  t.type_key,t.due_at,${ASSIGNEE} AS assignee_id,CASE WHEN a.id IS NOT NULL THEN a.name END AS assignee_name,CASE WHEN t.scope<>'system' THEN f.parent_name END AS family_name,t.status,t.version`;
// Also fence a teacher/system task linked indirectly to a family via subscription (e.g. lesson_conflict).
const READ_FROM = `FROM tasks t LEFT JOIN subscriptions s ON s.id=t.subscription_id
  LEFT JOIN families f ON f.id=COALESCE(t.family_id,s.family_id)
  LEFT JOIN teachers tr ON tr.id=t.teacher_id
  LEFT JOIN users a ON a.id=t.assignee_id AND a.id IN (${ACTIVE_USER_IDS_SQL})`;
function readWhere(auth: Authorization, filters: TaskReadFilters, id?: string) {
  const p=auth.principal;
  const where=["t.deleted_at IS NULL","strftime('%Y-%m-%dT%H:%M:%fZ',t.due_at)=t.due_at",
    "(t.subscription_id IS NULL OR (s.id IS NOT NULL AND s.deleted_at IS NULL AND (t.family_id IS NULL OR t.family_id=s.family_id)))",
    "((t.family_id IS NULL AND t.subscription_id IS NULL AND t.scope<>'family') OR (f.id IS NOT NULL AND f.deleted_at IS NULL AND f.merged_into_id IS NULL AND f.anonymized_at IS NULL))",
    "((t.teacher_id IS NULL AND t.scope<>'teacher') OR (tr.id IS NOT NULL AND tr.deleted_at IS NULL))",
    "(t.status<>'open' OR f.id IS NULL OR f.contact_opt_out=0 OR t.type_key NOT IN (SELECT value FROM json_each(?)))"];
  const params: unknown[]=[JSON.stringify(CONTACT_TASK_TYPES)];
  // Actor role and active status remain current at the same SQL snapshot as the rows.
  if(p.kind!=='user') where.push('1=0');
  else {
    where.push(`EXISTS (SELECT 1 FROM users actor WHERE actor.id=? AND actor.role=? AND actor.id IN (${ACTIVE_USER_IDS_SQL}))`);
    params.push(p.userId,p.role);
    if(p.role==='sales' && auth.scope==='own'){
      const taskScope=scopeWhere(auth,'t.assignee_id'), familyScope=scopeWhere(auth,'f.assignee_id');
      where.push("t.scope='family'",taskScope.sql,familyScope.sql,'a.id IS NOT NULL','t.type_key IN (SELECT value FROM json_each(?))');
      params.push(...taskScope.params,...familyScope.params,JSON.stringify(OPERATIONAL_TYPES));
    }else if(p.role==='coordinator' && auth.scope==='all'){
      where.push("t.scope IN ('family','teacher')","(t.assignee_id=? OR a.role IN ('owner','admin','sales','coordinator'))",'t.type_key IN (SELECT value FROM json_each(?))');
      params.push(FALLBACK_ASSIGNEE,JSON.stringify(OPERATIONAL_TYPES));
    }else if(!((p.role==='owner'||p.role==='admin')&&auth.scope==='all'))where.push('1=0');
  }
  if(id!==undefined){where.push('t.id=?');params.push(id);}
  if(filters.status){where.push('t.status=?');params.push(filters.status);}
  if(filters.scope){where.push('t.scope=?');params.push(filters.scope);}
  if(filters.typeKey){where.push('t.type_key=?');params.push(filters.typeKey);}
  if(filters.assignee){where.push(`(${ASSIGNEE})=?`);params.push(filters.assignee);}
  if(filters.from){where.push('t.due_at>=?');params.push(filters.from);}
  if(filters.to){where.push('t.due_at<?');params.push(filters.to);}
  if(filters.cursor){where.push('(t.due_at>? OR (t.due_at=? AND t.id>?))');params.push(filters.cursor.dueAt,filters.cursor.dueAt,filters.cursor.id);}
  return {sql:where.join(' AND '),params};
}
export async function listTaskRows(db:D1Database,auth:Authorization,filters:TaskReadFilters,limit:number):Promise<TaskReadRow[]>{
  const w=readWhere(auth,filters);
  return (await db.prepare(`SELECT ${READ_COLUMNS} ${READ_FROM} WHERE ${w.sql} ORDER BY t.due_at,t.id LIMIT ?`).bind(...w.params,limit).all<TaskReadRow>()).results;
}
export async function countTaskRows(db:D1Database,auth:Authorization,filters:TaskReadFilters):Promise<number>{
  const w=readWhere(auth,{...filters,cursor:undefined});
  return (await db.prepare(`SELECT COUNT(*) AS n ${READ_FROM} WHERE ${w.sql}`).bind(...w.params).first<{n:number}>())!.n;
}
export async function getTaskRow(db:D1Database,auth:Authorization,id:string):Promise<TaskReadRow|null>{
  const w=readWhere(auth,{},id);
  return db.prepare(`SELECT ${READ_COLUMNS} ${READ_FROM} WHERE ${w.sql}`).bind(...w.params).first<TaskReadRow>();
}

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
export function taskWriteFence(auth:Authorization,id:string,version:number){
  const w=readWhere(auth,{status:'open'},id);
  return {sql:`SELECT 1 ${READ_FROM} WHERE ${w.sql} AND t.version=?`,params:[...w.params,version]};
}

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
export async function countOpenSystemAlerts(db:D1Database):Promise<number>{
  return (await db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE scope='system' AND type_key='system_alert' AND status='open' AND deleted_at IS NULL").first<{n:number}>())!.n;
}

/** التنبيهات المفتوحة مقسومة بتاريخ الاستحقاق (بتوقيت القاهرة): متأخر / مستحق النهارده / مخطط / من غير تاريخ. */
export type OpenAlertBuckets={overdue:number;due_today:number;planned:number;undated:number};
export async function countOpenSystemAlertBuckets(db:D1Database,dayStart:string,nextDayStart:string):Promise<OpenAlertBuckets>{
  const r=await db.prepare(`SELECT
      SUM(CASE WHEN due_at IS NOT NULL AND due_at < ?1 THEN 1 ELSE 0 END) AS overdue,
      SUM(CASE WHEN due_at IS NOT NULL AND due_at >= ?1 AND due_at < ?2 THEN 1 ELSE 0 END) AS due_today,
      SUM(CASE WHEN due_at IS NOT NULL AND due_at >= ?2 THEN 1 ELSE 0 END) AS planned,
      SUM(CASE WHEN due_at IS NULL THEN 1 ELSE 0 END) AS undated
    FROM tasks WHERE scope='system' AND type_key='system_alert' AND status='open' AND deleted_at IS NULL`).bind(dayStart,nextDayStart)
    .first<{overdue:number|null;due_today:number|null;planned:number|null;undated:number|null}>();
  return {overdue:r?.overdue??0,due_today:r?.due_today??0,planned:r?.planned??0,undated:r?.undated??0};
}
