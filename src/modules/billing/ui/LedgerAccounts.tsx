// Financial account catalog screen (master plan M6). Owner only. Accounts are added or switched off, never deleted.
import './billing.css';
import { SearchInput } from '../../../web/search';
import { browserSearchKey } from '../../../shared/search';
import { useState } from 'react';
import { api, errorText, type Me } from '../../../web/api';
import { useResource } from '../../../web/useResource';
import { Result, Table } from './parts';
import { canChangePeriodLock, canReadLedgerReports } from './ledger-reports-client';

/** أسماء الحسابات عربي (دفعة التعريب، بند ٢). الحساب المعروف بيتعرض باسمه العربي؛ وغير المعروف باسمه المخزّن، وممنوع الكود النصي. */

export interface AccountRow { account_id: string; code: string; number?: string | null; label: string; account_type: string; active: boolean; is_cash_type?: boolean; updated_at: string }
export const TYPES: Record<string, string> = { asset: 'أصل (نقدي، بنك، محفظة)', liability: 'التزام', equity: 'حقوق ملكية', revenue: 'إيراد', contra_revenue: 'خصم من الإيراد', expense: 'مصروف' };
export const validCode = (v: string) => /^[a-z0-9_]{1,64}$/.test(v);

export function LedgerAccounts({ me }: { me: Me }) {
  // قرار 5 ديسمبر 2026 (تصويت 4-0): القراءة للمالك والمحاسب، والإضافة/الإيقاف للمالك بس — الزراير بتختفي مع سطر بيقول صاحبها.
  // نفس قاعدة الصفحة في access.ts بالظبط: المالك والمحاسب بس، عشان مفيش شاشة بتفتح من غير بوابتها.
  if (!(me.user.role === 'owner' || me.user.role === 'accountant') || !canReadLedgerReports(me)) return <p role="alert">الصفحة مش متاحة لحسابك.</p>;
  const owner = canChangePeriodLock(me);
  const [code, setCode] = useState(''), [num, setNum] = useState(''), [name, setName] = useState(''), [type, setType] = useState('asset'), [cashType, setCashType] = useState(false), [busy, setBusy] = useState(false), [q, setQ] = useState(''), [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const { resource, reload } = useResource('ledger-accounts:' + me.user.id, (s) => api<{ accounts: AccountRow[] }>('GET', '/billing/ledger/accounts', undefined, s));
  async function run(op: () => Promise<unknown>, ok: string) {
    setBusy(true); setNotice(null);
    try { await op(); setNotice({ ok: true, text: ok }); } catch (e) { setNotice({ ok: false, text: errorText(e) }); } finally { setBusy(false); reload(); }
  }
  const create = () => run(async () => { await api('POST', '/billing/ledger/accounts', { code, number: num, label: name.trim(), account_type: type, active: true, ...(type === 'asset' && cashType ? { is_cash_type: true } : {}) }); setCode(''); setNum(''); setName(''); setCashType(false); }, 'الحساب اتضاف.');
  const toggle = (a: AccountRow) => run(() => api('POST', '/billing/ledger/accounts/' + encodeURIComponent(a.account_id), { label: a.label, active: !a.active, expected_updated_at: a.updated_at }), a.active ? 'الحساب اتوقف.' : 'الحساب اشتغل.');
  // بند ٦: المسافة بتتشال من الواجهة، والخادم بيرفض أي رقم مش ٤ أرقام إنجليزي بالظبط (من غير trim صامت).
  const numOk = /^[0-9]{4}$/.test(num);
  const canAdd = validCode(code) && numOk && name.trim().length > 0 && name.trim().length <= 120;
  // بند ٧: لما الزر مقفول، سطر صغير بيقول السبب.
  const why = !validCode(code) ? 'الكود الداخلي لازم حروف إنجليزي صغيرة وأرقام و_ بس.'
    : !numOk ? 'الرقم لازم ٤ أرقام إنجليزي بالظبط.'
    : name.trim().length === 0 ? 'الاسم مطلوب.'
    : name.trim().length > 120 ? 'الاسم أطول من ١٢٠ حرف.' : '';
  return <section className="billing-screen">
    <div className="screen-heading"><div><h2>شجرة الحسابات</h2><p className="billing-intro">الحسابات اللي الفلوس بتتحرك فيها (نقدية، بنك، بوابة دفع، محافظ). مفيش حذف: الحساب بيتوقف بس، وحركاته القديمة تفضل. الإضافة والإيقاف للمالك بس.</p></div></div>
    {notice && <p role={notice.ok ? 'status' : 'alert'} className="billing-notice">{notice.text}</p>}
    <section className="billing-panel" aria-label="الحسابات">
      <div className="billing-search"><SearchInput label="بحث بالرقم أو الاسم" value={q} onChange={setQ} placeholder="1040 أو مدينو الرسوم" /></div>
      <Result resource={resource} reload={reload}>{(r) => { const needle = browserSearchKey(q); const rows = needle === '' ? r.accounts : r.accounts.filter((a) => browserSearchKey((a.number ?? '') + ' ' + (a.label ?? '')).includes(needle)); return <Table label="شجرة الحسابات">
        <thead><tr><th scope="col">الرقم</th><th scope="col">الاسم</th><th scope="col">النوع</th><th scope="col">الحالة</th><th scope="col" /></tr></thead>
        <tbody>{rows.map((a) => <tr key={a.account_id}><td dir="ltr">{a.number ?? 'مش متاح'}</td><td>{a.label && a.label.trim() ? a.label : 'مش متاح'}</td><td>{TYPES[a.account_type] ?? 'نوع آخر'}{a.is_cash_type ? ' (حساب نقدي)' : ''}</td><td>{a.active ? 'نشط' : 'مش نشط'}</td><td>{owner ? <button type="button" className="billing-secondary" disabled={busy} onClick={() => void toggle(a)}>{a.active ? 'إيقاف' : 'تشغيل'}</button> : null}</td></tr>)}</tbody>
      </Table>; }}</Result>
    </section>
    {!owner && <p className="hint" role="note">إضافة حساب أو إيقافه للمالك بس.</p>}
    {owner && <section className="billing-panel" aria-label="إضافة حساب">
      <h3>إضافة حساب</h3>
      <div className="billing-fields">
        <label>الرقم المحاسبي (٤ أرقام إنجليزي، فريد)<input dir="ltr" inputMode="numeric" value={num} onChange={(e) => setNum(e.target.value.replace(/\s+/g, ''))} placeholder="1110" /></label>
        <label>الكود الداخلي (حروف إنجليزي صغيرة وأرقام و_)<input dir="ltr" value={code} onChange={(e) => setCode(e.target.value)} placeholder="vodafone_cash" /></label>
        <label>الاسم<input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></label>
        <label>النوع<select value={type} onChange={(e) => setType(e.target.value)}>{Object.keys(TYPES).map((k) => <option key={k} value={k}>{TYPES[k]}</option>)}</select></label>
        {type === 'asset' && <label className="billing-check"><input type="checkbox" checked={cashType} onChange={(e) => setCashType(e.target.checked)} />حساب نقدي (بيستقبل ويدفع فلوس: نقدية، بنك، بوابة، محفظة)</label>}
      </div>
      {code !== '' && !validCode(code) && <p role="alert" className="billing-notice">الكود حروف إنجليزي صغيرة وأرقام و_ بس.</p>}
      {why !== '' && <p className="hint" role="status">الزر مقفول: {why}</p>}
      <button type="button" disabled={busy || !canAdd} onClick={() => void create()}>إضافة</button>
    </section>}
  </section>;
}
