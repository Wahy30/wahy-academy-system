import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, errorText, HttpError, RequestError } from '../api';
import { labelFor, loadLabels } from '../labels';
import { cairoInputToUtc, formatDate, formatInstant } from '../format';
const response = (body: unknown, status: number) => new Response(JSON.stringify(body), { status });
const SECRET = 'FICTIONAL_PRIVATE_SENTINEL';
afterEach(() => vi.unstubAllGlobals());
describe('fixed API errors', () => {
  it('maps_all_contract_error_codes', () => {
    const messages = [
      [401, 'unauthorized', 'البيانات غلط أو الجلسة انتهت.'], [403, 'forbidden', 'حسابك ملوش صلاحية يعمل الإجراء ده. كلّم المالك أو المحاسب المسؤول.'], [403, 'csrf', 'الطلب غير مسموح. حدّث الصفحة.'],
      [404, 'not_found', 'البيانات المطلوبة مش متاحة.'], [400, 'validation', 'فيه بيانات ناقصة أو مش صح. راجع الخانات المعلّمة.'], [409, 'conflict', 'البيانات اتغيّرت من وقت ما فتحت الصفحة. حدّثها وراجع التغيير قبل ما تأكّد تاني.'],
      [429, 'rate_limited', 'محاولات كتير. جرّب بعد شوية.'], [500, 'internal', 'حصل خطأ مش متوقع. اتأكد إن العملية ما اتسجلتش قبل ما تحاول تاني، ولو بتتكرر كلّم الإدارة.'],
    ] as const;
    for (const [status, code, expected] of messages) {
      const error = new HttpError(status, code, SECRET);
      expect(error.message).toBe(expected); error.message = SECRET; expect(errorText(error)).toBe(expected);
    }
  });
  it('maps_recorder_cannot_reverse_own_payment_403_through_exact_allowlist_only', async () => {
    const map = { 'مسجل السداد لا يعكسه بنفسه': 'مينفعش تلغي الفاتورة دي بنفسك' };
    vi.stubGlobal('fetch', vi.fn(async () => response({ error: { code: 'forbidden', message: 'مسجل السداد لا يعكسه بنفسه' } }, 403)));
    const e = await api('POST', '/x', {}, undefined, map).catch(x => x);
    expect(errorText(e)).toBe('مينفعش تلغي الفاتورة دي بنفسك');
    vi.stubGlobal('fetch', vi.fn(async () => response({ error: { code: 'forbidden', message: SECRET } }, 403)));
    expect(errorText(await api('POST', '/x', {}, undefined, map).catch(x => x))).toBe('حسابك ملوش صلاحية يعمل الإجراء ده. كلّم المالك أو المحاسب المسؤول.');
  });
  // E-3 (جرد رسائل الخطأ §6): 403 كان بيبلع النص العربي المكتوب في المسار. النص العربي بيظهر، والإنجليزي لأ.
  it('shows_the_written_arabic_403_text_and_hides_english_internal_text', async () => {
    const written = 'الإرجاع لمسودة للمالك أو أمين الحسابات بس.';
    vi.stubGlobal('fetch', vi.fn(async () => response({ error: { code: 'forbidden', message: written } }, 403)));
    expect(errorText(await api('POST', '/x', {}).catch(x => x))).toBe(written);
    vi.stubGlobal('fetch', vi.fn(async () => response({ error: { code: 'forbidden', message: SECRET } }, 403)));
    expect(errorText(await api('POST', '/x', {}).catch(x => x))).toBe('حسابك ملوش صلاحية يعمل الإجراء ده. كلّم المالك أو المحاسب المسؤول.');
  });
  it('never_displays_raw_validation_message', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ error: { code: 'validation', message: SECRET } }, 400)));
    const error = await api('POST', '/families', {}).catch(e => e);
    expect(error).toBeInstanceOf(HttpError); if (!(error instanceof HttpError)) throw new Error('Expected HttpError');
    expect(error.message).toBe('فيه بيانات ناقصة أو مش صح. راجع الخانات المعلّمة.'); error.message = SECRET; expect(errorText(error)).toBe('فيه بيانات ناقصة أو مش صح. راجع الخانات المعلّمة.');
  });
  it('never_displays_raw_unknown_error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ error: { code: SECRET, message: SECRET } }, 500)));
    const error = await api('GET', '/families').catch(e => e);
    if (!(error instanceof HttpError)) throw new Error('Expected HttpError');
    expect(error.code).toBe('internal'); expect(errorText(error)).toBe('حصل خطأ مش متوقع. اتأكد إن العملية ما اتسجلتش قبل ما تحاول تاني، ولو بتتكرر كلّم الإدارة.'); expect(errorText(new Error(SECRET))).not.toContain(SECRET);
  });
  it('sanitizes_transport_failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error(SECRET); }));
    const error = await api('GET', '/families').catch(e => e);
    expect(error).toBeInstanceOf(RequestError); if (!(error instanceof RequestError)) throw new Error('Expected RequestError');
    expect(error.message).not.toContain(SECRET);
  });
  it('rejects_malformed_success_instead_of_treating_it_as_saved', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', { status: 200 })));
    await expect(api('POST', '/families', {})).rejects.toBeInstanceOf(RequestError);
  });
  it('uses_catalog_label_and_never_falls_back_to_raw_key', async () => {
    const label = { key: 'new_conversation', label: 'اسم مرحلة تجريبي مخصص', default_label: 'محادثة جديدة', customized: true };
    vi.stubGlobal('fetch', vi.fn(async () => response({ labels: [label] }, 200)));
    const labels = await loadLabels('stages');
    expect(labelFor(labels, label.key)).toBe(label.label); expect(labelFor(labels, SECRET)).toBe('غير محدد');
  });
  it('rejects_nonexistent_cairo_wall_time', () => {
    expect(cairoInputToUtc('2026-04-24T00:30')).toBeNull();
    expect(cairoInputToUtc('2026-04-24T01:30')).toBe('2026-04-23T22:30:00.000Z');
  });
  it('rejects_instant_without_explicit_timezone', () => {
    expect(formatInstant('2026-04-24T01:30')).toBe('غير متاح');
    expect(formatInstant('2026-04-23T22:30:00.000Z')).not.toBe('غير متاح');
    // الـ fallback بيظهر بس لما القيمة مش موجودة فعلًا، وقيمة موجودة ما بتتبدلش أبدًا
    expect(formatInstant(null, undefined, 'لسه ما اتدفعتش')).toBe('لسه ما اتدفعتش');
    expect(formatInstant('2027-02-20T10:30:00.000Z', undefined, 'لسه ما اتدفعتش')).toContain('20 فبراير 2027');
    expect(formatDate(undefined, 'غير محدد')).toBe('غير محدد');
    expect(formatDate('2027-02-20', 'غير محدد')).toBe('20 فبراير 2027');
    expect(formatDate('2027-02-30', '')).toBe('');
    // Gemini 123: شكل تاريخ واحد في كل مكان — «20 فبراير 2027»
    expect(formatDate('2027-02-20')).toBe('20 فبراير 2027');
    expect(formatInstant('2027-02-20T10:30:00.000Z')).toContain('20 فبراير 2027');
    expect(formatDate('not-a-date')).toBe('غير متاح');
  });
  it('rejects_duplicate_catalog_keys', async () => {
    const label = { key: 'new_conversation', label: 'تجريبي', default_label: 'تجريبي', customized: true };
    vi.stubGlobal('fetch', vi.fn(async () => response({ labels: [label, label] }, 200)));
    await expect(loadLabels('stages')).rejects.toMatchObject({ code: 'internal' });
  });
});

describe('قرار أحمد 4 Dec 2026: نص قاعدة العمل العربي من السيرفر بيتعرض زي ما هو', () => {
  const arabic = 'الإلغاء المباشر للفاتورة الصادرة مقفول. المسار المعتمد: ارجع الفاتورة لمسودة، وبعدها الغي المسودة البديلة.';
  it('409 برسالة عربية → نفس النص، مش الرسالة العامة', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ error: { code: 'conflict', message: arabic } }, 409)));
    const err = await api('POST', '/billing/invoices/01ARZ3NDEKTSV4RRFFQ69G5FAV/void', {}).then(() => null, (e: Error) => e);
    expect(errorText(err)).toBe(arabic);
  });
  it('400 برسالة عربية → نفس النص', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ error: { code: 'validation', message: 'المبلغ أكبر من المتبقي على الفاتورة.' } }, 400)));
    const err = await api('POST', '/billing/credit-notes', {}).then(() => null, (e: Error) => e);
    expect(errorText(err)).toBe('المبلغ أكبر من المتبقي على الفاتورة.');
  });
  it('409 من غير رسالة أو بكود إنجليزي داخلي → الرسالة العامة، والنص الخام ميظهرش', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ error: { code: 'conflict', message: 'payment must reconcile before reversal' } }, 409)));
    expect(errorText(await api('POST', '/billing/payment-reversals', {}).then(() => null, (e: Error) => e))).toBe('البيانات اتغيّرت من وقت ما فتحت الصفحة. حدّثها وراجع التغيير قبل ما تأكّد تاني.');
    vi.stubGlobal('fetch', vi.fn(async () => response({ error: { code: 'conflict' } }, 409)));
    expect(errorText(await api('POST', '/billing/payment-reversals', {}).then(() => null, (e: Error) => e))).toBe('البيانات اتغيّرت من وقت ما فتحت الصفحة. حدّثها وراجع التغيير قبل ما تأكّد تاني.');
    vi.stubGlobal('fetch', vi.fn(async () => response({ error: { code: 'internal', message: 'internal detail FICTIONAL' } }, 500)));
    expect(errorText(await api('GET', '/billing/payments').then(() => null, (e: Error) => e))).toBe('حصل خطأ مش متوقع. اتأكد إن العملية ما اتسجلتش قبل ما تحاول تاني، ولو بتتكرر كلّم الإدارة.');
  });
});
