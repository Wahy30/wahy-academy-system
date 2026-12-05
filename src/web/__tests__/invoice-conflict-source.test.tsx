import { existsSync,readFileSync } from 'node:fs';
import { describe,it,expect,vi,afterEach } from 'vitest';
import { api } from '../api';
import { CREATE_CONFLICTS,CONFIRM_CONFLICTS } from '../../modules/billing/ui/invoice/client';
const root='src/modules/billing/',integrated=existsSync(root+'finance-api.ts')||existsSync(root+'finance-invoice.ts');
const cases=[['finance-invoice.ts','invoice draft replay differs',CREATE_CONFLICTS,'بيانات إعادة الحفظ أو الحساب مختلفة عن الطلب الأصلي. راجع المسودة المحفوظة. مفيش مفتاح بديل هيتعمل تلقائيًا.'],['invoice-issuance.ts','invoice period already issued',CONFIRM_CONFLICTS,'الفاتورة متصدرتش: فيه فاتورة للأسرة في فترة متداخلة. راجع الفواتير الصادرة، ولو عايز تصدر فترة مختلفة الغي المسودة وابدأ بفترة تانية.'],['ledger-legacy.ts','invoice ledger source disabled',CONFIRM_CONFLICTS,'تسجيل الفواتير في دفتر الحسابات مقفول دلوقتي، فالفاتورة متصدرتش. المالك يقدر يشغّله من «إعدادات الحسابات» ← «مصادر دفتر الحسابات».']] as const;
afterEach(()=>vi.unstubAllGlobals());
describe('invoice conflict message contract',()=>{
  it.each(cases)('maps %s / %s to fixed Arabic only',async(_file,detail,map,copy)=>{
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({error:{code:'conflict',message:detail}}),{status:409})));
    await expect(api('POST','/billing/invoice-drafts',{},undefined,map)).rejects.toMatchObject({status:409,code:'conflict',safeConflictMessage:copy});
  });
  // كود السبب المتوقع لكل حالة بالاسم (العقد الجديد: نفس الرسالة + reason)
  const REASONS:Readonly<Record<string,string>>={'invoice draft replay differs':'record_changed','invoice period already issued':'duplicate_record','invoice ledger source disabled':'invalid_state'};
  it.skipIf(!integrated).each(cases)('pins server source %s / %s (integration only)',(file,detail,map,copy)=>{
    expect((map as Readonly<Record<string,string>>)[detail]).toBe(copy);
    const reason=REASONS[detail];expect(reason,'reason for '+detail).toBeDefined();
    expect(readFileSync(root+file,'utf8')).toContain("conflict('"+detail+"','"+reason+"')");
  });
});
