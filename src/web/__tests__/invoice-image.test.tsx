import { expect, it, vi } from 'vitest';
import { buildStoredInvoiceModel, splitIsolate, renderInvoicePng, buildFooter, buildInvoiceImageModel, invoiceFileName, packageLabel, type AcademyInfo } from '../../modules/billing/ui/invoice/invoice-image';
import { settlementLabels } from '../../modules/billing/ui/parts';
import type { Facts, FamilyData } from '../../modules/billing/ui/invoice/types';

const facts = { family_id: 'FAM01ABCDEFGHJKMNPQRSTVWXYZ', period_start: '2026-12-01', period_end: '2027-01-01', due_date: '2026-12-09', currency: 'USD', subtotal: 10000, discount_mode: 'bps', discount_value: 1000, invoice_discount: 1000, discount_total: 1000, total: 9000, cap_bps: 1000,
  lines: [{ subscription_id: 'S1', currency: 'USD', amount: 5000, discount_mode: 'amount', discount_value: 0, line_discount: 0, invoice_discount: 500 }, { subscription_id: 'S2', currency: 'USD', amount: 5000, discount_mode: 'amount', discount_value: 0, line_discount: 0, invoice_discount: 500 }] } as unknown as Facts;
const academy: AcademyInfo = { name: 'أكاديمية تجريبية', name_en: 'Test Academy', logo_url: '/logo.png', whatsapp: '+20 100 000 0000', email: 'a@test.example', website: 'www.test.example', address: '', payment_details: '', invoice_notes: '', logo_has_name: false };
const data: FamilyData = { family: { id: 'FAM01ABCDEFGHJKMNPQRSTVWXYZ', name: 'أسرة محمد' }, limitReached: false, subscriptions: [
  { id: 'S1', childName: 'يوسف', packageName: 'قرآن', currency: 'USD', agreedAmount: 5000, start: '2026-12-01', end: null }, { id: 'S2', childName: 'مريم', packageName: 'عربي', currency: 'USD', agreedAmount: 5000, start: '2026-12-01', end: null }] };

it('builds the image model from stored facts only, with names and no full ids', () => {
  const m = buildInvoiceImageModel(facts, data, '01JABCDEFGHJKMNPQRSTVW1234', { lang: 'ar' });
  expect(m.totals.map(t => t.value)).toEqual(['100.00 USD', '−10.00 USD', '90.00 USD']);
  expect(m.lines.map(l => l.value)).toEqual(['45.00 USD', '45.00 USD']);
  expect(m.lines[0]).toMatchObject({ label: 'يوسف', sub: 'قرآن' });
  expect(JSON.stringify(m)).not.toContain('01JABCDEFGHJKMNPQRSTVW1234');
  expect(m.footer.map(f => f.text)).toEqual(['هذه فاتورة اشتراك وليست إيصال سداد', 'شكرًا لثقتكم']);
});
it('English is the default language; Arabic is the second copy with the same numbers', () => {
  const id = '01JABCDEFGHJKMNPQRSTVW1234', en = buildInvoiceImageModel(facts, data, id, { academy }), ar = buildInvoiceImageModel(facts, data, id, { lang: 'ar', academy });
  expect(en.lang).toBe('en'); expect(en.title).toBe('Subscription Invoice'); expect(en.academy).toBe('Test Academy'); expect(en.period).toBe('1 December 2026 – 31 December 2026');
  expect(ar.title).toBe('فاتورة اشتراك'); expect(ar.academy).toBe('أكاديمية تجريبية'); expect(ar.period).toBe('من \u20661\u2069 ديسمبر \u20662026\u2069 إلى \u206631\u2069 ديسمبر \u20662026\u2069');
  expect(en.totals.map(t => t.value)).toEqual(ar.totals.map(t => t.value)); expect(en.totals.map(t => t.label)).toEqual(['Subtotal', 'Total discounts', 'Invoice total after discount']);
  expect(packageLabel('m30_w2', 'en', {})).toBe('30 min × 2 per week'); expect(packageLabel('x', 'en', {})).toBeUndefined();
  expect(invoiceFileName('INV-STVW1234')).toBe('Wahy_INV-STVW1234-EN.png'); expect(invoiceFileName('INV-STVW1234', 'pdf', 'ar')).toBe('Wahy_INV-STVW1234-AR.pdf');
});
it('footer rows come only from academy settings; empty fields never appear and nothing is hardcoded', () => {
  const rows = buildFooter(academy, 'en');
  expect(rows.filter(r => r.icon).map(r => r.icon)).toEqual(['whatsapp', 'email', 'web']);
  expect(rows.some(r => r.text.includes('+20 100 000 0000'))).toBe(true);
  const bare = buildFooter({ ...academy, whatsapp: '', email: '  ', website: '' }, 'ar');
  expect(bare.filter(r => r.icon)).toEqual([]); expect(bare.map(r => r.text)).toEqual(['هذه فاتورة اشتراك وليست إيصال سداد', 'شكرًا لثقتكم بأكاديمية تجريبية']);
  const full = buildFooter({ ...academy, address: 'Cairo', payment_details: 'Bank X\n\n IBAN 1 ', invoice_notes: 'Pay on time' }, 'en').map(r => r.text);
  expect(full).toEqual(expect.arrayContaining(['Pay on time', 'Cairo']));
  expect(full).not.toContain('Payment details'); expect(full).not.toContain('Bank X'); expect(full).not.toContain('IBAN 1');
  expect(buildFooter({ ...academy, payment_details: '' }, 'en').some(r => r.text === 'Payment details')).toBe(false);
  expect(JSON.stringify(buildInvoiceImageModel(facts, data, '01JABCDEFGHJKMNPQRSTVW1234').footer)).not.toMatch(/wahy|@|\+20/i);
});
it('hides the discount parts when there is no discount', () => {
  const f = { ...facts, subtotal: 10000, total: 10000, discount_total: 0, invoice_discount: 0, lines: facts.lines.map(l => ({ ...l, invoice_discount: 0 })) } as unknown as Facts;
  const m = buildInvoiceImageModel(f, data, '01JABCDEFGHJKMNPQRSTVW1234');
  expect(m.totals.map(t => t.label)).toEqual(['Invoice total']); expect(m.lines.every(l => l.discount === undefined)).toBe(true);
});
it('issue date comes from the stored id time in Cairo, never today, and is unavailable for a malformed id', () => {
  // 2026-12-02T22:30:00Z = 03/12/2026 بتوقيت القاهرة (بعد منتصف الليل)
  const B = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; let ms = Date.parse('2026-12-02T22:30:00Z'), t = ''; for (let i = 0; i < 10; i++) { t = B[ms % 32] + t; ms = Math.floor(ms / 32); }
  expect(buildInvoiceImageModel(facts, data, t + 'ABCDEFGHJKMNPQRS').issued).toBe('3 December 2026');
  // م219: التاريخ العربي يوم-شهر-سنة — كل رقم وحدة LTR معزولة (كان بيطلع «ديسمبر 2026 3»)
  expect(buildInvoiceImageModel(facts, data, t + 'ABCDEFGHJKMNPQRS', { lang: 'ar' }).issued).toBe('\u20663\u2069 ديسمبر \u20662026\u2069');
  expect(buildInvoiceImageModel(facts, data, t + 'ABCDEFGHJKMNPQRS', { lang: 'ar' }).due).toBe('\u20669\u2069 ديسمبر \u20662026\u2069');
  expect(buildInvoiceImageModel(facts, data, '!!').issued).toBe('N/A');
  expect(buildInvoiceImageModel(facts, data, 'X').reference).toBe('—'); // مفيش رقم مخترع: المرجع من المخزن بس
});
it('refuses to build when family, currency or totals do not match', () => {
  const id = '01JABCDEFGHJKMNPQRSTVW1234';
  expect(() => buildInvoiceImageModel({ ...facts, family_id: 'OTHER' } as Facts, data, id)).toThrow('family mismatch');
  expect(() => buildInvoiceImageModel({ ...facts, total: 9100 } as Facts, data, id)).toThrow('totals');
  expect(() => buildInvoiceImageModel({ ...facts, lines: [{ ...facts.lines[0]!, currency: 'EGP' }, facts.lines[1]!] } as Facts, data, id)).toThrow('line invalid');
  expect(() => buildInvoiceImageModel({ ...facts, lines: [{ ...facts.lines[0]!, subscription_id: 'ZZ' }, facts.lines[1]!] } as Facts, data, id)).toThrow('subscription');
  const m = buildInvoiceImageModel(facts, data, id);
  expect(m.totals.map(t => t.label)).toEqual(['Subtotal', 'Total discounts', 'Invoice total after discount']);
  expect(m.footer[0]!.text).toBe('This is a subscription invoice, not a payment receipt');
  expect(m.reference).toBe('—'); // مفيش رقم مخترع: بلا مرجع مخزن ← «—» والحدث بيتسجل (رِلي المنسق 7:35 م)
  expect(m.period).toBe('1 December 2026 – 31 December 2026'); // النهاية المخزنة غير شاملة ← آخر يوم خدمة
  expect(m.due).toBe('9 December 2026');
});
it('shows per-line gross and discount, handles three children with a line discount and a long family name', () => {
  const f = { ...facts, subtotal: 15000, total: 13700, discount_total: 1300, invoice_discount: 1000,
    lines: [{ ...facts.lines[0]!, amount: 5000, line_discount: 300, invoice_discount: 333 }, { ...facts.lines[1]!, amount: 5000, line_discount: 0, invoice_discount: 333 }, { ...facts.lines[1]!, subscription_id: 'S3', amount: 5000, line_discount: 0, invoice_discount: 334 }] } as unknown as Facts;
  const d = { ...data, family: { ...data.family, name: 'أسرة ' + 'محمد عبد الرحمن '.repeat(8) }, subscriptions: [...data.subscriptions, { id: 'S3', childName: 'عمر', packageName: 'تجويد', currency: 'USD', agreedAmount: 5000, start: '2026-12-01', end: null }] } as FamilyData;
  const m = buildInvoiceImageModel(f, d, '01JABCDEFGHJKMNPQRSTVW1234');
  expect(m.lines).toHaveLength(3);
  expect(m.lines[0]).toMatchObject({ value: '43.67 USD', price: '50.00 USD', discount: '−6.33 USD' });
  expect(m.lines.map(l => l.value).join()).toBe('43.67 USD,46.67 USD,46.66 USD');
  expect(m.totals[1]!.value).toBe('−13.00 USD');
  expect(() => buildInvoiceImageModel({ ...f, discount_total: 1200 } as Facts, d, '01JABCDEFGHJKMNPQRSTVW1234')).toThrow('totals');
});

it('م219: a void invoice draws a «ملغاة»/Void chip in the header and wraps the notice at a readable size; a non-void invoice draws neither', async () => {
  const drawn: { t: string; font: string }[] = []; let font = '';
  const ctx = new Proxy({ measureText: (t: string) => ({ width: t.length * 14 }), fillText: (t: string) => { drawn.push({ t, font }); }, roundRect() {}, drawImage() {}, save() {}, restore() {}, translate() {}, scale() {}, beginPath() {}, fill() {}, stroke() {}, fillRect() {} } as Record<string, unknown>, { get: (t, k) => k in t ? t[k as string] : () => {}, set: (t, k, v) => { if (k === 'font') font = String(v); t[k as string] = v; return true; } });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(cb => cb(new Blob(['x'])));
  vi.stubGlobal('Path2D', class {});
  const render = async (o: Record<string, unknown>, lang: 'en' | 'ar') => { drawn.length = 0; await renderInvoicePng(buildStoredInvoiceModel(stored(o.status === 'void' ? o : { credit_applied: 0, credit_note_reduction: 0, ...o }) as never, {}, { lang, now: NOW }), null); return drawn.slice(); };
  const ar = await render({ status: 'void', void_reason: 'correction', returned_as_credit: 4000 }, 'ar');
  expect(ar.some(d => d.t === settlementLabels.void)).toBe(true);
  const en = await render({ status: 'void', returned_as_credit: 4000 }, 'en');
  expect(en.some(d => d.t === 'Void')).toBe(true);
  // الإشعار الطويل بيلتف على أكتر من سطر بدل ما يتصغّر: كل سطور الإشعار بحجم 38px
  const notice = ar.filter(d => /ملغاة ولا يوجد|رصيد الأسرة|السبب/.test(d.t) && d.t !== settlementLabels.void);
  expect(notice.length).toBeGreaterThan(1);
  expect(notice.every(d => d.font.includes('38px'))).toBe(true);
  expect(ar.map(d => d.t).join(' ').replace(/[\u00a0\u2066\u2069]/g, c => c === '\u00a0' ? ' ' : '')).toContain('40.00 USD'); // بدون NBSP/isolate
  // تاريخ الإصدار على الصورة: كل رقم معزول LTR لوحده جوه سطر RTL (اليوم يمين، السنة شمال) — مش التاريخ كله متلفف في عزلة LTR واحدة
  expect(ar.some(d => d.t === '\u206616\u2069 أكتوبر \u20662024\u2069')).toBe(true);
  expect(ar.some(d => d.t === '16 أكتوبر 2024' || d.t === '\u206616 أكتوبر 2024\u2069')).toBe(false);
  // شيب الحالة بكلمة القوايم، وأسرة بلا اسم بتتكتب «أسرة بدون اسم» مش «غير متاح»
  expect((await render({ status: 'paid', paid_amount: 6000, remaining: 0 }, 'ar')).some(d => d.t === 'مسددة')).toBe(true);
  const noFam = await render({ status: 'open', paid_amount: 0, remaining: 6000, family_name: null, family_name_state: 'unnamed' }, 'ar');
  expect(noFam.some(d => d.t === 'أسرة بدون اسم')).toBe(true);
  expect(noFam.some(d => d.t === 'غير متاح')).toBe(false);
  const open = await render({ status: 'open', paid_amount: 0, remaining: 6000 }, 'ar');
  expect(open.some(d => d.t === settlementLabels.void)).toBe(false);
  expect((await render({ status: 'paid', paid_amount: 6000, remaining: 0 }, 'en')).some(d => d.t === 'Void')).toBe(false);
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});
it('logo_has_name: with a logo the header does not repeat the academy name; off shows it; no logo always shows it', async () => {
  const drawn: string[] = [];
  const ctx = new Proxy({ measureText: (t: string) => ({ width: t.length * 10 }), fillText: (t: string) => { drawn.push(t); }, roundRect() {}, drawImage() {}, save() {}, restore() {}, translate() {}, scale() {}, beginPath() {}, fill() {}, stroke() {}, fillRect() {} } as Record<string, unknown>, { get: (t, k) => k in t ? t[k as string] : () => {}, set: (t, k, v) => { t[k as string] = v; return true; } });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(cb => cb(new Blob(['x'])));
  vi.stubGlobal('Path2D', class {});
  const logo = { naturalWidth: 100, naturalHeight: 100 } as HTMLImageElement;
  const header = async (hasName: boolean, withLogo: boolean) => { drawn.length = 0; await renderInvoicePng(buildInvoiceImageModel(facts, data, '01JABCDEFGHJKMNPQRSTVW1234', { lang: 'en', academy: { ...academy, logo_has_name: hasName } }), withLogo ? logo : null); return drawn.includes('Test Academy'); };
  expect(await header(true, true)).toBe(false);
  expect(await header(false, true)).toBe(true);
  expect(await header(true, false)).toBe(true);
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

it('terms: نقطة واحدة لكل بند على هامش بدايته، وسطور التكملة من غير نقطة', async () => {
  const drawn: string[] = [];
  const ctx = new Proxy({ measureText: (t: string) => ({ width: t.length * 40 }), fillText: (t: string) => { drawn.push(t); }, roundRect() {}, drawImage() {}, save() {}, restore() {}, translate() {}, scale() {}, beginPath() {}, fill() {}, stroke() {}, fillRect() {} } as Record<string, unknown>, { get: (t, k) => k in t ? t[k as string] : () => {}, set: (t, k, v) => { t[k as string] = v; return true; } });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(cb => cb(new Blob(['x'])));
  vi.stubGlobal('Path2D', class {});
  for (const lang of ['ar', 'en'] as const) {
    drawn.length = 0;
    const model = buildInvoiceImageModel(facts, data, '01JABCDEFGHJKMNPQRSTVW1234', { lang, academy });
    await renderInvoicePng(model, null);
    const lines = drawn.filter(t => model.terms.items.some(i => t.trim().length > 3 && i.includes(t.trim())));
    expect(model.terms.items.length).toBe(5);
    expect(drawn.filter(t => t === '•').length).toBe(5);
    expect(lines.length).toBeGreaterThan(5);
  }
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});
const stored = (o: Record<string, unknown>) => ({ id: '01JABCDEFGHJKMNPQRSTVW1234', period_start: '2027-02-01', period_end: '2027-03-01', due_date: '2027-02-10', currency: 'USD' as const, subtotal: 6000, discount_total: 0, total: 6000, family_name: 'Fictional Family', family_name_state: 'named', lines: [{ amount: 6000, discount_amount: 0, child_name: 'Child', package_key: 'm30_w2' }], ...o });
const NOW = new Date('2027-02-20T10:30:00Z');
it('balance card: status is backed by the record, overdue is extra, void replaces the card, unknown balance blocks the export', () => {
  const b = (o: Record<string, unknown>, lang: 'en' | 'ar' = 'en') => buildStoredInvoiceModel(stored(o.status === 'void' ? o : { credit_applied: 0, credit_note_reduction: 0, ...o }) as never, {}, { lang, now: NOW });
  const unpaid = b({ status: 'open', paid_amount: 0, remaining: 6000 });
  expect(unpaid.balance).toMatchObject({ kind: 'unpaid', pill: 'Unpaid', overdue: 'Overdue', amount: 'USD 60.00'.length ? expect.any(String) : '' });
  expect(unpaid.totals.map(t => t.label)).toEqual(['Invoice total', 'Amount due']); // م214: الصف الصفري مبيتطبعش
  expect(unpaid.asOf).toBe('Payment status as of 20 February 2027, 12:30 PM Cairo time');
  expect(b({ status: 'paid', paid_amount: 6000, remaining: 0 }).asOf).toBeUndefined(); // paid: no as-of line
  expect(b({ status: 'void' }).asOf).toBeUndefined();
  expect(b({ status: 'void', void_reason: 'duplicate' }).balance?.voidNotice).toContain('Reason: duplicate invoice.');
  expect(b({ status: 'void', void_reason: 'duplicate' }, 'ar').balance?.voidNotice).toContain('فاتورة مكررة');
  expect(b({ status: 'partial', paid_amount: 2000, remaining: 4000, due_date: '2027-03-01' }).balance).toMatchObject({ kind: 'partial', pill: 'Partially paid' });
  expect(b({ status: 'partial', paid_amount: 2000, remaining: 4000, due_date: '2027-03-01' }).balance?.overdue).toBeUndefined();
  expect(b({ status: 'paid', paid_amount: 6000, remaining: 0 }).balance).toMatchObject({ kind: 'paid', pill: 'Paid' });
  expect(b({ status: 'paid', paid_amount: 6000, remaining: 0 }).balance?.overdue).toBeUndefined();
  const v = b({ status: 'void', paid_amount: 0, remaining: 0 });
  expect(v.balance).toMatchObject({ kind: 'void', pill: 'Void', voidNotice: expect.stringContaining('void') });
  expect(v.totals.map(t => t.label)).toEqual(['Invoice total']);
  expect(() => b({ status: 'open', paid_amount: 0, remaining: null })).toThrow('balance unavailable');
  // بند 2 (رِلي المنسق 2:43 ص): شارات السداد في الصورة من settlementLabels — «مفتوحة/مدفوعة» للفلاتر والسجل بس.
  expect(b({ status: 'open', paid_amount: 0, remaining: 6000 }, 'ar').balance?.pill).toBe(settlementLabels.open);
  expect(b({ status: 'paid', paid_amount: 6000, remaining: 0 }, 'ar').balance?.pill).toBe(settlementLabels.paid);
  expect(b({ status: 'partial', paid_amount: 2000, remaining: 4000, due_date: '2027-03-01' }, 'ar').balance?.pill).toBe(settlementLabels.partial);
  expect(b({ status: 'void' }, 'ar').balance?.pill).toBe(settlementLabels.void);
  expect(buildStoredInvoiceModel(stored({}) as never, {}, { lang: 'en', now: NOW }).balance).toBeUndefined(); // no settlement info: no card
});

it('FIN-47: the settlement rows come from explicit server parts and always foot to the total', () => {
  const b = (o: Record<string, unknown>, lang: 'en' | 'ar' = 'en') => buildStoredInvoiceModel(stored(o) as never, {}, { lang, now: NOW });
  const labels = (o: Record<string, unknown>, lang: 'en' | 'ar' = 'en') => b(o, lang).totals.map(t => t.label);
  // نفس مثال المراجعة (30 نقدي / 40 رصيد / 30 مستحق) على إجمالي 6000 = 1800 / 2400 / 1800.
  const mixed = { status: 'partial', paid_amount: 1800, credit_applied: 2400, credit_note_reduction: 0, remaining: 1800 };
  expect(labels(mixed)).toEqual(['Invoice total', 'Paid', 'Settled from credit', 'Amount due']);
  expect(b(mixed).totals.map(t => t.value)).toEqual(['60.00 USD', '18.00 USD', '24.00 USD', '18.00 USD']);
  expect(labels(mixed, 'ar')).toEqual(['إجمالي الفاتورة', 'المدفوع', 'مسدد من رصيد الأسرة', 'المبلغ المستحق']);
  const fullCredit = { status: 'paid', paid_amount: 0, credit_applied: 6000, credit_note_reduction: 0, remaining: 0 };
  expect(labels(fullCredit)).toEqual(['Invoice total', 'Settled from credit', 'Amount due']);
  expect(b(fullCredit).balance).toMatchObject({ kind: 'paid' });
  expect(labels(fullCredit, 'ar')).toContain('مسدد من رصيد الأسرة');
  const noteOnly = { status: 'paid', paid_amount: 0, credit_applied: 0, credit_note_reduction: 6000, remaining: 0 };
  expect(labels(noteOnly)).toEqual(['Invoice total', 'Reduced by credit note', 'Amount due']);
  // بند 10 (رِلي المنسق 2:43 ص): خصم الإشعار الدائن في الصورة «اتخصم بإشعار دائن»، مش «رصيد من الأسرة».
  expect(labels(noteOnly, 'ar')).toContain('مخصوم بإشعار دائن');
  expect(labels(noteOnly, 'ar')).not.toContain('رصيد من الأسرة');
  const cashOnly = { status: 'paid', paid_amount: 6000, credit_applied: 0, credit_note_reduction: 0, remaining: 0 };
  expect(labels(cashOnly)).toEqual(['Invoice total', 'Paid', 'Amount due']);
  expect(labels(cashOnly, 'ar')).toEqual(['إجمالي الفاتورة', 'المدفوع', 'المبلغ المستحق']); // م214: مفيش «مدفوع نقدًا» ولا «من الرصيد»
  expect(JSON.stringify(b(cashOnly, 'ar').totals)).not.toContain('نقدًا');
  expect(labels({ status: 'open', paid_amount: 0, credit_applied: 0, credit_note_reduction: 0, remaining: 6000 })).toEqual(['Invoice total', 'Amount due']);
  // أي جزء مجهول يوقف الإخراج (زي حارس الجمع)
  for (const missing of ['paid_amount', 'credit_applied', 'credit_note_reduction']) expect(() => b({ status: 'open', paid_amount: 0, credit_applied: 0, credit_note_reduction: 0, remaining: 6000, [missing]: null })).toThrow('balance unavailable');
  expect(() => b({ status: 'paid', paid_amount: 0, remaining: 0 })).toThrow('balance unavailable');
  // فاتورة ملغاة رجع جزء من نقديها كرصيد: الجملة بتسمي المبلغ المتحول بالظبط بنفس moneyText بتاع باقي الصورة (أرقام لاتينية + نقطتين + ISO)، ومفيش صفوف مبالغ تانية. صفر أو null = مفيش جملة أصلًا.
  const voided = b({ status: 'void', returned_as_credit: 6000 }, 'ar');
  expect(voided.balance?.voidNotice).toContain('أُضيف \u206660.00 USD\u2069 إلى رصيد الأسرة عن هذه الفاتورة.');
  expect(voided.balance?.voidNotice).not.toContain('رجع للأسرة');
  expect(b({ status: 'void', currency: 'EGP', returned_as_credit: 3000 }, 'ar').balance?.voidNotice).toContain('أُضيف \u206630.00 EGP\u2069 إلى رصيد الأسرة عن هذه الفاتورة.');
  expect(b({ status: 'void', currency: 'EGP', returned_as_credit: 3050 }, 'ar').balance?.voidNotice).toContain('أُضيف \u206630.50 EGP\u2069 إلى رصيد الأسرة عن هذه الفاتورة.');
  expect(b({ status: 'void', returned_as_credit: 3000 }).balance?.voidNotice).toContain("\u206630.00 USD\u2069 was added to the family's credit balance for this invoice.");
  expect(voided.totals.map(t => t.label)).toEqual(['إجمالي الفاتورة']);
  // م218 (فييكستشر QA-Fin-11): فاتورة 40.00 USD ملغاة، رصيد 40.00 USD + جزء اتصحح نقدي ← الجملة بـ 40.00 USD مش مخفية؛ والرقم اللي فوق إجمالي الفاتورة (رصيد على دفعتين) برضه بيتعرض، البانّي مش حارس.
  expect(b({ status: 'void', subtotal: 4000, total: 4000, lines: [{ amount: 4000, discount_amount: 0, child_name: 'Child', package_key: 'm30_w2' }], returned_as_credit: 4000 }, 'ar').balance?.voidNotice).toContain('أُضيف \u206640.00 USD\u2069 إلى رصيد الأسرة عن هذه الفاتورة.');
  expect(b({ status: 'void', returned_as_credit: 12000 }, 'ar').balance?.voidNotice).toContain('أُضيف \u2066120.00 USD\u2069');
  expect(b({ status: 'void', returned_as_credit: 0 }, 'ar').balance?.voidNotice).not.toContain('أُضيف');
  expect(b({ status: 'void', returned_as_credit: null }, 'ar').balance?.voidNotice).not.toContain('أُضيف');
  expect(labels({ status: 'void', paid_amount: 0, credit_applied: 6000, credit_note_reduction: 0, remaining: 0 })).toEqual(['Invoice total']);
  expect(() => b({ status: 'partial', paid_amount: 1000, credit_applied: 4000, credit_note_reduction: 0, remaining: 4000 })).toThrow('balance unavailable');
});

it('phone, email and site keep LTR order; mixed names follow the first strong letter', () => {
    expect(splitIsolate('\u2066+201043183391\u2069', 'rtl')).toEqual({ text: '+201043183391', dir: 'ltr' });
    expect(splitIsolate('\u2068QA-أحمد\u2069', 'rtl')).toEqual({ text: 'QA-أحمد', dir: 'ltr' });
    expect(splitIsolate('\u2068أحمد QA\u2069', 'ltr')).toEqual({ text: 'أحمد QA', dir: 'rtl' });
    expect(splitIsolate('plain', 'rtl')).toEqual({ text: 'plain', dir: 'rtl' });
  });

it('erased names never print the raw marker on the invoice image model (stored or facts)', () => {
  const d2 = { ...data, family: { ...data.family, name: '[REDACTED]' }, subscriptions: [{ ...data.subscriptions[0]!, childName: '[REDACTED]' }, data.subscriptions[1]!] } as unknown as FamilyData;
  for (const lang of ['ar', 'en'] as const) {
    const m = buildInvoiceImageModel(facts, d2, '01JABCDEFGHJKMNPQRSTVW1234', { lang });
    const hidden = lang === 'en' ? "Hidden at the owner's request" : 'مخفي بطلب صاحبه';
    expect(m.lines[0]!.label).toBe(hidden);
    expect(m.family).toBe(hidden);
    expect(JSON.stringify(m)).not.toContain('[REDACTED]');
  }
  const s = buildStoredInvoiceModel(stored({ family_name: '[REDACTED]', family_name_state: 'erased', lines: [{ amount: 6000, discount_amount: 0, child_name: '[REDACTED]', package_key: 'm30_w2' }] }) as never, {}, { now: NOW });
  expect(s.lines[0]!.label).toBe("Hidden at the owner's request");
  expect(s.family).toBe("Hidden at the owner's request");
  expect(JSON.stringify(s)).not.toContain('[REDACTED]');
});

it('م219: a family without a name reads «أسرة بدون اسم» / «Unnamed family» on the image, never «غير متاح»', () => {
  const noName = { ...data, family: { ...data.family, name: null } } as unknown as FamilyData;
  expect(buildInvoiceImageModel(facts, noName, '01JABCDEFGHJKMNPQRSTVW1234', { lang: 'ar' }).family).toBe('أسرة بدون اسم');
  expect(buildInvoiceImageModel(facts, noName, '01JABCDEFGHJKMNPQRSTVW1234').family).toBe('Unnamed family');
  const blank = { ...data, family: { ...data.family, name: '   ' } } as unknown as FamilyData;
  expect(buildInvoiceImageModel(facts, blank, '01JABCDEFGHJKMNPQRSTVW1234', { lang: 'ar' }).family).toBe('أسرة بدون اسم');
  expect(buildStoredInvoiceModel(stored({ family_name: null, family_name_state: 'unnamed' }) as never, {}, { lang: 'ar', now: NOW }).family).toBe('أسرة بدون اسم');
  expect(buildStoredInvoiceModel(stored({ family_name: null, family_name_state: 'unnamed' }) as never, {}, { now: NOW }).family).toBe('Unnamed family');
  // الاسم المخزن «[REDACTED]» يفضل «مخفي بطلب صاحبه» — مش بيتقلب «بدون اسم»
  expect(buildStoredInvoiceModel(stored({ family_name: '[REDACTED]', family_name_state: 'erased' }) as never, {}, { lang: 'ar', now: NOW }).family).toBe('مخفي بطلب صاحبه');
  // حقل الحالة من الـ API: مجهولة الهوية (erased) ≠ بلا اسم فعلًا (unnamed)
  expect(buildStoredInvoiceModel(stored({ family_name: null, family_name_state: 'erased' }) as never, {}, { lang: 'ar', now: NOW }).family).toBe('مخفي بطلب صاحبه');
  expect(buildStoredInvoiceModel(stored({ family_name: null, family_name_state: 'unnamed' }) as never, {}, { lang: 'ar', now: NOW }).family).toBe('أسرة بدون اسم');
});

it('fail closed: restricted, unknown, unrecognised or missing family state never produces a document and never writes substitute text', () => {
  for (const st of ['restricted', 'unknown', 'weird', undefined, null]) {
    expect(() => buildStoredInvoiceModel(stored({ family_name: null, family_name_state: st }) as never, {}, { lang: 'ar', now: NOW })).toThrow('family name unavailable');
    expect(() => buildStoredInvoiceModel(stored({ family_name: 'Real Name', family_name_state: st }) as never, {}, { lang: 'en', now: NOW })).toThrow('family name unavailable');
  }
  const m = buildStoredInvoiceModel(stored({ lines: [{ amount: 6000, discount_amount: 0, child_name: null, package_key: 'm30_w2' }] }) as never, {}, { lang: 'ar', now: NOW });
  expect(m.lines[0].label).toBe('طفل بدون اسم');
  expect(buildStoredInvoiceModel(stored({ lines: [{ amount: 6000, discount_amount: 0, child_name: null, package_key: 'm30_w2' }] }) as never, {}, { now: NOW }).lines[0].label).toBe('Unnamed child');
  expect(JSON.stringify(m)).not.toContain('غير متاح');
});
