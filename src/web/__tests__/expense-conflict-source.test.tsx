import { existsSync,readFileSync } from 'node:fs';
import { describe,it,expect,vi,afterEach } from 'vitest';
import { api,errorText } from '../api';
import { EXPENSE_CONFLICTS } from '../../modules/billing/ui/expense-client';
const root='src/modules/billing/',integrated=existsSync(root+'finance-api.ts')||existsSync(root+'finance-expense.ts');
const cases=[["expenses.ts","expense replay differs","تختلف بيانات إعادة الطلب عن الطلب الأصلي. راجع السجل المحاسبي قبل إنشاء طلب آخر."],["expenses.ts","expense draft changed","تغيرت بيانات المسودة. أعد تحميل البيانات قبل المحاولة."],["expense-ledger.ts","expense period locked; explicit deferral required","الفترة المحاسبية مقفولة. مينفعش ترحّل المصروف ومفيش تأجيل تلقائي. كلّم المالك لو لازم تسجّله."],["ad-spend.ts","ad spend period locked","الفترة المحاسبية مقفولة. مينفعش تسجّل الصرف الإعلاني لليوم ده. كلّم المالك لو لازم تسجّله."],["ad-spend.ts","manual spend replay differs","تختلف بيانات إعادة الطلب عن الطلب الأصلي. راجع سجل الصرف الإعلاني."],["ad-spend.ts","manual base not permitted","اليوم ده داخل فترة المزامنة التلقائية من ميتا للحساب، فالصرف بييجي منها بس ومينفعش يتسجّل يدوي."],["ad-spend.ts","manual base already recorded for this day: use an adjustment","في صرف أساسي متسجل قبل كده لنفس الحساب واليوم والحملة، والأساسي بيتسجل مرة واحدة بس. لو الرقم محتاج تعديل سجّل «تسوية» بالفرق مع السبب."],["ad-spend.ts","adjustment requires existing base","التسوية تحتاج سجل صرف أساسيًا مؤهلًا. راجع السجل."],["correction-common.ts","correction ledger source disabled","الترحيل لدفتر الحسابات مقفول لنوع العملية دي، فمفيش حاجة اتسجلت. المالك يقدر يشغّله من «إعدادات الحسابات» ← «مصادر دفتر الحسابات»."],["correction-common.ts","expense ledger source disabled","مصدر «المصروفات» مقفول في دفتر الحسابات، فمفيش حاجة اتسجلت. المالك يقدر يشغّله من «إعدادات الحسابات» ← «مصادر دفتر الحسابات»."],["correction-common.ts","expense_payment ledger source disabled","مصدر «دفع المصروفات» مقفول في دفتر الحسابات، فمفيش حاجة اتسجلت. المالك يقدر يشغّله من «إعدادات الحسابات» ← «مصادر دفتر الحسابات»."],["correction-common.ts","journal_reversal ledger source disabled","مصدر «عكس القيود» مقفول في دفتر الحسابات، فمفيش حاجة اتسجلت. المالك يقدر يشغّله من «إعدادات الحسابات» ← «مصادر دفتر الحسابات»."]] as const;
afterEach(()=>vi.unstubAllGlobals());
describe('expense conflict message contract',()=>{
  it.each(cases)('maps %s / %s to fixed Arabic only',async(_file,detail,copy)=>{
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({error:{code:'conflict',message:detail}}),{status:409})));
    try{await api('POST','/billing/expenses',{},undefined,EXPENSE_CONFLICTS);throw Error('expected rejection');}catch(e){expect(errorText(e)).toBe(copy);}
  });
  // كود السبب المتوقع لكل حالة بالاسم (العقد الجديد: نفس الرسالة + reason)
  const REASONS:Readonly<Record<string,string>>={'expense replay differs':'record_changed','expense draft changed':'record_changed','expense period locked; explicit deferral required':'period_locked','ad spend period locked':'period_locked','manual spend replay differs':'record_changed','manual base not permitted':'not_permitted','manual base already recorded for this day: use an adjustment':'duplicate_record','adjustment requires existing base':'invalid_state','correction ledger source disabled':'invalid_state','expense ledger source disabled':'invalid_state','expense_payment ledger source disabled':'invalid_state','journal_reversal ledger source disabled':'invalid_state'};
  it.skipIf(!integrated).each(cases)('pins server source %s / %s (integration only)',(file,detail,copy)=>{
    expect(EXPENSE_CONFLICTS[detail]).toBe(copy);
    const reason=REASONS[detail];expect(reason,'reason for '+detail).toBeDefined();
    expect(readFileSync(root+file,'utf8')).toContain("conflict('"+detail+"','"+reason+"')");
  });
});

describe('ad spend commit conflict',()=>{it('has a safe Arabic message',()=>{expect(EXPENSE_CONFLICTS['ad spend changed; retry exact request']).toMatch(/اتغيّر/);});});
