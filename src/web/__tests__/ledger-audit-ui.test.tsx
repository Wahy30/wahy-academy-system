// Audit view (master plan M25): owner only, readable Arabic lines for source switches, month lock/reopen with reason.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me, Role } from '../api';
import { canOpenPage } from '../access';
import { LedgerAudit, describeEvent, actorDisplayName, type AuditEvent } from '../../modules/billing/ui/LedgerAudit';
const me = (role: Role): Me => ({ user: { id: 'fictional-' + role, name: 'تجريبي', username: 'fake', role, totp_enabled: true, mfa_required: true }, permissions: ['billing.read', 'billing.recordPayment', 'account.self'] });
const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
const ev = (o: Partial<AuditEvent>): AuditEvent => ({ id: 'e1', at: '2026-12-01T10:00:00.000Z', actor: 'user:u_owner', actor_name: 'مالك تجريبي', entity: 'financial_source_types', action: 'update', source_code: 'expense', account_code: null, before: { active: 0 }, after: { active: 1 }, ...o });
describe('ledger audit screen', () => {
  let host: HTMLDivElement, root: Root;
  beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  it('describes each kind of event with the Dot round-56 templates, and only the owner opens the page', () => {
    const LRI = '\u2066', PDI = '\u2069';
    // مقترح دوت (رِلي المنسق 3:01 م): الاسم وقت الحدث من لقطة الحدث فقط؛ تغيير حالة المصدر مش بيحفظ الاسم ← الكود مرة واحدة مع «الاسم وقت الحدث غير مسجّل»
    // الاسم وقت الحدث ناقص ← اسم القاموس العربي للنوع + العبارة، ومفيش كود خام (رِلي المنسق 7:22 م)
    expect(describeEvent(ev({}))).toBe('مصدر ترحيل المصروفات: الاسم وقت الحدث مش مسجّل: الحالة اتغيّرت من مقفول إلى نشط.');
    expect(describeEvent(ev({ action: 'create', before: null, after: { code: 'expense', active: 0 } }))).toBe('مصدر ترحيل المصروفات: الاسم وقت الحدث مش مسجّل: اتسجّل كمصدر مقفول.');
    expect(describeEvent(ev({ before: null, after: { active: 1 } }))).toBe('مصدر ترحيل المصروفات: الاسم وقت الحدث مش مسجّل: الحالة بعد التغيير: نشط. الحالة السابقة مش متاحة.');
    expect(describeEvent(ev({ source_code: 'fx_conversion', before: { active: 0 }, after: { active: 1 } }))).toBe('مصدر تحويل عملة: الاسم وقت الحدث مش مسجّل: الحالة اتغيّرت من مقفول إلى نشط.');
    expect(describeEvent(ev({ entity: 'period_lock_actions', action: 'reopen', source_code: null, before: { period: '2026-11' }, after: { period: '2026-11', reason: 'تصحيح' } }))).toBe('اتفتح شهر نوفمبر 2026 للترحيل من جديد. السبب: تصحيح.');
    expect(describeEvent(ev({ entity: 'period_lock_actions', action: 'close', source_code: null, after: { period: '2026-11' } }))).toBe('اتقفل شهر نوفمبر 2026 للترحيل.');
    expect(describeEvent(ev({ entity: 'ledger_accounts', action: 'create', source_code: null, account_code: 'bank', before: null, after: { code: 'bank', label: 'البنك الأهلي', account_type: 'asset', active: 1, is_cash_type: 1 } }))).toBe('حساب البنك الأهلي: اتضاف كحساب أصل (نقدي، بنك، محفظة)، نقدي، حالته نشط.');
    expect(describeEvent(ev({ entity: 'ledger_accounts', action: 'update', source_code: null, account_code: 'bank', before: { label: 'البنك', active: 1 }, after: { label: 'البنك الأهلي', active: 0 } }))).toBe('حساب البنك: الاسم اتغيّر من «البنك» إلى «البنك الأهلي». الحالة اتغيّرت من نشط إلى مش نشط.');
    expect(describeEvent(ev({ entity: 'ledger_accounts', action: 'update', source_code: null, account_code: 'bank', before: { label: 'البنك', active: 1 }, after: { label: 'البنك', active: 0 } }))).toBe('حساب البنك: الحالة اتغيّرت من نشط إلى مش نشط.');
    // أحداث الفاتورة (رِلي المنسق 7:13 م): المرجع المخزن معزول، النص الحر للسبب أولًا ثم تسمية الكود العربية، ومن غير مرجع «المرجع وقت الحدث غير مسجّل»
    expect(describeEvent(ev({ entity: 'invoices', action: 'void', source_code: null, reference: 'INV-AG6BRHYA', after: { status: 'void', reason_code: 'correction', reason_text: 'اتسجلت بالغلط' } }))).toBe(`فاتورة ${LRI}INV-AG6BRHYA${PDI}: اتلغت. السبب: اتسجلت بالغلط.`);
    expect(describeEvent(ev({ entity: 'invoices', action: 'return_to_draft', source_code: null, reference: 'INV-AG6BRHYA', after: { status: 'void', reason_code: 'duplicate' } }))).toBe(`فاتورة ${LRI}INV-AG6BRHYA${PDI}: رجعت لمسودة. السبب: فاتورة مكررة.`);
    // QA 5 ديسمبر: السبب المكتوب بيد الموظف بيظهر زي ما هو، مش «سبب تاني».
    expect(describeEvent(ev({ entity: 'invoices', action: 'return_to_draft', source_code: null, reference: 'INV-AG6BRHYA', after: { status: 'void', reason_code: 'other', reason_text: 'الأسرة طلبت تصحيح المبلغ' } }))).toBe(`فاتورة ${LRI}INV-AG6BRHYA${PDI}: رجعت لمسودة. السبب: الأسرة طلبت تصحيح المبلغ.`);
    expect(describeEvent(ev({ entity: 'invoices', action: 'reissue', source_code: null, reference: 'INV-AG6BRHYA', after: { draft_id: 'd1', reference: 'INV-AG6BRHYA', reason_code: 'correction' } }))).toBe(`فاتورة ${LRI}INV-AG6BRHYA${PDI}: اتعملت مسودة بديلة برقم جديد، والأصل محفوظ برقمه كمرجع للنسخة الملغاة. السبب: تصحيح.`);
    // المرجع وقت الحدث (after.reference) مقدّم على الحالي — لو اتسجّل جوه الحدث هو اللي بيتقال
    expect(describeEvent(ev({ entity: 'invoices', action: 'reissue', source_code: null, reference: 'INV-NEWREF01', after: { draft_id: 'd1', reference: 'INV-AG6BRHYA' } }))).toBe(`فاتورة ${LRI}INV-AG6BRHYA${PDI}: اتعملت مسودة بديلة برقم جديد، والأصل محفوظ برقمه كمرجع للنسخة الملغاة.`);
    expect(describeEvent(ev({ entity: 'invoices', action: 'void', source_code: null, reference: null, after: { status: 'void' } }))).toBe('فاتورة المرجع وقت الحدث مش مسجّل: اتلغت.');
    expect(describeEvent(ev({ entity: 'invoices', action: 'payment_reversal', source_code: null, reference: 'INV-AG6BRHYA', before: { status: 'paid' }, after: { status: 'open' } }))).toBe(`فاتورة ${LRI}INV-AG6BRHYA${PDI}: اتعكست دفعة. الحالة اتغيّرت من مسددة إلى غير مسددة.`);
    expect(describeEvent(ev({ entity: 'invoices', action: 'credit_note', source_code: null, reference: 'INV-AG6BRHYA', before: { status: 'partial' }, after: { status: 'paid' } }))).toBe(`فاتورة ${LRI}INV-AG6BRHYA${PDI}: اتعمل إشعار دائن. الحالة اتغيّرت من مسددة جزئيًا إلى مسددة.`);
    expect(describeEvent(ev({ entity: 'invoices', action: 'create', source_code: null, reference: 'INV-AG6BRHYA', after: { status: 'open' } }))).toBe(`فاتورة ${LRI}INV-AG6BRHYA${PDI}: اتصدرت.`);
    // عمود «مين»: اسم أو «النظام» أو «مستخدم مش معروف» — معرّف خام ممنوع
    expect(actorDisplayName(ev({}))).toBe('مالك تجريبي');
    expect(actorDisplayName(ev({ actor_name: null }))).toBe('مستخدم مش معروف');
    expect(actorDisplayName(ev({ actor: 'job:ledger-close', actor_name: null }))).toBe('النظام');
    expect(canOpenPage(me('owner'), 'ledgerAudit')).toBe(true);
    for (const r of ['admin', 'sales', 'teacher'] as const) expect(canOpenPage(me(r), 'ledgerAudit')).toBe(false);
  });
  it('shows nothing and calls nothing for an admin; the owner sees who did it', async () => {
    const fetch = vi.fn(async () => json({ events: [ev({})], next_cursor: null })); vi.stubGlobal('fetch', fetch);
    await act(async () => root.render(<LedgerAudit me={me('admin')} />));
    expect(fetch).not.toHaveBeenCalled(); expect(host.querySelector('table')).toBeNull();
    act(() => root.unmount()); root = createRoot(host);
    await act(async () => root.render(<LedgerAudit me={me('owner')} />));
    expect(host.textContent).toContain('مالك تجريبي'); expect(host.textContent).toContain('الحالة اتغيّرت من مقفول إلى نشط');
  });
});

// P10 (QA 5 ديسمبر): أحداث المسودة (حفظ/إلغاء) لازم تظهر في سجل التغييرات بوصف عربي.
it('سجل التغييرات بيوصف أحداث المسودات', () => {
  expect(describeEvent(ev({ entity: 'invoice_drafts', action: 'create', source_code: null }))).toBe('مسودة فاتورة: اتحفظت.');
  expect(describeEvent(ev({ entity: 'invoice_draft_history', action: 'cancelled', source_code: null }))).toBe('مسودة فاتورة: اتلغت.');
  expect(describeEvent(ev({ entity: 'invoice_draft_history', action: 'superseded', source_code: null }))).toBe('مسودة فاتورة: اتبدلت بنسخة أحدث.');
});
