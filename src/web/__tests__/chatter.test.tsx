/// <reference types="vite/client" />
// الشاتر الموحد (قرار الأغلبية 5 ديسمبر 2026): عمود يمين فوق 1400px وتحت الفورم تحت كده، ومعه composer
// بيتكلم في نفس مسار الشاتر — تعليق عام (message) وملاحظة داخلية (note). الاختبار ده بيثبت السلوك
// (القراءة والكتابة بالنوع الصح) والقاعدة البصرية (البريك بوينت + ترتيب العمود في RTL).
import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Me } from '../api';
import { ROLE_GRANTS } from '../../contracts/permissions';
import { Chatter } from '../../modules/chatter/ui/Chatter';

const me = (): Me => ({ user: { id: 'fictional-owner', name: 'اسم تجريبي', username: 'fake', role: 'owner', totp_enabled: true, mfa_required: false }, permissions: Object.keys(ROLE_GRANTS.owner) });
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

let host: HTMLDivElement, root: Root;
const calls: { url: string; method: string; body: unknown }[] = [];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (method === 'GET') return json({ rows: [
      { id: 'm1', kind: 'message', body: 'تعليق قديم على الفاتورة', author: 'user:u1', author_name: 'منى', created_at: '2026-12-04T09:00:00.000Z', meta: null },
      { id: 's1', kind: 'system', body: 'الفاتورة اتصدرت', author: 'system', author_name: null, created_at: '2026-12-03T09:00:00.000Z', meta: null },
    ], next: null });
    return json({ id: 'new1', kind: (body as { kind: string }).kind, body: (body as { body: string }).body, author: 'user:fictional-owner', author_name: null, created_at: '2026-12-05T10:00:00.000Z', meta: null }, 201);
  }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const render = async (node: React.ReactNode) => { await act(async () => root.render(node)); await act(async () => {}); };
const type = async (value: string) => {
  const area = host.querySelector('textarea')!;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => { setter.call(area, value); area.dispatchEvent(new window.Event('input', { bubbles: true })); });
};
const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click(); }); };
const btnByText = (text: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === text)!;

it('بيعرض الخط الزمني من مسار الشاتر', async () => {
  await render(<Chatter me={me()} entityType="invoice" entityId="inv-1" />);
  expect(host.textContent).toContain('تعليق قديم على الفاتورة');
  expect(host.textContent).toContain('منى');
  expect(host.textContent).toContain('الفاتورة اتصدرت');
  expect(calls[0]!.url).toBe('/api/chatter/invoice/inv-1');
});

it('التعليق العام بيتبعت بنوع message والملاحظة الداخلية بنوع note', async () => {
  await render(<Chatter me={me()} entityType="invoice" entityId="inv-1" />);
  await type('سؤال للأسرة عن الدفعة');
  await click(btnByText('إرسال التعليق'));
  const post = calls.find(c => c.method === 'POST')!;
  expect(post.url).toBe('/api/chatter/invoice/inv-1');
  expect(post.body).toEqual({ kind: 'message', body: 'سؤال للأسرة عن الدفعة' });
  expect(host.textContent).toContain('التعليق اتحفظ.');

  await click(btnByText('ملاحظة داخلية'));
  await type('العميل وعد بالدفع الأسبوع الجاي');
  await click(btnByText('إضافة الملاحظة'));
  const posts = calls.filter(c => c.method === 'POST');
  expect(posts.at(-1)!.body).toEqual({ kind: 'note', body: 'العميل وعد بالدفع الأسبوع الجاي' });
  expect(host.textContent).toContain('الملاحظة اتضافت.');
});

it('مابيبعتش نص فاضي، وبيرجع رسالة مفهومة لو الكتابة اترفضت', async () => {
  let posts = 0;
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if ((init?.method ?? 'GET').toUpperCase() === 'GET') return json({ rows: [], next: null });
    posts += 1;
    return json({ error: { code: 'forbidden', message: 'x' } }, 403);
  }));
  await render(<Chatter me={me()} entityType="invoice" entityId="inv-1" />);
  expect(btnByText('إرسال التعليق').disabled).toBe(true);
  await click(btnByText('إرسال التعليق'));
  expect(posts).toBe(0); // زرار معطّل: مفيش نص يتبعت
  await type('تعليق');
  await click(btnByText('إرسال التعليق'));
  expect(posts).toBe(1);
  expect(host.querySelector('[role="status"]')?.textContent ?? '').not.toBe('');
});

// القاعدة البصرية: فوق 1400px الشاتر عمود على اليمين (أول مسار جريد في RTL)، وتحت كده تحت الفورم
const css = readFileSync(new NodeURL('../styles.css', import.meta.url), 'utf8');
it('الشاتر عمود يمين فوق 1400px وتحت الفورم تحت كده', () => {
  expect(css).toMatch(/@media \(min-width: 1401px\) \{[\s\S]*?\.invoice-doc-layout \{ display: grid; grid-template-columns: 360px minmax\(0, 1fr\)/);
  expect(css).toMatch(/@media \(min-width: 1401px\) \{[\s\S]*?\.invoice-doc-layout > \.invoice-chatter-col \{ grid-column: 1; grid-row: 1/);
  // تحت البريك بوينت: بلوك واحد والشاتر بيجي بعد الفورم
  expect(css).toMatch(/\.invoice-doc-layout \{ display: block; \}/);
  expect(css).toMatch(/\.invoice-doc-layout > \.invoice-chatter-col \{ margin-block-start: 1rem; \}/);
});

it('صفحة الفاتورة ومحرر المسودة الاتنين بيركّبوا عمود الشاتر', () => {
  const page = readFileSync(new NodeURL('../../modules/billing/ui/invoice/InvoicePageScreen.tsx', import.meta.url), 'utf8');
  const editor = readFileSync(new NodeURL('../../modules/billing/ui/invoice/IssueInvoice.tsx', import.meta.url), 'utf8');
  expect(page).toContain('invoice-chatter-col');
  expect(page).toMatch(/entityType=\{isDraft \? 'invoice_draft' : 'invoice'\}/);
  expect(editor).toContain('invoice-chatter-col');
  expect(editor).toMatch(/entityType="invoice_draft"/);
  // الفورم قبل الشاتر في الـDOM في الحالتين (الترتيب البصري بيتحكم فيه الجريد مش الـDOM)
  expect(page.indexOf('invoice-main-col')).toBeLessThan(page.indexOf('invoice-chatter-col'));
  expect(editor.indexOf('invoice-main-col')).toBeLessThan(editor.indexOf('invoice-chatter-col'));
});
