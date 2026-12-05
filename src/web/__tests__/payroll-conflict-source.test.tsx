import { existsSync,readFileSync } from 'node:fs';
import { describe,it,expect,vi,afterEach } from 'vitest';
import { api,errorText } from '../api';
import { PAYROLL_CONFLICTS } from '../../modules/billing/ui/payroll-client';
const root='src/modules/billing/',integrated=existsSync(root+'finance-api.ts')||existsSync(root+'finance-payroll.ts');
// العمود الرابع = كود السبب المتوقع في السيرفر لكل حالة (اختبار صارم لكل حالة لوحدها).
const cases=[["payroll.ts","payroll replay differs","تختلف بيانات إعادة الطلب عن الطلب الأصلي. راجع السجل المحاسبي قبل إنشاء طلب آخر.","record_changed"],["payroll.ts","payroll draft changed","تغيرت بيانات المسودة. أعد تحميل البيانات قبل المحاولة.","record_changed"],["payroll-ledger.ts","payroll period locked; explicit deferral required","الفترة المحاسبية مقفولة. مينفعش تعتمد الاستحقاق والترحيل المؤجل مش متاح. كلّم المالك لو لازم تعتمده.","period_locked"],["payroll-ledger.ts","payroll period overlaps confirmed document","الفترة متداخلة مع استحقاق معتمد لنفس المدرس. راجع الفترة قبل الاعتماد.","duplicate_record"],["correction-common.ts","correction ledger source disabled","الترحيل لدفتر الحسابات مقفول لنوع العملية دي، فمفيش حاجة اتسجلت. المالك يقدر يشغّله من «إعدادات الحسابات» ← «مصادر دفتر الحسابات».","invalid_state"],["correction-common.ts","payroll_accrual ledger source disabled","مصدر «استحقاق المرتبات» مقفول في دفتر الحسابات، فمفيش حاجة اتسجلت. المالك يقدر يشغّله من «إعدادات الحسابات» ← «مصادر دفتر الحسابات».","invalid_state"],["correction-common.ts","payroll_payment ledger source disabled","مصدر «دفع المرتبات» مقفول في دفتر الحسابات، فمفيش حاجة اتسجلت. المالك يقدر يشغّله من «إعدادات الحسابات» ← «مصادر دفتر الحسابات».","invalid_state"],["correction-common.ts","journal_reversal ledger source disabled","مصدر «عكس القيود» مقفول في دفتر الحسابات، فمفيش حاجة اتسجلت. المالك يقدر يشغّله من «إعدادات الحسابات» ← «مصادر دفتر الحسابات».","invalid_state"]] as const;
afterEach(()=>vi.unstubAllGlobals());
describe('payroll conflict message contract',()=>{
  it.each(cases)('maps %s / %s to fixed Arabic only',async(_file,detail,copy)=>{
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({error:{code:'conflict',message:detail}}),{status:409})));
    try{await api('POST','/billing/payroll',{},undefined,PAYROLL_CONFLICTS);throw Error('expected rejection');}catch(e){expect(errorText(e)).toBe(copy);}
  });
  it.skipIf(!integrated).each(cases)('pins server source %s / %s (integration only)',(file,detail,copy,reason)=>{
    expect(PAYROLL_CONFLICTS[detail]).toBe(copy);// العقد الجديد: الشرط بيرمي نفس الرسالة + كود السبب المتوقع للحالة دي
    expect(readFileSync(root+file,'utf8')).toMatch(new RegExp("conflict\\('"+detail.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+"','"+reason+"'\\)"));
  });
});
