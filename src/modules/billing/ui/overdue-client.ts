// الفواتير المتأخرة: نفس الدالة لشاشة «المدينون المتأخرون» وللوحة المالك — مفيش حساب منفصل في أي مكان تاني.
import type { Currency } from '../../../contracts/types';
import { api, HttpError, type Me } from '../../../web/api';
import { canOpenPage } from '../../../web/access';

export type Overdue = { id: string; family_id: string; reference?: string | null; due_date: string; total: number; allocated: number; balance: number; marked: boolean; currency: Currency };
export type OverdueList = { currency: Currency; grace_days: number; cutoff: string; invoices: Overdue[]; summary?: { count: number; balance: number | null; truncated: boolean } };
export type OverdueSummary = { currency: Currency; count: number; balance: number | null; truncated?: boolean };

export const canReadOverdue = (me: Me) => canOpenPage(me, 'corrections');
export async function loadOverdue(me: Me, currency: Currency, signal: AbortSignal): Promise<OverdueList> {
  if (!canReadOverdue(me)) throw new HttpError(403, 'forbidden');
  const r = await api<OverdueList>('GET', '/billing/overdue?currency=' + currency, undefined, signal);
  if (!r || r.currency !== currency || !Array.isArray(r.invoices)) throw new HttpError(500, 'internal');
  return r;
}
/** عدد الفواتير المتأخرة ومجموع الباقي عليها (بالسنت) بعملة واحدة. أي سطر رقمه غريب ← المجموع «غير متاح» بدل رقم غلط. */
export function overdueSummary(list: OverdueList): OverdueSummary {
  // م214: لو السيرفر بعت تجميعه على المجموعة كلها نستخدمه (القايمة مقطوعة عند 200 صف)، وإلا نحسب من الصفوف زي قبل.
  const s = list.summary;
  if (s && Number.isSafeInteger(s.count) && s.count >= 0) return { currency: list.currency, count: s.count, balance: s.balance !== null && Number.isSafeInteger(s.balance) && s.balance >= 0 ? s.balance : null, truncated: s.truncated === true };
  let balance: number | null = 0;
  for (const i of list.invoices) balance = balance !== null && Number.isSafeInteger(i.balance) && i.balance >= 0 && i.currency === list.currency ? balance + i.balance : null;
  return { currency: list.currency, count: list.invoices.length, balance };
}
