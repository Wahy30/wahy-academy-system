import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AcademySettings } from '../../modules/core/ui/AcademySettings';
let host: HTMLDivElement, root: Root; const calls: { method: string; body?: unknown }[] = [];
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host); calls.length = 0; });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const saved = { name: 'أكاديمية', name_en: 'Academy', logo_url: '/logo.png', whatsapp: '', email: '', website: '', address: '', payment_details: '', invoice_notes: '' };
function fake(patchStatus = 200) { vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => { calls.push({ method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined }); return (init?.method === 'PATCH') ? (patchStatus === 200 ? json({ ...saved, email: 'a@b.co' }) : json({ error: { code: 'validation', message: 'x' } }, patchStatus)) : json(saved); })); }
const set = async (el: HTMLInputElement | HTMLTextAreaElement, v: string) => { const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; await act(async () => { Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); }); };
it('owner edits the academy details and saves them with one PATCH', async () => {
  fake(); await act(async () => root.render(<AcademySettings canEdit />));
  const inputs = [...host.querySelectorAll('input')] as HTMLInputElement[]; expect(inputs.filter(i => i.type !== "checkbox" && i.type !== "file")).toHaveLength(7);
  await set(inputs[4]!, 'a@b.co');
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(calls.filter(c => c.method === 'PATCH')).toHaveLength(1); expect((calls.find(c => c.method === 'PATCH')!.body as Record<string, string>).email).toBe('a@b.co');
  expect(host.querySelector('[role=status]')?.textContent).toContain('اتحفظ. الفواتير الجديدة هتقرأ البيانات دي.');
});
it('a bad value names the field in Arabic and sends nothing', async () => {
  fake(); await act(async () => root.render(<AcademySettings canEdit />));
  const inputs = [...host.querySelectorAll('input')] as HTMLInputElement[];
  await set(inputs[2]!, 'www.example.com');
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(calls.filter(c => c.method === 'PATCH')).toHaveLength(0);
  expect(host.querySelector('[role=alert]')?.textContent).toContain('مسار الشعار');
});
it('a server rejection shows a visible reason, and a non-owner sees disabled fields with no save button', async () => {
  fake(400); await act(async () => root.render(<AcademySettings canEdit />));
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(host.querySelector('[role=alert]')?.textContent).toContain('ما اتحفظش. راجع القيم');
  act(() => root.unmount()); root = createRoot(host); fake(); await act(async () => root.render(<AcademySettings canEdit={false} />));
  expect([...host.querySelectorAll('input,textarea')].every(e => (e as HTMLInputElement).disabled)).toBe(true); expect(host.querySelector('button[type=submit]')).toBeNull();
});
