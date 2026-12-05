// كشف حساب الأسرة (أحمد 5 ديسمبر، المجموعة 1): الشاشة بتعرض الفواتير والرصيد لكل عملة، وبتفتح صورة الفاتورة.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLE_GRANTS } from '../../../../contracts/permissions';
import type { Me, Role } from '../../../../web/api';
import { FamilyStatement } from '../FamilyStatement';
const id='01M92EH7ZC7RTAJE1ZBC6T36RQ';
const me=(role:Role):Me=>({user:{id:'u_owner',name:'مالك تجريبي',username:'fictional',role,totp_enabled:true,mfa_required:false},permissions:Object.keys(ROLE_GRANTS[role])});
const response=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
const body={family:{id,name:'أسرة تجريبية',state:'named'},
  invoices:[{id:'01M92EH7ZC7RTAJE1ZBC6T36R1',reference:'INV/2026/00001',period_start:'2026-01-01',period_end:'2026-02-01',due_date:'2026-01-05',posted_on:'2026-01-02',currency:'USD',total:900,status:'partial',cash:300,credit:0,allocated:300,remaining:600},
    {id:'01M92EH7ZC7RTAJE1ZBC6T36R4',reference:'INV/2026/00002',period_start:'2027-01-01',period_end:'2027-02-01',due_date:'2027-01-05',posted_on:'2026-01-02',currency:'USD',total:500,status:'open',cash:0,credit:0,allocated:0,remaining:500}],
  payments:[{id:'01M92EH7ZC7RTAJE1ZBC6T36R2',reference:'PAY/2026/00001',paid_at:'2026-01-03T10:00:00.000Z',amount:300,currency:'USD',kind:'payment',reversed:false}],
  credit_notes:[],refunds:[],
  reversals:[{id:'01M92EH7ZC7RTAJE1ZBC6T36R3',payment_reference:'PAY/2026/00009',created_at:'2026-01-04T09:00:00.000Z',amount:300,currency:'USD',mode:'cash_correction',reason_code:'recording_error',reversal_reason:'الدفعة اتسجلت على الأسرة الغلط'}],
  totals:[{currency:'USD',invoiced:900,paid:300,credited:0,remaining:600,refunds:0,reversals:300}],truncated:false};
describe('family statement',()=>{
  let root:Root,host:HTMLDivElement,transport:ReturnType<typeof vi.fn>;
  beforeEach(()=>{
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');document.body.append(host);root=createRoot(host);
    transport=vi.fn(async (url:string)=>{
      const u=new URL(url,'https://example.invalid');
      if(u.pathname==='/api/billing/families/'+id+'/statement')return response(body);
      return response({error:{code:'not_found',message:'x'}},404);
    });vi.stubGlobal('fetch',transport);
  });
  afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.restoreAllMocks();vi.unstubAllGlobals();});
  const render=async(node:React.ReactNode)=>{await act(async()=>root.render(node));};
  const settle=async()=>{await act(async()=>{await new Promise(r=>setTimeout(r,0));});};
  it('shows the balance, the invoice and the payment, and opens the invoice image',async()=>{
    const open=vi.fn();
    await render(<FamilyStatement me={me('owner')} familyId={id} onOpenInvoice={open}/>);
    await settle();
    const text=host.textContent??'';
    expect(text).toContain('كشف حساب الأسرة');
    expect(text).toContain('إجمالي المفوتر');
    expect(text).toContain('9.00 USD');
    expect(text).toContain('INV/2026/00001');
    expect(text).toContain('PAY/2026/00001');
    expect(text).toContain('الدولار الأمريكي');
    // الجنيه مش موجود في الاستجابة ← مفيش إجمالي جنيه على الشاشة، ومفيش جمع بين العملتين.
    expect(text).not.toContain('الجنيه المصري');
    // عكس الدفعة حركة مستقلة: بيتعرض بسطر وبمبلغه، ومابيغيّرش المتبقي ولا المحصّل.
    expect(text).toContain('عكس الدفعات');
    expect(text).toContain('عكس دفعات (حركة مستقلة)');
    expect(text).toContain('PAY/2026/00009');
    expect(text).toContain('تصحيح: الدفعة متحسبش خالص');
    expect(text).toContain('الدفعة اتسجلت على الأسرة الغلط');
    expect(text).toContain('6.00 USD');
    // عمود الفترة وتاريخ الترحيل وشارة «مستقبلي» وسطر الملخص (قرار 5 ديسمبر).
    expect(text).toContain('تاريخ الترحيل');
    expect(text).toContain('مستقبلي');
    expect(text).toContain('منها فاتورة واحدة لفترات مستقبلية');
    expect(text).toContain('5.00 USD');
    const invoiceButton=[...host.querySelectorAll('button')].find(b=>b.textContent==='INV/2026/00001');
    expect(invoiceButton).toBeDefined();
    await act(async()=>invoiceButton!.click());
    expect(open).toHaveBeenCalledWith('01M92EH7ZC7RTAJE1ZBC6T36R1');
  });
  it('renders nothing and asks for nothing when the account cannot read billing',async()=>{
    await render(<FamilyStatement me={me('sales')} familyId={id}/>);
    await settle();
    expect(host.textContent).toBe('');
    expect(transport).not.toHaveBeenCalled();
  });
});

// QA (جيميناي 5 ديسمبر): عدد بنود كارت الإجماليات متغير (5 أو 6 أو 7)، فشبكة ثابتة بعمودين أو 5 أعمدة
// بتسيب بند لوحده في صف بجنبه فراغ. القاعدة: auto-fit على أقل عرض مفيد، فالصفوف بتتملى لوحدها.
it('كروت إجماليات الكشف: شبكة auto-fit مفيش فيها بند لوحده في صف', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync('src/modules/billing/ui/billing.css', 'utf8');
  const style = document.createElement('style'); style.textContent = css; document.head.append(style);
  try {
    const rules = [...style.sheet!.cssRules] as CSSRule[];
    const base = rules.find((r) => r.type === 1 && (r as CSSStyleRule).selectorText === '.family-statement-total .sales-details') as CSSStyleRule;
    expect(base.style.getPropertyValue('grid-template-columns')).toBe('repeat(auto-fit, minmax(min(100%, 11rem), 1fr))');
    // ومفيش أي قاعدة تانية بتثبت عدد الأعمدة لكارت الإجماليات
    const fixed = rules.filter((r) => r.cssText.includes('.family-statement-total .sales-details') && /repeat\(\s*\d/.test(r.cssText));
    expect(fixed).toEqual([]);
  } finally { style.remove(); }
});

