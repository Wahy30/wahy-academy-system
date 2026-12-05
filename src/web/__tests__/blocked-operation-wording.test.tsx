// Dot 19: نص المنع في بيئة staging لازم يكون عربي واضح، مش رمز خام زي staging_recipient_not_allowed.
import { describe, expect, it } from 'vitest';
import { blockText } from '../../modules/conversations/ui/shared';

describe('نص منع العملية على staging', () => {
  it('رمز قائمة السماح بيظهر بالعربي مع خطوة واضحة، ومش بيرجع الرمز الخام', () => {
    const t = blockText('staging_recipient_not_allowed');
    expect(t).not.toContain('staging_recipient_not_allowed');
    expect(t).toContain('قائمة السماح');
    expect(t).toContain('متعيدش المحاولة');
  });
  it('رمز «إنتاج-بس» بيقول إن العملية متقفلة على staging', () => {
    const t = blockText('production_outbound_disabled');
    expect(t).not.toContain('production_outbound_disabled');
    expect(t).toContain('الإنتاج');
  });
  it('الرموز المعروفة القديمة لسه زي ما هي', () => {
    expect(blockText('opt_out')).toBe('الأسرة طلبت عدم التواصل');
    expect(blockText('provider_error')).toBe('رفض من respond.io');
  });
});
