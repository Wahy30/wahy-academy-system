import { act } from 'react';
import { createRoot,type Root } from 'react-dom/client';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { Expenses } from '../../modules/billing/ui/Expenses';
import { adGrant,expenseGrant,categories,accounts,execute,readExpense,parseSpendMinor,validDay,type ExpenseFacts } from '../../modules/billing/ui/expense-client';
import { moneyText } from '../../modules/billing/ui/money';
import { canOpenPage } from '../access';
import { ROLE_GRANTS } from '../../contracts/permissions';
import type { Me,Role } from '../api';
const id='01ARZ3NDEKTSV4RRFFQ69G5FAV',journal='01ARZ3NDEKTSV4RRFFQ69G5FAW',account='01ARZ3NDEKTSV4RRFFQ69G5FAX',entry='01ARZ3NDEKTSV4RRFFQ69G5FAY',key='00000000-0000-4000-8000-000000000001',day='2020-01-01';
const actor=(role:Role):Me=>({user:{id:'fictional-'+role,name:'تجريبي',username:'fake',role,totp_enabled:true,mfa_required:true},permissions:Object.keys(ROLE_GRANTS[role])});
const facts:ExpenseFacts={category_code:'demo_operations',currency:'USD',amount:4801,expense_date:day,payee_label:'software_provider',description:'software_subscription',receipt_ref:null};
const catalog={can_manage:true,rows:[{code:facts.category_code,label:'تصنيف تجريبي'}]},adCatalog={can_enter_manual:true,rows:[{id:account,label:'حساب تجريبي',currency:'EGP',sync_start_date:null}]};
const response=(v:unknown,status=200)=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json'}});
const failure=(status:number,code:string)=>response({error:{code,message:'FICTIONAL_PRIVATE_ERROR'}},status);
const signal=()=>new AbortController().signal;
const baseRow={...facts,expense_id:id,version:1,status:'draft',journal_id:null,posting_date:null};
const read=(patch:Record<string,unknown>={},payment:Record<string,unknown>={})=>({expense:{...baseRow,...patch},payment_status:null,paid_amount:null,outstanding:null,...payment});
function deferred<T>(){let resolve!:(v:T)=>void;const promise=new Promise<T>(r=>resolve=r);return {promise,resolve};}
describe('expense screen, proposed endpoints only',()=>{
 let host:HTMLDivElement,root:Root;
 beforeEach(()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);vi.stubGlobal('crypto',{randomUUID:()=>key});host=document.createElement('div');document.body.append(host);root=createRoot(host);});
 afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
 const render=async(me=actor('owner'))=>{await act(async()=>root.render(<Expenses me={me}/>));};
 const button=(label:string)=>Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(b=>b.textContent===label);
 const click=async(label:string)=>{const b=button(label);expect(b).toBeDefined();expect(b!.disabled).toBe(false);await act(async()=>b!.click());};
 const field=(label:string)=>Array.from(host.querySelectorAll('label')).find(l=>l.firstChild?.textContent===label)?.querySelector<HTMLInputElement|HTMLSelectElement>('input,select');
 async function value(label:string,v:string){const el=field(label);expect(el).toBeTruthy();const select=el instanceof HTMLSelectElement,proto=select?HTMLSelectElement.prototype:HTMLInputElement.prototype;await act(async()=>{Object.getOwnPropertyDescriptor(proto,'value')!.set!.call(el,v);el!.dispatchEvent(new Event(select?'change':'input',{bubbles:true}));});}
 async function fillExpense(){await value('تصنيف المصروف',facts.category_code);await value('الجهة المستفيدة',facts.payee_label);await value('العملة',facts.currency);await value('المبلغ','48٫01');await value('تاريخ المصروف (القاهرة)',day);await value('وصف المصروف',facts.description);}
 async function prepareExpense(){await fillExpense();await click('مراجعة المصروف');expect(host.querySelector('.expense-review .billing-money')?.textContent).toBe(moneyText(facts.amount,facts.currency));}
 async function fillAd(kind:'base'|'adjustment',amount:string){await value('الحساب الإعلاني',account);await value('اليوم (القاهرة)',day);await value('نوع السجل',kind);await value('المبلغ',amount);if(kind==='adjustment')await value('سبب التسوية','platform_credit');}
 it.each(['owner','admin','marketing','sales','coordinator','teacher'] as const)('restricts navigation and service access for %s',async role=>{
  const me=actor(role),fetch=vi.fn(async()=>response(catalog));vi.stubGlobal('fetch',fetch);
  expect(canOpenPage(me,'expenses')).toBe(role==='owner'||role==='admin');expect(expenseGrant(me)).toBe(role==='owner'||role==='admin');expect(adGrant(me)).toBe(role==='owner');
  if(!expenseGrant(me)){await render(me);await expect(categories(me,signal())).rejects.toMatchObject({status:403});expect(fetch).not.toHaveBeenCalled();}
  if(role!=='owner'){await expect(accounts(me,signal())).rejects.toMatchObject({status:403});expect(fetch).not.toHaveBeenCalled();}
 });
 it('rejects missing payment grant and the marketing grant alone',async()=>{
  const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
  for(const me of [{...actor('owner'),permissions:['payroll.manage']},{...actor('admin'),permissions:['payroll.manage']},{...actor('marketing'),permissions:['adSpend.manage','adSpend.read','billing.recordPayment','payroll.manage']}]){expect(canOpenPage(me,'expenses')).toBe(false);await expect(execute(me,{kind:'create',facts,key},signal())).rejects.toMatchObject({status:403});}
  expect(fetch).not.toHaveBeenCalled();
 });
 it('B8-14: untouched form switches tabs freely; a changed new expense asks, and «حفظ وانتقال» saves a draft only',async()=>{
  const fetch=vi.fn(async(url:string,init?:RequestInit)=>url.endsWith('expense-categories')?response(catalog):url.endsWith('/accounts')?response(adCatalog):init?.method==='POST'?response({expense_id:id,version:1}):response(read()));vi.stubGlobal('fetch',fetch);await render();
  await click('الصرف الإعلاني');expect(host.textContent).not.toContain('في تغييرات لسه ما اتحفظتش');await click('المصروفات العامة');
  await fillExpense();await click('الصرف الإعلاني');expect(host.textContent).toContain('في تغييرات لسه ما اتحفظتش. تحفظها قبل ما تنتقل؟');
  await click('فضل هنا');expect(host.textContent).not.toContain('في تغييرات لسه ما اتحفظتش');expect(field('المبلغ')).toBeTruthy();
  await click('الصرف الإعلاني');await click('حفظ وانتقال');
  const posts=fetch.mock.calls.filter(([,i])=>i?.method==='POST');expect(posts).toHaveLength(1);expect(String(posts[0]![0])).not.toContain('confirm');
  expect(host.textContent).not.toContain('في تغييرات لسه ما اتحفظتش');expect(button('الصرف الإعلاني')?.getAttribute('aria-pressed')).toBe('true');
 });
 it('B8-14: editing a saved draft counts as changed; untouched edit leaves freely',async()=>{
  const fetch=vi.fn(async(url:string,init?:RequestInit)=>url.endsWith('expense-categories')?response(catalog):url.endsWith('/accounts')?response(adCatalog):init?.method==='POST'?response({expense_id:id,version:1}):response(read()));vi.stubGlobal('fetch',fetch);await render();
  await prepareExpense();await click('حفظ المسودة');await click('تعديل المسودة');
  await click('الصرف الإعلاني');expect(host.textContent).not.toContain('في تغييرات لسه ما اتحفظتش');await click('المصروفات العامة');
  await value('المبلغ','99');await click('الصرف الإعلاني');expect(host.textContent).toContain('في تغييرات لسه ما اتحفظتش. تحفظها قبل ما تنتقل؟');
  await click('فضل هنا');expect(field('المبلغ')).toBeTruthy();
 });
 it.each([403,404,'network'] as const)('shows unavailable, not an empty or editable form (%s)',async status=>{
  const fetch=vi.fn(async()=>{if(status==='network')throw Error('FICTIONAL_PRIVATE_ERROR');return failure(status,status===403?'forbidden':'not_found');});vi.stubGlobal('fetch',fetch);await render();expect(host.textContent).toContain('مش متاح حاليًا');expect(host.textContent).not.toContain('مفيش تصنيفات');expect(host.querySelector('form')).toBeNull();expect(host.textContent).not.toContain('FICTIONAL_PRIVATE_ERROR');
 });
 it('distinguishes loading, actual empty, invalid response and explicit denial',async()=>{
  const pending=deferred<Response>(),fetch=vi.fn(async()=>pending.promise);vi.stubGlobal('fetch',fetch);await render();expect(host.textContent).toContain('جاري التحميل');expect(host.querySelector('form')).toBeNull();
  await act(async()=>pending.resolve(response({can_manage:true,rows:[]})));expect(host.textContent).toContain('مفيش تصنيفات');expect(host.textContent).not.toContain('مش متاح حاليًا');
  fetch.mockImplementation(async()=>response({can_manage:true,rows:[{code:'bad!',label:'تجريبي'}]}));await act(async()=>root.render(<Expenses me={{...actor('owner'),user:{...actor('owner').user,id:'second-fake'}}}/>));expect(host.querySelector('form')).toBeNull();expect(host.querySelector('[role="alert"]')).not.toBeNull();
  fetch.mockImplementation(async()=>response({can_manage:false,rows:catalog.rows}));await render(actor('admin'));expect(host.textContent).toContain('مش متاح حاليًا');expect(host.querySelector('form')).toBeNull();
 });
 it('02n: قائمة المسودات المحفوظة بتظهر وفتح مسودة بيعرضها، ورد معطوب مبيكسرش الشاشة',async()=>{
  const draftRow={expense_id:id,version:1,category_code:'software',currency:'USD',amount:4903,expense_date:'2026-12-01',payee_label:'software_provider',description:'software_subscription'};
  const fetch=vi.fn(async(url:string)=>url.endsWith('expense-categories')?response(catalog):url.endsWith('/expenses')?response({truncated:false,rows:[draftRow]}):response(read()));vi.stubGlobal('fetch',fetch);await render();
  expect(host.querySelector('.expense-drafts')).not.toBeNull();expect(host.textContent).toContain('المسودات المحفوظة');
  await click('فتح');expect(host.textContent).toContain('مسودة محفوظة');expect(host.querySelector('.expense-drafts')).toBeNull();
  fetch.mockImplementation(async(url:string)=>url.endsWith('expense-categories')?response(catalog):url.endsWith('/expenses')?response({truncated:false,rows:[{...draftRow,amount:-1}]}):response(read()));
  await render({...actor('owner'),user:{...actor('owner').user,id:'third-fake'}});expect(host.textContent).toContain('معرفتش أحمّل المسودات المحفوظة');expect(host.querySelector('.expense-drafts')).toBeNull();expect(host.querySelector('form')).not.toBeNull();
 });
 it('keeps the amount field focused across ordinary edits and uses the edited amount in preview',async()=>{
  const fetch=vi.fn(async(url:string)=>url.endsWith('expense-categories')?response(catalog):response(read()));vi.stubGlobal('fetch',fetch);await render();await fillExpense();
  const el=field('المبلغ') as HTMLInputElement;expect(el).toBeTruthy();await act(async()=>el.focus());expect(document.activeElement).toBe(el);
  for(const v of ['49','49.03']){await value('المبلغ',v);expect(el.value).toBe(v);expect(document.activeElement).toBe(el);expect(field('المبلغ')).toBe(el);}
  await click('مراجعة المصروف');expect(host.querySelector('.expense-review .billing-money')?.textContent).toBe(moneyText(4903,'USD'));expect(fetch.mock.calls.filter((c)=>c[0].endsWith('/expenses')&&((c as unknown[])[1] as RequestInit|undefined)?.method!=='GET')).toHaveLength(0);
 });
 it('focuses review, return, saved record and ad entry without positive tabindex',async()=>{
  const fetch=vi.fn(async(url:string,init?:RequestInit)=>url.endsWith('expense-categories')?response(catalog):url.endsWith('/accounts')?response(adCatalog):init?.method==='POST'?response({expense_id:id,version:1}):response(read()));vi.stubGlobal('fetch',fetch);await render();
  expect(host.querySelector('.expense-screen')?.getAttribute('dir')).toBe('rtl');const date=field('تاريخ المصروف (القاهرة)') as HTMLInputElement;expect(date.dir).toBe('ltr');expect(date.required).toBe(true);expect(field('المبلغ')?.labels?.[0]?.textContent).toBe('المبلغ');
  await prepareExpense();expect(document.activeElement).toBe(host.querySelector('.expense-review h3'));await click('رجوع');expect(document.activeElement?.textContent).toBe('تسجيل مصروف جديد');await click('مراجعة المصروف');await click('حفظ المسودة');expect(document.activeElement?.textContent).toBe('مسودة محفوظة');expect(host.querySelector('.expense-record [role=alert]')).toBeNull();
  await click('الصرف الإعلاني');expect(document.activeElement?.textContent).toBe('إدخال الصرف الإعلاني اليدوي');expect((field('اليوم (القاهرة)') as HTMLInputElement).dir).toBe('ltr');expect(Array.from(host.querySelectorAll<HTMLElement>('[tabindex]')).every(el=>el.tabIndex<=0)).toBe(true);expect(fetch.mock.calls.filter(([,i])=>i?.method==='POST')).toHaveLength(1);
 });
 it('requests the selected inclusive period directly from Meta and shows missing days separately', async () => {
  const fetch = vi.fn(async (url: string) => {
    if (url.endsWith('/accounts')) return response(adCatalog);
    if (url.endsWith('/sync')) return response({connection_status: 'connected', pull_status: 'ready', days: []});
    if (url.includes('/period?')) return response({
      from: day, to: '2020-01-02', requested_to: '2020-01-03', account_today: '2020-01-02',
      total_minor: 1244, days: [{date: day, spend: 1244}, {date: '2020-01-02', spend: null}],
    });
    return response(catalog);
  });
  vi.stubGlobal('fetch', fetch);
  await render();
  await click('الصرف الإعلاني');
  await value('من تاريخ', day);
  await value('إلى تاريخ', '2020-01-03');
  await click('عرض تقرير Meta');
  expect(fetch).toHaveBeenCalledWith('/api/meta/spend/period?from=2020-01-01&to=2020-01-03',
    expect.objectContaining({method: 'GET'}));
  const report = host.querySelector('[aria-label="تقرير صرف Meta"]')!;
  expect(report.textContent).toContain(moneyText(1244,'USD'));
  expect(report.textContent).toContain('غير متاح');
  expect(report.textContent).toContain('تقديري');
  expect(report.textContent).toContain('فالتقرير لحد اليوم ده');
 });
 it('registers an EGP account and separately previews current Meta spend', async () => {
  let saved = false;
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
   if (url.endsWith('/accounts') && init?.method === 'POST') {
    expect(JSON.parse(String(init.body))).toEqual({account_id: '123456789'});
    saved = true;
    return response({account_id: account}, 201);
   }
   if (url.endsWith('/accounts')) return response(saved ? adCatalog : {...adCatalog, rows: []});
   if (url.endsWith('/sync')) return response({connection_status: 'connected', pull_status: 'ready', days: []});
   if (url.endsWith('/snapshot')) return response({date: day, requested_at: day + 'T12:00:00Z', spend: 1234});
   return response(catalog);
  });
  vi.stubGlobal('fetch', fetch);
  await render();
  await click('الصرف الإعلاني');
  await click('اسحب الآن');
  expect(host.textContent).toContain(moneyText(1234, 'USD'));
  await click('إضافة حساب إعلاني');
  await value('معرّف حساب Meta المصري', '123456789');
  await click('حفظ الحساب');
  expect(field('الحساب الإعلاني')?.value).toBe(account);
  expect((field('العملة') as HTMLInputElement).value).toBe('EGP');
 });
 it('reviews exact amount, saves only a draft, prevents duplicate click, then separately confirms without payment',async()=>{
  const pending=deferred<Response>();let state:Record<string,unknown>=baseRow;
  const fetch=vi.fn(async(url:string,init?:RequestInit)=>{
   if(url.endsWith('expense-categories'))return response(catalog);
   if(url.endsWith('/expenses')&&init?.method==='POST')return pending.promise;
   if(url.endsWith('/confirm')){state={...state,version:2,status:'confirmed',journal_id:journal,posting_date:day};return response({expense_id:id,version:2,journal_id:journal});}
   return response({expense:state,payment_status:null,paid_amount:null,outstanding:null});
  });vi.stubGlobal('fetch',fetch);await render();await prepareExpense();expect(fetch.mock.calls.filter(([,i])=>i?.method==='POST')).toHaveLength(0);expect(host.querySelector('form')).toBeNull();
  const save=button('حفظ المسودة')!;await act(async()=>{save.click();save.click();});expect(fetch.mock.calls.filter(([,i])=>i?.method==='POST')).toHaveLength(1);expect(JSON.parse(String(fetch.mock.calls.find(([,i])=>i?.method==='POST')?.[1]?.body))).toEqual({expense:facts,idempotency_key:key});
  await act(async()=>pending.resolve(response({expense_id:id,version:1})));expect(host.textContent).toContain('مسودة محفوظة');expect(host.querySelector('.expense-record')?.textContent).not.toContain(id);expect(host.querySelector('.expense-record dl')?.textContent).not.toContain(id);expect(host.textContent).not.toContain('مدفوع');
  await click('مراجعة ترحيل المصروف');expect(host.querySelector('.expense-review .billing-money')?.textContent).toBe(moneyText(4801,'USD'));expect(fetch.mock.calls.filter(([,i])=>i?.method==='POST')).toHaveLength(1);
  await click('تأكيد الترحيل');expect(host.textContent).toContain('مصروف مؤكد');expect(button('تعديل المسودة')).toBeUndefined();expect(button('مراجعة الإلغاء')).toBeUndefined();expect(host.textContent).not.toContain('مدفوع');expect(host.querySelector('.expense-record dl')?.textContent).not.toContain(journal);
  const confirm=fetch.mock.calls.find(([u])=>u.endsWith('/confirm'));expect(JSON.parse(String(confirm?.[1]?.body))).toEqual({expense_id:id,expected_version:1,deferral_reason:null});expect(fetch.mock.calls.some(([u])=>u.includes('/payments'))).toBe(false);
 });
 it('uses expected versions for revision and cancellation with independent review steps',async()=>{
  let state:Record<string,unknown>=baseRow;
  const fetch=vi.fn(async(url:string,init?:RequestInit)=>{if(url.endsWith('expense-categories'))return response(catalog);if(url.endsWith('/expenses'))return response({expense_id:id,version:1});if(init?.method==='PATCH'){const b=JSON.parse(String(init.body));state={...state,...b.expense,version:2};return response({expense_id:id,version:2});}if(url.endsWith('/cancel')){state={...state,status:'cancelled',version:3};return response({expense_id:id,version:3});}return response({expense:state});});vi.stubGlobal('fetch',fetch);
  await render();await prepareExpense();await click('حفظ المسودة');await click('تعديل المسودة');await value('المبلغ','49.02');await click('مراجعة المصروف');expect(host.querySelector('.expense-review .billing-money')?.textContent).toBe(moneyText(4902,'USD'));await click('حفظ المسودة');
  const patch=fetch.mock.calls.find(([,i])=>i?.method==='PATCH');expect(JSON.parse(String(patch?.[1]?.body))).toEqual({expense_id:id,expected_version:1,expense:{...facts,amount:4902}});
  await value('سبب إلغاء المسودة','duplicate');await click('مراجعة الإلغاء');await click('تأكيد الإلغاء');expect(host.textContent).toContain('مسودة ملغاة');expect(button('تعديل المسودة')).toBeUndefined();expect(JSON.parse(String(fetch.mock.calls.find(([u])=>u.endsWith('/cancel'))?.[1]?.body))).toEqual({expense_id:id,expected_version:2,reason_code:'duplicate'});
 });
 it('keeps the exact reviewed UUID and payload on an uncertain network retry',async()=>{
  let attempts=0;const fetch=vi.fn(async(url:string,init?:RequestInit)=>{if(url.endsWith('expense-categories'))return response(catalog);if(init?.method==='POST'){if(++attempts===1)throw Error('offline');return response({expense_id:id,version:1});}return response(read());});vi.stubGlobal('fetch',fetch);
  await render();await prepareExpense();await click('حفظ المسودة');expect(host.textContent).toContain('مش متاح حاليًا');expect(button('رجوع')?.disabled).toBe(true);expect(button('إعادة نفس الطلب')?.disabled).toBe(true);
  await act(async()=>host.querySelector<HTMLInputElement>('.expense-review input[type=checkbox]')!.click());await click('إعادة نفس الطلب');
  const posts=fetch.mock.calls.filter(([,i])=>i?.method==='POST');expect(posts).toHaveLength(2);expect(posts[0]?.[1]?.body).toBe(posts[1]?.[1]?.body);expect(host.textContent).toContain('مسودة محفوظة');
 });
 it.each([400,409] as const)('does not report success for input or period/version conflict (%s)',async status=>{
  const fetch=vi.fn(async(url:string,init?:RequestInit)=>url.endsWith('expense-categories')?response(catalog):init?.method==='POST'?failure(status,status===400?'validation':'conflict'):response(read()));vi.stubGlobal('fetch',fetch);await render();await prepareExpense();await click('حفظ المسودة');expect(host.textContent).toContain(status===400?'فيه بيانات ناقصة أو مش صح. راجع الخانات المعلّمة.':'تعارض في السجل');expect(host.textContent).not.toContain('مصروف مؤكد');expect(host.textContent).not.toContain('FICTIONAL_PRIVATE_ERROR');
 });
 it('renders exact neutral Arabic for unknown 409 without leaking raw server detail',async()=>{
  const raw='FICTIONAL_PRIVATE_UNKNOWN_409',fetch=vi.fn(async(url:string,init?:RequestInit)=>url.endsWith('expense-categories')?response(catalog):init?.method==='POST'?response({error:{code:'conflict',message:raw}},409):response(read()));vi.stubGlobal('fetch',fetch);await render();await prepareExpense();await click('حفظ المسودة');expect(host.textContent).toContain('معرفتش أكمّل العملية بسبب تعارض في السجل. حمّل البيانات تاني وحاول.');expect(host.textContent).not.toContain(raw);expect(host.textContent).not.toContain('مصروف مؤكد');expect(fetch.mock.calls.filter(([,i])=>i?.method==='POST')).toHaveLength(1);
 });
 it('requires server capability for ad entry and never grants it to admin',async()=>{
  const fetch=vi.fn(async(url:string)=>response(url.endsWith('expense-categories')?catalog:{...adCatalog,can_enter_manual:false}));vi.stubGlobal('fetch',fetch);await render();await click('الصرف الإعلاني');expect(host.querySelector('form')).toBeNull();expect(host.textContent).toContain('مش متاح حاليًا');await render(actor('admin'));await click('الصرف الإعلاني');expect(host.querySelector('form')).toBeNull();expect(fetch.mock.calls.filter(([u])=>u.endsWith('/accounts'))).toHaveLength(1);
 });
 it('records only the reviewed signed account-day adjustment in its account currency',async()=>{
  const fetch=vi.fn(async(url:string,init?:RequestInit)=>url.endsWith('expense-categories')?response(catalog):url.endsWith('/accounts')?response(adCatalog):response({entry_id:entry}));vi.stubGlobal('fetch',fetch);await render();await click('الصرف الإعلاني');await fillAd('adjustment','-12٫05');await click('مراجعة الصرف');
  expect(host.querySelector('.expense-review .billing-money')?.textContent).toBe(moneyText(-1205,'EGP'));expect(fetch.mock.calls.filter(([,i])=>i?.method==='POST')).toHaveLength(0);await click('تأكيد تسجيل الصرف');
  expect(JSON.parse(String(fetch.mock.calls.find(([u])=>u.endsWith('/manual'))?.[1]?.body))).toEqual({account_id:account,day,campaign_key:'account',currency:'EGP',amount:-1205,kind:'adjustment',reason_code:'platform_credit',idempotency_key:key});expect(host.textContent).toContain('اتسجل سجل الصرف الإعلاني');expect(host.textContent).toContain('مش تأكيد للترحيل أو السداد');expect(host.querySelector('.expense-record')?.textContent).not.toContain(id);
 });
 it('rejects future days, out-of-allowlist labels and invalid adjustment amounts before fetch',async()=>{
  const fetch=vi.fn();vi.stubGlobal('fetch',fetch);const me=actor('owner');
  expect(validDay('2026-11-28',new Date('2026-11-27T20:00:00.000Z'))).toBe(false);expect(validDay('2026-11-28',new Date('2026-11-27T22:00:00.000Z'))).toBe(true);
  expect(parseSpendMinor('0.00','base')).toBe(0);expect(parseSpendMinor('-0.00','adjustment')).toBeNull();expect(parseSpendMinor('0','adjustment')).toBeNull();expect(parseSpendMinor('-1','base')).toBeNull();expect(parseSpendMinor('0.001','base')).toBeNull();expect(parseSpendMinor('90071992547409.92','base')).toBeNull();
  for(const patch of [{expense_date:'9999-12-31'},{description:'free text'},{payee_label:'unknown'},{amount:-0},{receipt_ref:'arbitrary'}])await expect(execute(me,{kind:'create',key,facts:{...facts,...patch} as ExpenseFacts},signal())).rejects.toMatchObject({status:400});
  const spend={account_id:account,day,campaign_key:'account',currency:'EGP',amount:1,kind:'adjustment',reason_code:null,idempotency_key:key} as const;
  await expect(execute(me,{kind:'ad',spend},signal())).rejects.toMatchObject({status:400});expect(fetch).not.toHaveBeenCalled();
 });
 it('never infers paid or zero from missing read fields and rejects contradictory paid claims',async()=>{
  const me=actor('owner'),confirmed={status:'confirmed',journal_id:journal,posting_date:day,version:2},fetch=vi.fn(async()=>response(read(confirmed)));vi.stubGlobal('fetch',fetch);
  expect(await readExpense(me,id,2,signal())).toMatchObject({payment_status:null,paid_amount:null,outstanding:null});fetch.mockImplementation(async()=>response(read(confirmed,{payment_status:'paid',paid_amount:4800,outstanding:0})));await expect(readExpense(me,id,2,signal())).rejects.toMatchObject({status:500});
  fetch.mockImplementation(async()=>response(read(confirmed,{payment_status:'paid',paid_amount:4801,outstanding:0})));expect((await readExpense(me,id,2,signal())).payment_status).toBe('paid');
 });
});

// QA 5 ديسمبر (بند 82): «مراجعة المصروف» كانت بتطلع رسالة واحدة لأربع احتمالات. كل حقل بقى له رسالته وعلامته.
describe('expense review names the wrong field', () => {
  let host: HTMLDivElement, root: Root;
  beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('crypto', { randomUUID: () => key }); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  const button = (label: string) => Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent === label)!;
  const field = (label: string) => Array.from(host.querySelectorAll('label')).find(l => l.firstChild?.textContent === label)?.querySelector<HTMLInputElement | HTMLSelectElement>('input,select');
  const value = async (label: string, v: string) => { const el = field(label)!; const sel = el instanceof HTMLSelectElement, proto = sel ? HTMLSelectElement.prototype : HTMLInputElement.prototype; await act(async () => { Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, v); el.dispatchEvent(new Event(sel ? 'change' : 'input', { bubbles: true })); }); };
  it('an empty form names the category and marks it, and a zero amount names the amount', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response(catalog)));
    await act(async () => root.render(<Expenses me={actor('owner')} />));
    await act(async () => button('مراجعة المصروف').click());
    expect(host.querySelector('[role=alert]')?.textContent).toContain('اختار تصنيف المصروف');
    expect(field('تصنيف المصروف')!.getAttribute('aria-invalid')).toBe('true');
    expect(field('المبلغ')!.getAttribute('aria-invalid')).toBeNull();
    await value('تصنيف المصروف', facts.category_code); await value('الجهة المستفيدة', facts.payee_label); await value('العملة', 'USD'); await value('تاريخ المصروف (القاهرة)', day); await value('وصف المصروف', facts.description); await value('المبلغ', '0');
    await act(async () => button('مراجعة المصروف').click());
    expect(host.querySelector('[role=alert]')?.textContent).toContain('المبلغ لازم يكون رقم أكبر من صفر');
    expect(field('المبلغ')!.getAttribute('aria-invalid')).toBe('true');
    expect(field('تصنيف المصروف')!.getAttribute('aria-invalid')).toBeNull();
  });
});
