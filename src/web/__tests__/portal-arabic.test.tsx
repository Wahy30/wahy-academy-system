// Parent portal: English by default from the first visit (قرار أحمد ٥:٣٧ م); the user's own stored choice (Arabic or English) always wins. A visible language switch remembered in localStorage, names and numbers isolated so mixed Arabic/English lines keep their order, readable brand text.
import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { Portal, Unsubscribe } from '../PublicPages';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });
const view = {
  parent_first_name: 'QA-مريم', timezone: 'Africa/Cairo', children: [{ first_name: 'QA-خديجة' }],
  lessons: [{ starts_at: '2026-12-03T08:00:00.000Z', duration_min: 45, child: 'QA-خديجة', teacher: 'يوسف' }],
  invoices: [{ period_start: '2026-12-03', period_end: '2027-01-03', due_date: '2026-12-10', currency: 'USD', total: 6000, balance: 6000, pay_url: null }],
  reports: [],
};
const mount = async (navLang = 'en-US') => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(view), { status: 200 })));
  vi.stubGlobal('location', { ...window.location, pathname: '/portal', search: '', hostname: 'staging.wahyacademy.online' });
  vi.stubGlobal('navigator', { ...window.navigator, language: navLang });
  const el = document.createElement('div'); document.body.append(el); const root = createRoot(el);
  await act(async () => root.render(<Portal />));
  return { el, root, main: el.querySelector('main')! };
};
const switchBtn = (el: HTMLElement) => Array.from(el.querySelectorAll('button')).find((b) => b.getAttribute('data-lang-switch') !== null)!;
it('defaults to English LTR; the switch gives Arabic RTL with no English UI text', async () => {
  const { el, root, main } = await mount('en-US');
  expect(main.getAttribute('dir')).toBe('ltr'); expect(main.getAttribute('lang')).toBe('en'); // الافتراضي إنجليزي (قرار أحمد ٥:٣٧ م)
  const text = main.textContent ?? '';
  for (const w of ['Upcoming lessons', 'Invoices', 'Progress reports', 'No reports yet', 'Sign out', 'remaining', 'Total', 'Settled or credited', 'min']) expect(text).toContain(w);
  expect(text).toContain('3 December 2026');
  expect(text).toContain('10 December 2026');
  expect(text).toContain('Thursday 3 December, 10:00 AM'); // الحصص من غير فواصل زايدة
  expect(text).not.toContain('2026-12-03'); // مفيش تاريخ ISO خام
  for (const w of ['الحصص الجاية', 'الفواتير', 'تسجيل الخروج', 'دقيقة']) expect(text).not.toContain(w);
  expect(switchBtn(el).textContent).toBe('العربية');
  await act(async () => switchBtn(el).click());
  expect(main.getAttribute('dir')).toBe('rtl'); expect(main.getAttribute('lang')).toBe('ar');
  expect(main.textContent).toContain('الحصص الجاية');
  await act(async () => root.unmount()); el.remove();
});
it('defaults to English LTR for any browser, and a stored choice always wins either way', async () => {
  const a = await mount('ar-EG');
  expect(a.main.getAttribute('dir')).toBe('ltr'); expect(a.main.getAttribute('lang')).toBe('en');
  expect(a.main.textContent).toContain('Upcoming lessons');
  expect(switchBtn(a.el).textContent).toBe('العربية');
  await act(async () => a.root.unmount()); a.el.remove();
  localStorage.clear();
  const fr = await mount('fr-FR'); // أي لغة متصفح ← إنجليزي من أول زيارة
  expect(fr.main.getAttribute('lang')).toBe('en');
  await act(async () => fr.root.unmount()); fr.el.remove();
  localStorage.setItem('wahy_portal_lang', 'en'); // اختيار المستخدم الإنجليزي محفوظ ويكسب على المتصفح العربي
  const b = await mount('ar-EG');
  expect(b.main.getAttribute('lang')).toBe('en');
  expect(b.main.textContent).toContain('Upcoming lessons');
  await act(async () => b.root.unmount()); b.el.remove();
});
it('the switch flips to Arabic RTL, remembers the choice, and flips back', async () => {
  const a = await mount(); // الافتراضي إنجليزي
  expect(a.el.querySelector('main')!.getAttribute('dir')).toBe('ltr');
  expect(a.el.textContent).toContain('3 December 2026');
  await act(async () => switchBtn(a.el).click());
  expect(a.el.querySelector('main')!.getAttribute('dir')).toBe('rtl');
  expect(localStorage.getItem('wahy_portal_lang')).toBe('ar');
  expect(switchBtn(a.el).textContent).toBe('English');
  // تواريخ الفواتير في البوابة بنفس الشكل الطويل — عربي مع العربي وإنجليزي مع الإنجليزي
  expect(a.el.textContent).toContain('3 ديسمبر 2026');
  expect(a.el.textContent).toContain('10 ديسمبر 2026');
  await act(async () => a.root.unmount()); a.el.remove();
  const b = await mount(); // a fresh visit remembers the user's Arabic choice
  expect(b.main.getAttribute('lang')).toBe('ar');
  await act(async () => switchBtn(b.el).click());
  expect(b.el.querySelector('main')!.getAttribute('dir')).toBe('ltr'); expect(localStorage.getItem('wahy_portal_lang')).toBe('en');
  await act(async () => b.root.unmount()); b.el.remove();
});
it('a partly settled invoice (family credit / credit note) shows «اللي اتدفع» as total minus remaining', async () => {
  const settled = { ...view, invoices: [{ period_start: '2026-12-03', period_end: '2027-01-03', due_date: '2026-12-10', currency: 'USD', total: 6000, balance: 2400, pay_url: null }] };
  localStorage.setItem('wahy_portal_lang', 'ar');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(settled), { status: 200 })));
  vi.stubGlobal('location', { ...window.location, pathname: '/portal', search: '', hostname: 'staging.wahyacademy.online' });
  const el = document.createElement('div'); document.body.append(el); const root = createRoot(el);
  await act(async () => root.render(<Portal />));
  const text = el.textContent ?? '';
  expect(text).toContain('اللي اتدفع'); expect(text).not.toContain('المدفوع ');
  expect(text).toContain('36.00 USD'); // 60.00 - 24.00: كاش + رصيد + إشعار دائن مع بعض
  expect(text).toContain('24.00 USD');
  await act(async () => root.unmount()); el.remove();
});
it('renders Arabic RTL with isolated names and no English UI text', async () => {
  localStorage.setItem('wahy_portal_lang', 'ar');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(view), { status: 200 })));
  vi.stubGlobal('location', { ...window.location, pathname: '/portal', search: '', hostname: 'staging.wahyacademy.online' });
  const el = document.createElement('div'); document.body.append(el); const root = createRoot(el);
  await act(async () => root.render(<Portal />));
  const main = el.querySelector('main')!;
  expect(main.getAttribute('dir')).toBe('rtl'); expect(main.getAttribute('lang')).toBe('ar');
  const text = main.textContent ?? '';
  for (const w of ['السلام عليكم يا', 'الحصص الجاية', 'الفواتير', 'تقارير التقدم', 'لسه مفيش تقارير', 'تسجيل الخروج', 'قيمة الفاتورة', 'اللي اتدفع', 'المتبقي', 'دقيقة']) expect(text).toContain(w);
  for (const w of ['Upcoming', 'Invoices', 'Progress reports', 'Sign out', 'remaining', ' min', 'No reports']) expect(text).not.toContain(w);
  expect(text).toContain('الخميس 3 ديسمبر، 10:00 ص'); // حصة الخميس 10:00 ص بتوقيت القاهرة
  expect(text).not.toContain('الخميس،');
  expect(text).toContain('60.00 USD'); // الفلوس من moneyText: أرقام لاتينية + كود ISO
  expect(text).not.toContain('$');
  const kids = Array.from(main.querySelectorAll('section')).find((x) => x.querySelector('h2')?.textContent === 'الأولاد');
  expect(kids?.textContent).toContain('QA-خديجة');
  const li = main.querySelectorAll('section ul li')[1]!;
  const isolated = Array.from(li.querySelectorAll('bdi')).map((b) => b.textContent);
  expect(isolated).toEqual(expect.arrayContaining(['QA-خديجة', 'يوسف', '45']));
  await act(async () => root.unmount()); el.remove();
});
it('the unsubscribe page is Arabic by default with matching html lang, an English switch, and Arabic bad-link text', async () => {
  document.documentElement.setAttribute('lang', 'en'); document.documentElement.setAttribute('dir', 'ltr');
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  vi.stubGlobal('location', { ...window.location, pathname: '/unsubscribe', search: '?t=abc', hostname: 'staging.wahyacademy.online' });
  vi.stubGlobal('navigator', { ...window.navigator, language: 'ar-EG' });
  const el = document.createElement('div'); document.body.append(el); const root = createRoot(el);
  await act(async () => root.render(<Unsubscribe />));
  const main = el.querySelector('main')!;
  expect(main.getAttribute('dir')).toBe('rtl'); expect(main.getAttribute('lang')).toBe('ar');
  expect(document.documentElement.getAttribute('lang')).toBe('ar'); // html lang مطابق للنص
  expect(main.textContent).toContain('مش عايز تستلم رسايل متابعة من أكاديمية وحي؟');
  expect(main.textContent).toContain('إلغاء الاشتراك');
  await act(async () => switchBtn(el).click());
  expect(el.querySelector('main')!.getAttribute('lang')).toBe('en');
  expect(document.documentElement.getAttribute('lang')).toBe('en');
  expect(el.textContent).toContain('Stop follow-up emails from Wahy Academy?');
  await act(async () => root.unmount()); el.remove();
  expect(document.documentElement.getAttribute('lang')).toBe('en'); // رجع زي ما كان بعد المغادرة
  vi.unstubAllGlobals(); localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  vi.stubGlobal('location', { ...window.location, pathname: '/unsubscribe', search: '', hostname: 'staging.wahyacademy.online' });
  vi.stubGlobal('navigator', { ...window.navigator, language: 'ar-EG' });
  const el2 = document.createElement('div'); document.body.append(el2); const root2 = createRoot(el2);
  await act(async () => root2.render(<Unsubscribe />));
  expect(el2.textContent).toContain('الرابط ده مش شغّال. ردّ على أي إيميل مننا وهنلغي اشتراكك بإيدينا.');
  await act(async () => root2.unmount()); el2.remove();
});
it('brand text is not white on the light public page', () => {
  const css = readFileSync(new NodeURL('../styles.css', import.meta.url), 'utf8');
  expect(css).toMatch(/\.public-page \.sidebar-brand strong\s*\{\s*color:\s*var\(--brand\)/);
});
it('document html lang/dir follow the portal language and are restored on leaving the portal', async () => {
  document.documentElement.setAttribute('lang', 'en'); document.documentElement.setAttribute('dir', 'ltr');
  const a = await mount();
  expect(document.documentElement.getAttribute('lang')).toBe('en'); expect(document.documentElement.getAttribute('dir')).toBe('ltr'); // الافتراضي إنجليزي
  await act(async () => switchBtn(a.el).click());
  expect(document.documentElement.getAttribute('lang')).toBe('ar'); expect(document.documentElement.getAttribute('dir')).toBe('rtl');
  await act(async () => a.root.unmount()); a.el.remove();
  expect(document.documentElement.getAttribute('lang')).toBe('en'); expect(document.documentElement.getAttribute('dir')).toBe('ltr');
});
it('Dot 18: the invoice period shows the last service day, same as the invoice image (not the stored end date)', async () => {
  localStorage.setItem('wahy_portal_lang', 'ar');
  const { el, root, main } = await mount();
  expect(main.textContent).toContain('2 يناير 2027'); // 3 Jan نهاية مخزنة ← آخر يوم خدمة 2 Jan (الافتراضي عربي)
  expect(main.textContent).not.toContain('3 يناير 2027');
  await act(async () => switchBtn(el).click());
  expect(el.textContent).toContain('2 January 2027');
  expect(el.textContent).not.toContain('3 January 2027');
  await act(async () => root.unmount()); el.remove();
});

// قرار أحمد ٥:٣٧ م: رسائل صريحة (تم الإرسال / غير مسجل / حد المحاولات) بالإنجليزي افتراضيًا، وزر عربي،
// وزر رجوع وزر إعادة إرسال بعد انتظار.
async function askWith(reply: unknown, status = 200) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('/api/portal/login')
    ? new Response(JSON.stringify(reply), { status })
    : new Response('{}', { status: 401 })));
  vi.stubGlobal('location', { ...window.location, pathname: '/portal', search: '', hostname: 'staging.wahyacademy.online' });
  const el = document.createElement('div'); document.body.append(el); const root = createRoot(el);
  await act(async () => root.render(<Portal />));
  await act(async () => {}); await act(async () => {}); // boot بيحسم حالة الدخول الأول
  const input = el.querySelector('input[type="email"]') as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => { setter.call(input, 'parent@example.test'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { (el.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  await act(async () => {});
  return { el, root };
}
it('sign-in page says exactly what happened, in English by default, inline under the field and never on a dead screen', async () => {
  const sent = await askWith({ status: 'sent' });
  expect(sent.el.textContent).toContain('We received your request. Check your inbox and the spam folder.');
  expect(sent.el.textContent).not.toContain('If this email is registered');
  const resend = Array.from(sent.el.querySelectorAll('button')).find((b) => (b.textContent ?? '').startsWith('Send the link again')) as HTMLButtonElement;
  expect(resend.disabled).toBe(true); // انتظار قبل إعادة الإرسال
  // قرار أحمد 4 Dec 2026: مفيش صفحة تانية ولا زرار رجوع — الرسالة جوه نفس الشاشة تحت الخانة.
  expect(sent.el.querySelector('input[type="email"]')).not.toBeNull();
  expect(Array.from(sent.el.querySelectorAll('button')).some((b) => b.textContent === 'Back')).toBe(false);
  await act(async () => sent.root.unmount()); sent.el.remove();

  // «غير مسجل»: رسالة تحت الخانة + مفيش إعادة إرسال، والخانة موجودة يصلّح فيها.
  const unknown = await askWith({ status: 'unregistered' });
  expect(unknown.el.textContent).toContain('This email is not registered with us');
  expect(unknown.el.querySelector('[role="alert"]')?.textContent).toContain('This email is not registered with us');
  expect(unknown.el.querySelector('input[type="email"]')).not.toBeNull();
  const unknownButtons = Array.from(unknown.el.querySelectorAll('button')).map((b) => b.textContent ?? '');
  expect(unknownButtons.some((x) => x.startsWith('Send the link again'))).toBe(false);
  expect(unknownButtons).not.toContain('Back');
  await act(async () => unknown.root.unmount()); unknown.el.remove();

  const limited = await askWith({ status: 'limited', retry_after_seconds: 900 }, 429);
  expect(limited.el.textContent).toContain('Too many attempts');
  expect(limited.el.querySelector('[role="alert"]')?.textContent).toContain('Too many attempts');
  const limitedButtons = Array.from(limited.el.querySelectorAll('button')).map((b) => b.textContent ?? '');
  expect(limitedButtons.some((x) => x.startsWith('Send the link again'))).toBe(false);
  expect(limitedButtons).not.toContain('Back');
  expect(limited.el.textContent).toMatch(/Wait 900 s/);
  await act(async () => limited.root.unmount()); limited.el.remove();
});
