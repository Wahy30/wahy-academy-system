// Ledger reports and month close (master plan M2-M4). Read screens for owner/admin; close and reopen are owner only.
import { api, HttpError, type Me } from '../../../web/api';
import { permissionScope } from '../../../web/access';
export type ReportKind = 'trial_balance' | 'income_statement' | 'cash_movements' | 'balances';
export type Cur = 'USD' | 'EGP';
export interface LedgerLine { line_id: string; journal_id: string; source_type: string; posting_date: string; debit: number; credit: number; account_code: string }
export interface ReportRow { key: string; account_code: string | null; account_number?: string | null; account_label?: string | null; account_type: string | null; category_code: string | null; category_label?: string | null; source_type: string | null; debit: number; credit: number; revenue: number; expense: number; net_income: number; cash_in: number; cash_out: number; cash_net: number; normal_balance: number; line_count: number; lines: LedgerLine[]; lines_truncated: boolean; journal_ids: string[] }
export interface Report { kind: ReportKind; currency: Cur; period_start: string | null; period_end: string; total: Record<string, number>; line_count: number; row_count: number; rows: ReportRow[]; next_cursor: string | null }
export interface JournalDetail { journal: { id: string; source_type: string; source_id: string; posting_kind: string; posting_date: string; currency: Cur }; lines: LedgerLine[]; total: { debit: number; credit: number }; source: { source_type: string; available: boolean } }
export interface Checklist { period: string; version: number; locked: boolean; issue_count: number; draft_journal_count: number; ready: boolean; can_close: boolean; can_reopen: boolean }
// QA المحاسب 5 ديسمبر: قراءة الحالة والعدّادات بالصلاحية (billing.read + billing.recordPayment + billing.periodClose)، والإقفال والفتح لسه للمالك (canChangePeriodLock).
export const canReadLedgerReports = (me: Me) => permissionScope(me, 'billing.read') === 'all' && permissionScope(me, 'billing.recordPayment') === 'all';
export const canChangePeriodLock = (me: Me) => me.user.role === 'owner' && canReadLedgerReports(me);
const bad = () => new HttpError(500, 'internal');
const int = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
export async function loadReport(me: Me, p: { kind: ReportKind; currency: Cur; start: string | null; end: string; after: string | null }, signal: AbortSignal): Promise<Report> {
  if (!canReadLedgerReports(me)) throw new HttpError(403, 'forbidden');
  const q = new URLSearchParams({ kind: p.kind, currency: p.currency, period_end: p.end, limit: '50' });
  if (p.kind !== 'balances' && p.start) q.set('period_start', p.start);
  if (p.after) q.set('after', p.after);
  const r = await api<Report>('GET', '/billing/ledger/reports?' + q.toString(), undefined, signal);
  if (!r || !Array.isArray(r.rows) || !int(r.line_count) || !int(r.row_count) || !r.total || r.rows.some((x) => !int(x.debit) || !int(x.credit) || !Array.isArray(x.lines))) throw bad();
  return r;
}
export async function loadJournal(me: Me, id: string, signal: AbortSignal): Promise<JournalDetail> {
  if (!canReadLedgerReports(me)) throw new HttpError(403, 'forbidden');
  const r = await api<JournalDetail>('GET', '/billing/ledger/journals/' + encodeURIComponent(id), undefined, signal);
  if (!r || !r.journal || !Array.isArray(r.lines)) throw bad();
  return r;
}
export async function loadChecklist(me: Me, period: string, signal: AbortSignal): Promise<Checklist> {
  if (!canReadLedgerReports(me)) throw new HttpError(403, 'forbidden');
  const r = await api<Checklist>('GET', '/billing/ledger/periods/' + encodeURIComponent(period) + '/checklist?limit=20', undefined, signal);
  if (!r || typeof r.locked !== 'boolean' || !int(r.version) || !int(r.issue_count)) throw bad();
  return r;
}
export function changeLock(me: Me, c: Checklist, action: 'close' | 'reopen', reason: string) {
  if (!canChangePeriodLock(me)) throw new HttpError(403, 'forbidden');
  return api('POST', '/billing/ledger/periods/' + encodeURIComponent(c.period) + '/lock', action === 'reopen' ? { action, expected_version: c.version, expected_locked: c.locked, reason } : { action, expected_version: c.version, expected_locked: c.locked });
}
