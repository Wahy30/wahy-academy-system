// Same-origin /api; the HttpOnly session cookie is never read by the client.
import { clearResourceCache } from './resource-cache';
import { API_ERROR_CODES, type ApiErrorCode } from '../contracts/api';
import { reasonText } from './error-text';

// E-3: نص 403 العام بيقول مين يتكلم معاه — ومستخدم كمان في حراسات الواجهة اللي بترفض إجراء.
export const FORBIDDEN_TEXT = 'حسابك ملوش صلاحية يعمل الإجراء ده. كلّم المالك أو المحاسب المسؤول.';
const MESSAGES: Record<ApiErrorCode, string> = {
  unauthorized: 'البيانات غلط أو الجلسة انتهت.',
  forbidden: FORBIDDEN_TEXT,
  csrf: 'الطلب غير مسموح. حدّث الصفحة.',
  not_found: 'البيانات المطلوبة مش متاحة.',
  validation: 'فيه بيانات ناقصة أو مش صح. راجع الخانات المعلّمة.',
  conflict: 'البيانات اتغيّرت من وقت ما فتحت الصفحة. حدّثها وراجع التغيير قبل ما تأكّد تاني.',
  rate_limited: 'محاولات كتير. جرّب بعد شوية.',
  internal: 'حصل خطأ مش متوقع. اتأكد إن العملية ما اتسجلتش قبل ما تحاول تاني، ولو بتتكرر كلّم الإدارة.',
};
// The one server reason a 403 may map to client text (maker-checker); any other 403 text is never shown.
export const MAKER_CHECKER_REASON = 'المنشئ لا يعتمد بنفسه';
/** exact server text when the payment's recorder tries to reverse it (also reached by voiding a paid invoice) */
export const REVERSAL_SELF_REASON = 'مسجل السداد لا يعكسه بنفسه';
const safeCode = (value: unknown): ApiErrorCode => typeof value === 'string' && (API_ERROR_CODES as readonly string[]).includes(value) ? value as ApiErrorCode : 'internal';
export class HttpError extends Error {
  readonly code: ApiErrorCode;
  constructor(readonly status: number, code: unknown, _ignoredServerMessage?: string, readonly safeConflictMessage?: string, readonly businessText?: string, readonly field?: string) {
    const safe = safeCode(code);
    super(businessText ?? MESSAGES[safe]); this.code = safe;
  }
}
// قرار أحمد 4 Dec 2026: نص قاعدة العمل العربي اللي السيرفر بيرجعه (400/409) بيتعرض زي ما هو؛
// الرسالة العامة بتفضل للحالات اللي السيرفر مش بيرجع فيها سبب. أي نص مش عربي (كود داخلي إنجليزي) ميظهرش.
// E-3 (جرد رسائل الخطأ §6): 403 كمان — الرسالة العربية المكتوبة في المسار (مين بس اللي يقدر يعمل الإجراء)
// كانت بتتلغي والواجهة تعرض النص العام. الفلتر العربي وحد الـ300 حرف لسه شغالين.
export const BUSINESS_MESSAGE_STATUSES = [400, 403, 409] as const;
export function businessMessage(status: number, detail: unknown): string | undefined {
  if (!(BUSINESS_MESSAGE_STATUSES as readonly number[]).includes(status)) return undefined;
  if (typeof detail !== 'string') return undefined;
  const text = detail.trim();
  if (!text || text.length > 300 || !/[\u0600-\u06FF]/.test(text)) return undefined;
  return text;
}
export class RequestError extends Error {
  constructor() { super('حصلت مشكلة في الاتصال. جرّب تاني.'); }
}
let sessionGeneration = 0;
const expiredListeners = new Set<() => void>();
export function advanceApiSession() { sessionGeneration++; clearResourceCache(); }
export const apiSessionGeneration = () => sessionGeneration;
export function onSessionExpired(listener: () => void) { expiredListeners.add(listener); return () => { expiredListeners.delete(listener); }; }

export async function api<T>(method: string, path: string, body?: unknown, signal?: AbortSignal, conflictMessages?: Readonly<Record<string,string>>): Promise<T> {
  const generation = sessionGeneration;
  let res: Response;
  try {
    res = await fetch('/api' + path, {
      method, credentials: 'same-origin', cache: 'no-store', signal,
      // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
      headers: body === undefined && ['GET','HEAD'].includes(method.toUpperCase()) ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch { throw new RequestError(); }
  const data = await res.json().catch(() => null) as { error?: { code?: unknown; message?: unknown; reason?: unknown; field?: unknown } } | null;
  if (!res.ok) {
    const code = res.status === 401 ? 'unauthorized' : safeCode(data?.error?.code);
    if (res.status === 401 && !path.startsWith('/auth/') && generation === sessionGeneration && !signal?.aborted) {
      for (const listener of expiredListeners) listener();
    }
    // Optional exact allowlist supplied by the caller; never keep or display the raw server message.
    const detail=data?.error?.message, reasonCode=data?.error?.reason;
    // E-8: السيرفر بقى يبعت سبب منظم، فالمطابقة بتبدأ بالسبب (reason) وبعدها بالنص القديم للتوافق الخلفي — بدل ما نستنى نص إنجليزي قديم مبقاش يوصل.
    const mapKey=(res.status===409&&code==='conflict')||(res.status===403&&code==='forbidden'&&(detail===MAKER_CHECKER_REASON||detail===REVERSAL_SELF_REASON||reasonCode===MAKER_CHECKER_REASON||reasonCode===REVERSAL_SELF_REASON))?[reasonCode,detail].find(k=>typeof k==='string'&&conflictMessages&&Object.hasOwn(conflictMessages,k)):undefined;
    const mapped=typeof mapKey==='string'&&conflictMessages?conflictMessages[mapKey]:undefined;
    // قرار أحمد 4 Dec 2026: سبب منظم من السيرفر ← نص عربي فيه السبب وخطوة الإصلاح، وبعده النص العربي الحالي، وبعده الرسالة العامة.
    const reason = reasonText(data?.error?.reason, data?.error?.field);
    // QA 5 ديسمبر: رسالة الـAPI المفصّلة (اسم المصدر/اسم الموظف) هي اللي تظهر زي ما هي، والقاموس احتياطي — نفس ترتيب errorBody على السيرفر.
    const detailed = businessMessage(res.status, detail);
    const field = typeof data?.error?.field === 'string' ? data.error.field : undefined;
    throw new HttpError(res.status, code, undefined, mapped, mapped ? undefined : detailed ?? reason, field);
  }
  if (data === null) throw new RequestError();
  return data as T;
}

export type Role = 'owner' | 'admin' | 'accountant' | 'marketing' | 'sales' | 'coordinator' | 'teacher';
export const ROLE_LABELS: Record<Role, string> = {
  owner: 'المالك', admin: 'الإدارة', accountant: 'المحاسب', marketing: 'التسويق', sales: 'المبيعات والمتابعة', coordinator: 'التنسيق', teacher: 'المدرس',
};
export interface Me {
  user: { id: string; name: string; username: string; role: Role; totp_enabled: boolean; mfa_required: boolean };
  permissions: string[];
}
/** Never display arbitrary server, transport, or exception text. */
export function errorText(e: unknown): string {
  // نص قاعدة العمل العربي (أو الترجمة المعتمدة للرسالة) بيتعرض قبل الرسالة العامة.
  if (e instanceof HttpError) return (((e.status===409&&e.code==='conflict')||(e.status===403&&e.code==='forbidden'))&&e.safeConflictMessage)||e.businessText||MESSAGES[safeCode(e.code)];
  if (e instanceof RequestError) return 'حصلت مشكلة في الاتصال. جرّب تاني.';
  return MESSAGES.internal;
}
