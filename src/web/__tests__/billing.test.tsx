import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Billing } from '../../modules/billing/ui/Billing';
import { PaymentForm } from '../../modules/billing/ui/PaymentForm';
import { canOpenPage } from '../access';
import { PanelHost } from '../shell/ControlPanel';
import type { Me } from '../api';
import { billingGaps, decide, invoices, record, requests, type Draft, type Invoice, type PaymentRequest } from '../../modules/billing/ui/client';
import { moneyText, parseMinor, splitMatches } from '../../modules/billing/ui/money';
import { visible } from './bidi-text';
const id='01ARZ3NDEKTSV4RRFFQ69G5FAV',family='01ARZ3NDEKTSV4RRFFQ69G5FAW',payment='01ARZ3NDEKTSV4RRFFQ69G5FAX';
const owner:Me={user:{id:'fictional-owner',name:'مالك تجريبي',username:'fake',role:'owner',totp_enabled:true,mfa_required:true},permissions:['billing.read','billing.recordPayment','settings.manage']};
const sales:Me={...owner,user:{...owner.user,id:'fictional-sales',role:'sales'},permissions:['billing.recordPayment','families.read']};
const invoice:Invoice={id,family_id:family,period_start:'2026-11-01',period_end:'2026-12-01',due_date:'2026-11-10',currency:'USD',total:4800,status:'partial',reference:'INV-Q69G5FAV'};
const response=(data:unknown)=>new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});
const noDrafts=(f:(url:string)=>Response|Promise<Response>)=>vi.fn(async(url:string)=>url.includes('/billing/invoice-drafts')?response({rows:[]}):f(url));
describe('billing screen pilot',()=>{
  let host:HTMLDivElement,root:Root;
  beforeEach(()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');document.body.append(host);root=createRoot(host);});
  afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
  const waitForToolbar = () => vi.waitFor(async () => {
    await act(async () => {});
    expect(host.querySelector('.wahy-odoo-panel input[type="search"]')).toBeTruthy();
  });
  it('converts exact minor units and never negative zero',()=>{expect(parseMinor('48٫01')).toBe(4801);expect(parseMinor('0.009')).toBeNull();expect(parseMinor('90071992547409.91')).toBe(Number.MAX_SAFE_INTEGER);expect(parseMinor('90071992547409.92')).toBeNull();expect(parseMinor('-0')).toBeNull();expect(moneyText(-0,'EGP')).toBe(moneyText(0,'EGP'));expect(moneyText(4800,'USD')).toContain('USD');expect(moneyText(1.2,'USD')).toBe('مش متاح');expect(splitMatches(4800,[{invoice_id:id,amount:4800}])).toBe(true);expect(splitMatches(4800,[{invoice_id:id,amount:2400},{invoice_id:id,amount:2400}])).toBe(false);});
  it('hides the page and reads for sales and aggregate-only actors',async()=>{const fetch=vi.fn();vi.stubGlobal('fetch',fetch);expect(canOpenPage(sales,'billing')).toBe(false);expect(canOpenPage({...sales,user:{...sales.user,role:'marketing'},permissions:['billing.revenueAggregate']},'billing')).toBe(false);await act(async()=>root.render(<Billing me={sales}/>));expect(fetch).not.toHaveBeenCalled();await expect(invoices(sales,new AbortController().signal)).rejects.toMatchObject({status:403});});
  it('renders actual amounts and status, with explicit missing data',async()=>{const fetch=noDrafts(()=>response({rows:[invoice],next_cursor:null}));vi.stubGlobal('fetch',fetch);await act(async()=>root.render(<Billing me={owner}/>));expect(host.textContent).toContain(moneyText(4800,'USD'));expect(host.textContent).toContain('مسددة جزئيًا');expect(host.textContent).toContain('الرصيد مش متاح');expect(billingGaps.remaining(invoice)).toBeNull();expect(fetch.mock.calls.filter(c=>!String(c[0]).includes('/billing/invoice-drafts'))).toHaveLength(1);});
  it('opens InvoiceLifecycle from the invoice row without opening the invoice page', async () => {
    const fetch = noDrafts(url => url.endsWith('/document')
      ? response({ invoice: { ...invoice, subtotal: 4800, discount_total: 0 }, family_name: null, paid_amount: 0,
        lines: [{ subscription_id: id, amount: 4800, discount_amount: 0, child_name: null, package_key: null }] })
      : response({ rows: [invoice], next_cursor: null }));
    vi.stubGlobal('fetch', fetch);
    await act(async () => root.render(<Billing me={owner} />));
    expect(host.querySelectorAll('.lv-table thead th')).toHaveLength(7); // + عمود «#» (طلب أحمد 5 ديسمبر)
    const originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
    const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close');
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', ''); } });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open'); } });
    try {
      await act(async () => host.querySelector<HTMLButtonElement>('.billing-return-to-draft')!.click());
      expect(host.querySelector('dialog[open]')?.getAttribute('aria-label')).toBe('إرجاع الفاتورة لمسودة');
      expect(fetch.mock.calls.some(([url]) => url.endsWith(`/billing/invoices/${id}/document`))).toBe(true);
      expect(fetch.mock.calls.some(([url]) => url.endsWith(`/billing/invoices/${id}/page`))).toBe(false);
    } finally {
      await act(async () => root.render(null));
      if (originalShow) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', originalShow);
      else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
      if (originalClose) Object.defineProperty(HTMLDialogElement.prototype, 'close', originalClose);
      else Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
    }
  });
  it('provides desktop tables and mobile row cards with labelled values, actions and one gap note',async()=>{
    const row:PaymentRequest={id,family_id:family,amount:4800,currency:'USD',paid_at:'2026-11-12T12:00:00.000Z',status:'pending',created_by:'user:fictional-other',reason_code:null,confirmed_payment_id:null,allocations:[{invoice_id:id,amount:4800}]};
    const fetch=vi.fn(async(url:string)=>url.includes('/billing/invoice-drafts')?response({rows:[]}):response({rows:url.includes('/billing/payment-requests')?[row]:url.includes('/billing/payments')?[{id:payment,family_id:family,kind:'payment',amount:4800,currency:'USD',paid_at:row.paid_at}]:[invoice,{...invoice,id:payment,reference:'INV-Q69G5FAX'}],next_cursor:null}));vi.stubGlobal('fetch',fetch);
    await act(async()=>root.render(<Billing me={owner}/>));
    const cards=()=>Array.from(host.querySelectorAll('.billing-mobile-rows .billing-row-card'));
    const labels=(card:Element)=>Array.from(card.querySelectorAll('dt')).map(d=>d.textContent);
    // التابات بقت في شريط القسم العلوي بس (قرار أحمد 4 ديسمبر)؛ التبديل بييجي من الراوت
    const click=async(label:string)=>{await act(async()=>root.render(<Billing me={owner} initialTab={label==='المدفوعات'?'payments':'requests'}/>));await act(async()=>{});};
    const table=()=>host.querySelector('.lv-table');expect(table()?.getAttribute('aria-label')).toBe('الفواتير');
    // الليست الموحد: صف واحد لكل فاتورة، والكروت للكانبان على الموبايل بس
    expect(host.querySelectorAll('.lv-table tbody tr')).toHaveLength(2);
    expect(host.textContent).not.toContain(id);expect(host.textContent).toContain('فاتورة INV-Q69G5FAV');
    expect(host.querySelectorAll('.lv-table thead th input[type="checkbox"]')).toHaveLength(1);
    expect(host.querySelector('.billing-table-note')?.textContent).toContain('الرصيد مش متاح');
    await click('المدفوعات');expect(host.querySelector('.billing-desktop-rows table')?.getAttribute('aria-label')).toBe('المدفوعات');expect(labels(cards()[0]!)).toEqual(['رقم الدفعة','المبلغ','تاريخ الدفع (القاهرة)','النوع']);expect(host.querySelector('.billing-list-heading button')?.textContent).toBe('تحديث');expect(cards()[0]?.querySelector('footer button')?.textContent).toBe('عرض التخصيص');
    await click('طلبات الدفع');expect(host.querySelector('.billing-desktop-rows table')?.getAttribute('aria-label')).toBe('طلبات الدفع');expect(labels(cards()[0]!)).toEqual(['المبلغ','تاريخ الدفع (القاهرة)','الحالة']);expect(Array.from(cards()[0]!.querySelectorAll('footer button')).map(b=>b.textContent)).toEqual(['التفاصيل','تأكيد','رفض']);
  });
  it('shows open drafts as «مسودة» rows with no number (a draft has no invoice number) and keeps them out of the invoice counts',async()=>{
    const draftId='01ARZ3NDEKTSV4RRFFQ69G5FB1';
    const fetch=vi.fn(async(url:string)=>url.includes('/billing/invoice-drafts')?response({rows:[{id:draftId,family_id:family,family_name:'أسرة مسودة',due_date:'2026-12-10',currency:'USD',total:9000,status:'draft'}]}):response({rows:[{...invoice,status:'open'}],next_cursor:null}));vi.stubGlobal('fetch',fetch);
    await act(async()=>root.render(<PanelHost page="billing" args={{}} onNavigate={()=>{}}><Billing me={owner}/></PanelHost>));
    expect(host.textContent).toContain('أسرة مسودة');expect(host.textContent).toContain('مسودة');expect(host.textContent).not.toContain('INV-'+draftId.slice(-8));expect(host.textContent).toContain('لسه ما اتحسبش');expect(host.textContent).not.toContain('مسودة، لسه ما اتحسبش');expect(host.textContent).not.toContain(draftId);
    // المسودة صف في نفس الليست (مش كارت ولا عدّاد فوق الجدول)، والفلتر السريع في شريط التحكم
    expect(host.querySelectorAll('.lv-table tbody tr')).toHaveLength(2);
    await waitForToolbar();
    const chips=[...host.querySelectorAll<HTMLButtonElement>('.wahy-odoo-filter-chip')].map(b=>b.textContent);
    expect(chips).toEqual(['الكل','غير مسددة','مسددة جزئيًا','مسددة','مسودات','ملغاة','مراجعة مطلوبة']);
    const draftChip=[...host.querySelectorAll<HTMLButtonElement>('.wahy-odoo-filter-chip')].find(b=>b.textContent==='مسودات')!;
    await act(async()=>draftChip.click());await act(async()=>{});
    expect(host.textContent).toContain('أسرة مسودة');expect(host.textContent).not.toContain('فتح الفاتورة / صورة');
  });
  it('a family without a name reads «أسرة بدون اسم» on the invoice and payment cards, never «غير متاح»',async()=>{
    const meF:Me={...owner,permissions:[...owner.permissions,'families.read']};
    const fam={id:family,parent_name:null,source_key:'',stage_key:'new',priority:null,next_step:'',next_step_at:'',assignee_id:'fictional-owner',out_of_market:false,contact_opt_out:false,ads_opt_out:false,timezone:null,updated_at:'2026-11-01T00:00:00.000Z'};
    const fetch=vi.fn(async(url:string)=>url.includes('/billing/invoice-drafts')?response({rows:[]}):url.includes('/families')?response({families:[fam],next_cursor:null}):response({rows:url.includes('/billing/payments')?[{id:payment,family_id:family,kind:'payment',amount:4800,currency:'USD',paid_at:'2026-11-12T12:00:00.000Z'}]:[{...invoice,family_name:null}],next_cursor:null}));
    vi.stubGlobal('fetch',fetch);
    await act(async()=>root.render(<Billing me={meF}/>));await act(async()=>{});
    const famCells=()=>Array.from(host.querySelectorAll('.billing-family')).map(e=>e.textContent);
    expect(famCells().some(h=>h==='أسرة بدون اسم')).toBe(true);expect(famCells().some(h=>h?.includes('مش متاح'))).toBe(false);
    await act(async()=>root.render(<Billing me={meF} initialTab="payments"/>));await act(async()=>{});
    expect(famCells().some(h=>h==='أسرة بدون اسم')).toBe(true);expect(famCells().some(h=>h?.includes('مش متاح'))).toBe(false);
  });
  it('family name on cards: stored record first; erased/unnamed/unknown are three different words',async()=>{
    const meF:Me={...owner,permissions:[...owner.permissions,'families.read']};
    const famDir={id:family,parent_name:null,source_key:'',stage_key:'new',priority:null,next_step:'',next_step_at:'',assignee_id:'fictional-owner',out_of_market:false,contact_opt_out:false,ads_opt_out:false,timezone:null,updated_at:'2026-11-01T00:00:00.000Z'};
    const famB='01ARZ3NDEKTSV4RRFFQ69G5FB2',famC='01ARZ3NDEKTSV4RRFFQ69G5FB3',famD='01ARZ3NDEKTSV4RRFFQ69G5FB4';
    const inv2='01ARZ3NDEKTSV4RRFFQ69G5FC2',inv3='01ARZ3NDEKTSV4RRFFQ69G5FC3',inv4='01ARZ3NDEKTSV4RRFFQ69G5FC4';
    const rows=[
      {...invoice,family_name:null,family_name_state:'unnamed'},
      {...invoice,id:inv2,family_id:famB,family_name:'اسم من سجل الفاتورة',family_name_state:'named'},
      {...invoice,id:inv3,family_id:famC,family_name:null,family_name_state:'erased'},
      {...invoice,id:inv4,family_id:famD,family_name:null},
    ];
    const fetch=vi.fn(async(url:string)=>url.includes('/billing/invoice-drafts')?response({rows:[]}):url.includes('/families')?response({families:[famDir],next_cursor:null}):response({rows,next_cursor:null}));
    vi.stubGlobal('fetch',fetch);
    await act(async()=>root.render(<Billing me={meF}/>));await act(async()=>{});
    const famCells=()=>Array.from(host.querySelectorAll('.billing-family')).map(e=>e.textContent);
    // الاسم المخزن، حتى لو الأسرة مش في صفحة الدليل المحمّلة (الباجينيشن)
    expect(famCells()).toContain('اسم من سجل الفاتورة');
    // مجهولة الهوية ≠ بلا اسم ≠ الدليل لسه ما اتحمّلش/مش في الصفحة
    expect(famCells()).toContain('مخفي بطلب صاحبه');
    // صف واحد لكل فاتورة في الليست الموحد
    expect(famCells().filter(h=>h==='أسرة بدون اسم')).toHaveLength(1);
    expect(famCells().filter(h=>h==='مش متاح')).toHaveLength(1);
    expect(famCells().filter(h=>h==='مخفي بطلب صاحبه')).toHaveLength(1);
  });
  // Ahmed 2:20: the invoice title itself must be tappable — a draft opens the draft editor, an issued invoice opens its detail dialog.
  it('invoice titles are tappable: draft opens the editor, issued opens the detail dialog',async()=>{
    const draftId='01ARZ3NDEKTSV4RRFFQ69G5FB2',spy=vi.fn();
    const fetch=vi.fn(async(url:string)=>url.includes('/billing/invoice-drafts')?response({rows:[{id:draftId,family_id:family,family_name:'أسرة مسودة',due_date:'2026-12-10',currency:'USD',total:9000,status:'draft'}]}):response({rows:[{...invoice,status:'open'}],next_cursor:null}));vi.stubGlobal('fetch',fetch);
    await act(async()=>root.render(<Billing me={owner} onOpenDraftEditor={spy}/>));
    const headings=()=>Array.from(host.querySelectorAll<HTMLButtonElement>('button.billing-heading-link'));
    const draftLink=headings().find(b=>b.textContent==='أسرة مسودة');expect(draftLink).toBeDefined();
    await act(async()=>draftLink!.click());expect(spy).toHaveBeenCalledWith(family,draftId);
    const issuedLink=headings().find(b=>b.textContent==='مش متاح');expect(issuedLink).toBeDefined();
    HTMLDialogElement.prototype.showModal||=function(this:HTMLDialogElement){this.setAttribute('open','');};HTMLDialogElement.prototype.close||=function(this:HTMLDialogElement){this.removeAttribute('open');};
    await act(async()=>issuedLink!.click());
    expect(window.location.hash).toBe('#/billing/'+id);
  });
  it('sales form never calls invoice or payment lists',async()=>{const fetch=vi.fn();vi.stubGlobal('fetch',fetch);await act(async()=>root.render(<PaymentForm me={sales} mode="request" fixedFamily={{id:family,parent_name:'أسرة تجريبية'}}/>));expect(host.textContent).toContain('اختيار الفواتير للمبيعات لسه غير متاح');expect(host.textContent).toContain('وسيلة الدفع');expect(fetch).not.toHaveBeenCalled();await expect(requests(sales,new AbortController().signal)).rejects.toMatchObject({status:403});});

  // شريط التحكم على شاشة الفواتير: بحث برقم الفاتورة، فلاتر سريعة بدل كروت العدادات، تجميع حقيقي، وندّافة 1-80 / الإجمالي.
  it('invoices control panel: reference search, quick filters, real grouping, pager with the total',async()=>{
    const second = { ...invoice, id: payment, reference: 'INV-Q69G5FAX', status: 'paid' };
    const fetch = noDrafts(url => {
      const query = new URL(url, 'https://example.test').searchParams;
      return response(query.has('reference') ? { rows: [second], next_cursor: null, total: 1 }
        : { rows: [invoice, second], next_cursor: null, total: 183 });
    });
    vi.stubGlobal('fetch',fetch);
    await act(async()=>root.render(<PanelHost page="billing" args={{}} onNavigate={()=>{}}><Billing me={owner}/></PanelHost>));
    await waitForToolbar();
    expect(host.querySelectorAll('.control-panel, .wahy-odoo-panel')).toHaveLength(1);
    const panel=host.querySelector('.wahy-odoo-panel')!;
    expect(panel.textContent).not.toContain('المفضلة');
    expect(panel).not.toBeNull();
    expect(panel.textContent).toContain('بحث برقم الفاتورة');
    expect([...panel.querySelectorAll('.wahy-odoo-filter-chip')].map(b=>b.textContent)).toEqual(['الكل','غير مسددة','مسددة جزئيًا','مسددة','مسودات','ملغاة','مراجعة مطلوبة']);
    // كروت العدادات القديمة اتشالت من الصفحة
    expect(host.querySelector('.billing-summary')).toBeNull();
    expect(host.querySelector('.billing-filter-bar, .billing-list-heading select')).toBeNull();
    // الندّافة: من-إلى من الإجمالي على نفس الفلاتر (شكل أودو §5)
    expect(visible(panel.querySelector('.wahy-odoo-range')?.textContent)).toBe('1-2 من 183');
    // الترتيب في العربي: الحاوية rtl والأرقام معزولة ltr، وإلا النطاق بيتقلب (QA 5 ديسمبر)
    expect(panel.querySelector('.wahy-odoo-range')?.getAttribute('dir')).toBe('rtl');
    // المدى الرقمي معزول بـLRI/PDI جوه نص عربي (طلب أحمد 5 ديسمبر) — الترتيب مبيقلبش.
 expect(panel.querySelector('.wahy-odoo-range')?.textContent).toContain('\u2066');
    // تجميع حقيقي: اختيار «حالة السداد» بيرسم رؤوس مجموعات
    const group=panel.querySelector('.control-panel-filter-options select') as HTMLSelectElement;
    expect([...group.querySelectorAll('option')].map(o=>o.textContent)).toEqual(['بدون تجميع','حالة السداد','العملة']);
    await act(async()=>{group.value='status';group.dispatchEvent(new Event('change',{bubbles:true}));});await act(async()=>{});
    // رأس المجموعة بعدّادها: «الاسم (العدد)» — مواصفة أودو §3
    const heads=[...host.querySelectorAll('.lv-group-row td')].map(td=>td.textContent);
    expect(heads).toEqual(['مسددة جزئيًا (1)','مسددة (1)']);
    // البحث بيروح للسيرفر برقم الفاتورة الكامل
    const search=panel.querySelector('input[type="search"]') as HTMLInputElement;
    // React بيسجّل قيمة الحقل، فلازم setter الأصلي عشان onChange يتحسب
    const setValue=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!;
    await act(async()=>{setValue.call(search,'inv-Q69G5FAX');search.dispatchEvent(new Event('input',{bubbles:true}));});await act(async()=>{});
    expect(fetch.mock.calls.map(c=>String(c[0])).some(u=>u.includes('reference=INV-Q69G5FAX'))).toBe(true);
    expect(visible(panel.querySelector('.wahy-odoo-range')?.textContent)).toBe('1-1 من 1');
    // قايمة الفلاتر تتقفل بعد ما يختار فلتر (طلب أحمد 5 ديسمبر) — في الكومبوننت المشترك نفسه
    const menu = panel.querySelector('details.control-panel-filter-menu') as HTMLDetailsElement;
    menu.open = true;
    const all = [...panel.querySelectorAll('.wahy-odoo-filter-chip')].find(b => b.textContent === 'الكل') as HTMLButtonElement;
    await act(async () => all.click());
    expect(menu.open).toBe(false);
  });
  it('shows historical allocation gap without calling a fictional endpoint',async()=>{const fetch=vi.fn(async(url:string)=>url.includes('/billing/invoice-drafts')?response({rows:[]}):response({rows:url.includes('/billing/payments')?[{id:payment,family_id:family,kind:'payment',amount:4800,currency:'USD',paid_at:'2026-11-12T12:00:00.000Z'}]:[invoice],next_cursor:null}));vi.stubGlobal('fetch',fetch);await act(async()=>root.render(<Billing me={owner}/>));const click=async(label:string)=>{const b=Array.from(host.querySelectorAll('button')).find(b=>b.textContent===label);expect(b).toBeDefined();await act(async()=>b!.click());};await act(async()=>root.render(<Billing me={owner} initialTab="payments"/>));await act(async()=>{});await click('عرض التخصيص');expect(host.textContent).toContain('تفاصيل تخصيص الدفعات السابقة');expect(fetch.mock.calls.filter(c=>!String(c[0]).includes('/billing/invoice-drafts'))).toHaveLength(2);});
  it('the payments tab says who can record a payment instead of hiding it silently',async()=>{
    const accountant:Me={...owner,user:{...owner.user,id:'fictional-accountant',role:'accountant'},permissions:['billing.read']};
    const fetch=vi.fn(async(url:string)=>url.includes('/billing/invoice-drafts')?response({rows:[]}):response({rows:[],next_cursor:null}));
    vi.stubGlobal('fetch',fetch);
    await act(async()=>root.render(<Billing me={accountant} initialTab="payments"/>));
    await act(async()=>{});
    expect(host.textContent).toContain('تسجيل الدفعات متاح للمالك والإدارة');
    await act(async()=>root.render(<Billing me={owner} initialTab="payments"/>));
    await act(async()=>{});
    expect(host.textContent).not.toContain('تسجيل الدفعات متاح للمالك والإدارة');
  });
  it('forbids self-decision and sales decision before fetching',async()=>{const row:PaymentRequest={id,family_id:family,amount:4800,currency:'USD',paid_at:'2026-11-12T12:00:00.000Z',status:'pending',created_by:'user:'+owner.user.id,reason_code:null,confirmed_payment_id:null,allocations:[{invoice_id:id,amount:4800}]};const fetch=vi.fn();vi.stubGlobal('fetch',fetch);await expect(decide(owner,row,'confirm',{},new AbortController().signal)).rejects.toMatchObject({status:403});await expect(decide(sales,row,'reject',{reason_code:'other'},new AbortController().signal)).rejects.toMatchObject({status:403});expect(fetch).not.toHaveBeenCalled();});
  it('record requires admin and validates allocation acknowledgement',async()=>{const draft:Draft={family_id:family,amount:4800,currency:'USD',paid_at:'2026-11-12T12:00:00.000Z',idempotency_key:'00000000-0000-4000-8000-000000000001',allocations:[{invoice_id:id,amount:4800}]};const fetch=vi.fn(async()=>response({payment_id:payment,amount:4800,currency:'USD',allocations:[{invoice_id:id,amount:4700,status:'paid'}]}));vi.stubGlobal('fetch',fetch);await expect(record(sales,draft,new AbortController().signal)).rejects.toMatchObject({status:403});expect(fetch).not.toHaveBeenCalled();await expect(record(owner,draft,new AbortController().signal)).rejects.toMatchObject({status:500});});
});
