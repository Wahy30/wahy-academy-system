import { api, HttpError, type Me, type Role } from '../../../web/api';
import { can, permissionScope } from '../../../web/access';
import { loadLabels, type Label, type LabelCatalog } from '../../../web/labels';
import { PRIORITIES, RELATIONS, TEACHER_GENDER_PREFS } from '../keys';
import { normalizePhone } from '../../../shared/phone';

// TODO(owner): Unconfirmed, owner to confirm — family page size 25.
export const FAMILY_PAGE_SIZE = 25;
export interface FamilySummary { id: string; parent_name: string | null; source_key: string; stage_key: string; priority: string | null; next_step: string; next_step_at: string; assignee_id: string; out_of_market: boolean; contact_opt_out: boolean; ads_opt_out: boolean; timezone: string | null; updated_at: string; primary_phone?: string | null; matched_child?: string | null }
export interface Family extends FamilySummary { email: string | null; country: string | null; state_city: string | null; language: string | null; notes: string | null; timezone_source: 'auto' | 'manual'; anonymized_at: string | null; merged_into_id: string | null; deleted_at: string | null }
export interface Contact { id: string; phone_e164?: string | null; relation: string; is_primary: boolean; has_whatsapp: boolean | null; updated_at: string }
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
export interface Child { id: string; name: string | null; birth_year: number | null; age_at: number | null; age_recorded_at: string | null; level_key: string | null; goal_key: string | null; teacher_gender_pref: string | null; notes: string | null; updated_at: string }
export interface Answer { id: string; question_key: string; answer: string; updated_at: string }
export interface Objection { id: string; objection_key: string; note: string | null; at: string }
export interface FamilyCard { family: Family; contacts: Contact[]; children: Child[]; qualification_answers: Answer[]; objections: Objection[] }
export interface FamilyPage { families: FamilySummary[]; next_cursor: string | null; total?: number }
export interface LostFamily { id:string; parent_name:string|null; source_key:string; stage_key:string; next_step:string; next_step_at:string; assignee_id:string; lost_reason:'next_step_overdue'|'assignee_inactive' }
export interface Lookup { exists: boolean; family_id: string | null; phone_e164: string }
export interface Staff { id: string; name: string; role: Role; active: boolean }
export const FAMILY_CATALOGS = ['stages','sources','qualification_questions','objections','child_levels','child_goals'] as const satisfies readonly LabelCatalog[];
export type FamilyLabels = Record<(typeof FAMILY_CATALOGS)[number], Label[]>;
export const readFamilies = (me: Me) => !!permissionScope(me, 'families.read');
export const seePhones = (me: Me) => readFamilies(me) && !!permissionScope(me, 'families.phones.read');
/** الفتح اللوحدي لما نتيجة البحث تبقى واحدة: بالاسم الكامل أو الرقم الكامل بس (QA 5 ديسمبر: كتابة «QA-M» كانت بتفتح أسرة). */
export function autoOpenMatch(row: Pick<FamilySummary,'parent_name'|'matched_child'|'primary_phone'>, name: string, phone: string): boolean {
  const typed = name.trim().toLowerCase();
  if (typed) return [row.parent_name, row.matched_child].some(v => typeof v === 'string' && v.trim().toLowerCase() === typed);
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 8 && (row.primary_phone ?? '').replace(/\D/g, '').endsWith(digits);
}
export const inFamilyScope = (me: Me, row: Pick<FamilySummary,'assignee_id'>) => readFamilies(me) && (permissionScope(me, 'families.read') === 'all' || row.assignee_id === me.user.id);
export const writeFamilies = (me: Me) => readFamilies(me) && !!permissionScope(me, 'families.write');
export const editFamily = (me: Me, f: Family) => writeFamilies(me) && inFamilyScope(me,f) && !f.anonymized_at && !f.deleted_at && !f.merged_into_id && (permissionScope(me, 'families.write') === 'all' || f.assignee_id === me.user.id);
export const canLoadStaff = (me: Me) => writeFamilies(me) && can(me, 'users.manage') && me.user.role === 'owner';
export const assignmentAllowed = (me: Me, id: string, staff: readonly Staff[], original?: string) => !!id && (permissionScope(me, 'families.write') === 'own' ? id === me.user.id : id === me.user.id || id === original || (canLoadStaff(me) && staff.some(u => u.id === id && u.active && u.role !== 'teacher')));
export const PRIORITY_LABELS: Record<string,string> = { hot: 'عالية', warm: 'متوسطة', cold: 'منخفضة' };
export const RELATION_LABELS: Record<string,string> = { father:'الأب', mother:'الأم', guardian:'ولي الأمر', other:'أخرى' };
export const GENDER_LABELS: Record<string,string> = { male:'مدرس', female:'مدرسة', any:'أي منهما' };
export { PRIORITIES, RELATIONS, TEACHER_GENDER_PREFS };
export const familyPath = (id: string) => '/families/' + encodeURIComponent(id);
const denied = () => new HttpError(403,'forbidden');
export async function familyLabels(signal: AbortSignal): Promise<FamilyLabels> {
  const pairs = await Promise.all(FAMILY_CATALOGS.map(async k => [k, await loadLabels(k, signal)] as const));
  return Object.fromEntries(pairs) as FamilyLabels;
}
export async function listFamilies(me: Me, filters: { stage: string; phone: string; name?: string; cursor?: string }, signal: AbortSignal): Promise<FamilyPage> {
  if (!readFamilies(me) || (filters.phone && !seePhones(me))) throw denied();
  const q = new URLSearchParams({ limit: String(FAMILY_PAGE_SIZE) });
  if (filters.stage) q.set('stage', filters.stage);
  // بحث الرقم جزئي على الأرقام (السيرفر بيعمل LIKE) — مش لازم رقم كامل.
  const phoneDigits = filters.phone.replace(/\D/g, '');
  if (phoneDigits) q.set('phone', phoneDigits);
  if (filters.name) q.set('name', filters.name);
  if (filters.cursor) q.set('cursor', filters.cursor);
  return api<FamilyPage>('GET','/families?' + q,undefined,signal);
}
export async function lostFamilies(me:Me,signal:AbortSignal):Promise<LostFamily[]> {
  if(!readFamilies(me))throw denied();
  const result=await api<{families:LostFamily[]}>('GET','/families/lost',undefined,signal);
  return result.families.filter(f=>inFamilyScope(me,f));
}
export async function getFamily(me: Me,id: string,signal: AbortSignal): Promise<FamilyCard> {
  if (!readFamilies(me)) throw denied();
  const card = await api<FamilyCard>('GET',familyPath(id),undefined,signal);
  if (card.family.id !== id || !inFamilyScope(me,card.family)) throw new HttpError(404,'not_found');
  return card;
}
export function normalizedPhone(value: string): string {
  try { return normalizePhone(value); } catch { throw new HttpError(400,'validation'); }
}
export async function lookupPhone(me: Me, phone: string,signal: AbortSignal): Promise<Lookup> {
  if (!seePhones(me)) throw denied();
  return api<Lookup>('GET','/families/lookup?' + new URLSearchParams({ phone: normalizedPhone(phone) }),undefined,signal);
}
export async function staffList(me: Me,signal: AbortSignal): Promise<Staff[]> {
  if (!canLoadStaff(me)) throw denied();
  const result = await api<{ users: Staff[] }>('GET','/users',undefined,signal);
  return result.users.filter(u => u.active && u.role !== 'teacher');
}
export async function createFamily(me: Me,body: Record<string,unknown>,signal: AbortSignal): Promise<FamilyCard> {
  if (!writeFamilies(me) || !seePhones(me)) throw denied();
  return api<FamilyCard>('POST','/families',body,signal);
}
export type Change = { method: 'POST'|'PATCH'|'DELETE'; suffix: string; body: Record<string,unknown> };
export async function changeFamily(me: Me,f: Family,change: Change,signal: AbortSignal): Promise<FamilyCard> {
  if (!editFamily(me,f) || (change.suffix.startsWith('/contacts') && !seePhones(me))) throw denied();
  return api<FamilyCard>(change.method,familyPath(f.id)+change.suffix,change.body,signal);
}
export const versioned = (updated_at: string,body: Record<string,unknown> = {}) => ({ ...body, expected_updated_at: updated_at });
export const itemPath = (kind: 'contacts'|'children',id: string) => '/' + kind + '/' + encodeURIComponent(id);
