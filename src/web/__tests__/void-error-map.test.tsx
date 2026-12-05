// Dot 39 (1): نص رفض الإلغاء/العكس بيغطي الأسباب التلاتة اللي بتطلّع نفس الـ 409 مش واحد بس.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { voidInvoice } from '../../modules/billing/ui/client';

afterEach(() => vi.unstubAllGlobals());

describe('خريطة خطأ إلغاء الفاتورة', () => {
  it('«payment allocation requires reviewed correction» بيتحول لنص بيذكر الرصيد/الإشعار ومشكلة المطابقة والفاتورة غير المُدارة، ويشاور على المدينون المتأخرون', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'conflict', message: 'payment allocation requires reviewed correction' } }), { status: 409, headers: { 'content-type': 'application/json' } })));
    const me = { user: { id: 'fictional-owner', name: 'مالك تجريبي', username: 'fake', role: 'owner', totp_enabled: true, mfa_required: true }, permissions: ['billing.read', 'billing.recordPayment'] } as never;
    const err = await voidInvoice(me, '01ARZ3NDEKTSV4RRFFQ69G5FAV', 'correction').then(() => null, (e: Error) => e);
    expect(err).toBeTruthy();
    const msg = String((err as { safeConflictMessage?: string }).safeConflictMessage);
    expect(msg).toContain('رصيد أو إشعار دائن');
    expect(msg).toContain('مشكلة مطابقة');
    expect(msg).toContain('مش مُدارة');
    expect(msg).toContain('المدينون المتأخرون');
    expect(msg).not.toContain('requires reviewed correction');
  });
});
