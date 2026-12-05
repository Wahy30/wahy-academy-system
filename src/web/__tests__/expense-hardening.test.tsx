import { act } from 'react';
import { createRoot,type Root } from 'react-dom/client';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { Expenses } from '../../modules/billing/ui/Expenses';
import { createExpenseWriter,execute,categories,accounts,readExpense,load,parseSpendMinor,type ExpenseFacts,type ManualSpend } from '../../modules/billing/ui/expense-client';
import { moneyText,parseMinor } from '../../modules/billing/ui/money';
import { SECTIONS, visibleItems } from '../shell/sections';
import { canOpenPage,ledgerUiGrant,expenseUiGrant,manualAdUiGrant } from '../access';
import { ROLE_GRANTS } from '../../contracts/permissions';
import type { Me,Role } from '../api';
const id='01ARZ3NDEKTSV4RRFFQ69G5FAV',account='01ARZ3NDEKTSV4RRFFQ69G5FAX',entry='01ARZ3NDEKTSV4RRFFQ69G5FAY',otherAccount='01ARZ3NDEKTSV4RRFFQ69G5FAZ',key='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',key2='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',day='2020-01-01';
const actor=(role:Role,id='fictional-'+role):Me=>({user:{id,name:'تجريبي',username:'fake',role,totp_enabled:true,mfa_required:true},permissions:Object.keys(ROLE_GRANTS[role])});
const facts:ExpenseFacts={category_code:'demo_operations',currency:'USD',amount:4801,expense_date:day,payee_label:'software_provider',description:'software_subscription',receipt_ref:null};
const spend:ManualSpend={account_id:account,day,campaign_key:'account',currency:'EGP',amount:-1205,kind:'adjustment',reason_code:'platform_credit',idempotency_key:key};
const catalog={can_manage:true,rows:[{code:facts.category_code,number:'5090',label:'تصنيف تجريبي'}]},adCatalog={can_enter_manual:true,rows:[{id:account,label:'حساب تجريبي بالجنيه',currency:'EGP',sync_start_date:null},{id:otherAccount,label:'حساب تجريبي بالدولار',currency:'USD',sync_start_date:null}]};
const draft={...facts,expense_id:id,version:1,status:'draft',journal_id:null,posting_date:null};
const response=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const error=(status:number,code:string)=>response({error:{code,message:'FICTIONAL_PRIVATE_ERROR'}},status);
const signal=()=>new AbortController().signal;
describe('expense hardening, fictional UI and proposed HTTP boundary',()=>{
 let host:HTMLDivElement,root:Root;
 beforeEach(()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);vi.stubGlobal('crypto',{randomUUID:()=>key});host=document.createElement('div');document.body.append(host);root=createRoot(host);});
 afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
 const render=async(me=actor('owner'))=>{await act(async()=>root.render(<Expenses me={me}/>));};
 const button=(label:string)=>Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(b=>b.textContent===label);
 const click=async(label:string)=>{const b=button(label);expect(b).toBeDefined();expect(b!.disabled).toBe(false);await act(async()=>b!.click());};
 async function set(label:string,value:string){const el=Array.from(host.querySelectorAll('label')).find(l=>l.firstChild?.textContent===label)?.querySelector<HTMLInputElement|HTMLSelectElement>('input,select');expect(el).toBeTruthy();const select=el instanceof HTMLSelectElement;await act(async()=>{Object.getOwnPropertyDescriptor(select?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value')!.set!.call(el,value);el!.dispatchEvent(new Event(select?'change':'input',{bubbles:true}));});}
 async function reviewExpense(){await set('تصنيف المصروف',facts.category_code);await set('الجهة المستفيدة',facts.payee_label);await set('وصف المصروف',facts.description);await set('العملة','USD');await set('المبلغ','48.01');await set('تاريخ المصروف (القاهرة)',day);await click('مراجعة المصروف');}
 const writes=(calls:[string,RequestInit?][])=>calls.filter(([,init])=>init?.method!=='GET');
 it('uses the actual finance navigation and owner/admin role, not the sales payment grant',async()=>{
  const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
  for(const role of ['owner','admin','sales','marketing','coordinator','teacher'] as const){
   const me=actor(role),allowed=role==='owner'||role==='admin';
   const navLabels=visibleItems(me,SECTIONS.find(s=>s.key==='accounts')!).flatMap(i=>[i.label,...(i.children??[]).map(c=>c.label)]);
   expect(ledgerUiGrant(me)).toBe(allowed);expect(canOpenPage(me,'expenses')).toBe(allowed);expect(navLabels.includes('المصروفات')).toBe(allowed);
  }
  expect(actor('sales').permissions).toContain('billing.recordPayment');expect(fetch).not.toHaveBeenCalled();
 });
 it('rejects non-ledger roles and missing grants before every write or catalog request',async()=>{
  const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
  for(const me of [actor('sales'),actor('marketing'),{...actor('owner'),permissions:['payroll.manage']},{...actor('admin'),permissions:[]}]){
   await expect(categories(me,signal())).rejects.toMatchObject({status:403});await expect(execute(me,{kind:'create',facts,key},signal())).rejects.toMatchObject({status:403});
  }
  for(const me of [actor('admin'),actor('marketing'),actor('sales'),{...actor('owner'),permissions:['adSpend.manage','adSpend.read']}]){await expect(accounts(me,signal())).rejects.toMatchObject({status:403});await expect(execute(me,{kind:'ad',spend},signal())).rejects.toMatchObject({status:403});}
  expect(fetch).not.toHaveBeenCalled();
 });
 it.each(['owner','admin'] as const)('allows general expense routes for %s without payroll.manage and preserves separate ad grants',async role=>{
  const me={...actor(role),permissions:['billing.recordPayment']},fetch=vi.fn(async(url:string,init?:RequestInit)=>{
   if(url.endsWith('/expense-categories'))return response(catalog);
   if(init?.method==='GET')return response({expense:draft,payment_status:null,paid_amount:null,outstanding:null});
   if(url.endsWith('/confirm'))return response({expense_id:id,version:2,journal_id:entry});
   if(url.endsWith('/cancel')||init?.method==='PATCH')return response({expense_id:id,version:2});
   return response({expense_id:id,version:1});
  });vi.stubGlobal('fetch',fetch);
  expect(ledgerUiGrant(me)).toBe(true);expect(expenseUiGrant(me)).toBe(true);expect(canOpenPage(me,'expenses')).toBe(true);expect(manualAdUiGrant(me)).toBe(false);
  // بند «المصروفات» ظاهر في شجرة الحسابات للحساب ده من غير أي طلب شبكة
  expect(visibleItems(me,SECTIONS.find(s=>s.key==='accounts')!).map(i=>i.label)).toContain('المصروفات');expect(fetch).not.toHaveBeenCalled();
  await render(me);expect(host.querySelector('form')).not.toBeNull();await click('الصرف الإعلاني');expect(host.textContent).toContain('مش متاح حاليًا');expect(button('مراجعة الصرف')).toBeUndefined();
  await expect(categories(me,signal())).resolves.toEqual(catalog.rows);const row=await readExpense(me,id,1,signal());
  await execute(me,{kind:'create',facts,key},signal());await execute(me,{kind:'revise',id,version:1,facts:{...facts,amount:4802}},signal());
  await execute(me,{kind:'confirm',row},signal());await execute(me,{kind:'cancel',row,reason:'correction'},signal());
  await expect(accounts(me,signal())).rejects.toMatchObject({status:403});await expect(execute(me,{kind:'ad',spend},signal())).rejects.toMatchObject({status:403});
  expect(fetch.mock.calls.filter(([,init])=>init?.method!=='GET').map(([url])=>url)).toEqual(['/api/billing/expenses','/api/billing/expenses/'+id,'/api/billing/expenses/'+id+'/confirm','/api/billing/expenses/'+id+'/cancel']);
  expect(fetch.mock.calls.some(([url])=>url.includes('/ad-spend/')||url.includes('/meta/'))).toBe(false);
  const withAd={...me,permissions:[...me.permissions,'adSpend.read','adSpend.manage']};expect(manualAdUiGrant(withAd)).toBe(role==='owner');
 });
 it('requires explicit server capability, not a local role or a populated catalog',async()=>{
  const me=actor('owner'),fetch=vi.fn(async(url:string)=>response(url.endsWith('/accounts')?{rows:adCatalog.rows}:{can_manage:false,rows:catalog.rows}));vi.stubGlobal('fetch',fetch);
  await render();expect(host.textContent).toContain('مش متاح حاليًا');expect(host.querySelector('form')).toBeNull();
  await click('الصرف الإعلاني');expect(host.textContent).toContain('مش متاح حاليًا');expect(host.querySelector('form')).toBeNull();expect(button('مراجعة الصرف')).toBeUndefined();
  expect(await load(()=>accounts(me,signal()))).toMatchObject({kind:'unavailable'});
 });
 it('keeps admin and marketing away from manual ad entry and never calls the Meta path',async()=>{
  const fetch=vi.fn(async(url:string,init?:RequestInit)=>response(catalog));vi.stubGlobal('fetch',fetch);
  await render(actor('admin'));await click('الصرف الإعلاني');expect(host.textContent).toContain('مش متاح حاليًا');expect(button('مراجعة الصرف')).toBeUndefined();
  await render(actor('marketing'));expect(host.querySelector('form')).toBeNull();expect(button('الصرف الإعلاني')).toBeUndefined();
  expect(fetch.mock.calls.map(([url])=>url)).toEqual(['/api/billing/expense-categories','/api/billing/expenses']);
 });
 it('requires a UUIDv4 for both create and manual spend before any fetch',async()=>{
  const me=actor('owner'),fetch=vi.fn();vi.stubGlobal('fetch',fetch);
  for(const invalid of ['',undefined,'not-a-key','aaaaaaaa-aaaa-1aaa-8aaa-aaaaaaaaaaaa','aaaaaaaa-aaaa-4aaa-7aaa-aaaaaaaaaaaa']){
   await expect(execute(me,{kind:'create',facts,key:invalid as string},signal())).rejects.toMatchObject({status:400});
   await expect(execute(me,{kind:'ad',spend:{...spend,idempotency_key:invalid as string}},signal())).rejects.toMatchObject({status:400});
  }
  expect(fetch).not.toHaveBeenCalled();
 });
 it('binds expense UUID replay to the same actor and exact facts, regardless of key case',async()=>{
  const me=actor('owner'),write=createExpenseWriter(me),fetch=vi.fn(async(url:string,init?:RequestInit)=>response({expense_id:id,version:1}));vi.stubGlobal('fetch',fetch);
  const intent={kind:'create',facts,key} as const;await write(me,intent,signal());await write(me,{...intent,key:key.toUpperCase(),facts:{...facts}},signal());
  for(const patch of [{amount:4802},{currency:'EGP' as const},{receipt_ref:'internal_receipt' as const},{expense_date:'2020-01-02'},{description:'hosting_service'}])await expect(write(me,{...intent,facts:{...facts,...patch}},signal())).rejects.toMatchObject({status:409});
  await expect(write(actor('owner','fictional-other'),intent,signal())).rejects.toMatchObject({status:403});await expect(write(actor('admin',me.user.id),intent,signal())).rejects.toMatchObject({status:403});
  expect(fetch.mock.calls).toHaveLength(2);expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)).expense).toEqual(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body)).expense);
 });
 it('binds manual UUID replay to all spend facts, separately from the expense namespace',async()=>{
  const me=actor('owner'),write=createExpenseWriter(me),fetch=vi.fn(async(url:string,init?:RequestInit)=>response(url.endsWith('/manual')?{entry_id:entry}:{expense_id:id,version:1}));vi.stubGlobal('fetch',fetch);
  await write(me,{kind:'create',facts,key},signal());await write(me,{kind:'ad',spend},signal());await write(me,{kind:'ad',spend:{...spend}},signal());
  for(const patch of [{account_id:otherAccount},{day:'2020-01-02'},{currency:'USD' as const},{amount:-1206},{reason_code:'correction'},{kind:'base' as const,amount:1205,reason_code:null}])await expect(write(me,{kind:'ad',spend:{...spend,...patch}},signal())).rejects.toMatchObject({status:409});
  await expect(write(actor('owner','fictional-other'),{kind:'ad',spend},signal())).rejects.toMatchObject({status:403});
  expect(fetch.mock.calls.map(([url])=>url)).toEqual(['/api/billing/expenses','/api/billing/ad-spend/manual','/api/billing/ad-spend/manual']);expect(fetch.mock.calls[1]?.[1]?.body).toBe(fetch.mock.calls[2]?.[1]?.body);
 });
 it('shows a closed-period confirm conflict with null deferral, keeps draft and never posts automatically again',async()=>{
  const fetch=vi.fn(async(url:string,init?:RequestInit)=>url.endsWith('expense-categories')?response(catalog):url.endsWith('/confirm')?response({error:{code:'conflict',message:'expense period locked; explicit deferral required'}},409):init?.method==='POST'?response({expense_id:id,version:1}):response({expense:draft,payment_status:null,paid_amount:null,outstanding:null}));vi.stubGlobal('fetch',fetch);
  await render();await reviewExpense();await click('حفظ المسودة');await click('مراجعة ترحيل المصروف');expect(host.querySelector('.expense-review .billing-money')?.textContent).toBe(moneyText(4801,'USD'));await click('تأكيد الترحيل');
  expect(host.textContent).toContain('الفترة المحاسبية مقفولة');expect(host.textContent).toContain('مفيش تأجيل تلقائي');expect(host.textContent).not.toContain('فيه بيانات ناقصة أو مش صح. راجع الخانات المعلّمة.');expect(host.textContent).not.toContain('FICTIONAL_PRIVATE_ERROR');
  await click('رجوع');expect(host.textContent).toContain('مسودة محفوظة');expect(host.textContent).not.toContain('مصروف مؤكد');
  const posts=writes(fetch.mock.calls);expect(posts).toHaveLength(2);expect(JSON.parse(String(posts[1]?.[1]?.body))).toEqual({expense_id:id,expected_version:1,deferral_reason:null});
 });
 it('disables a reviewed write after server denial instead of presenting a working-looking submit button',async()=>{
  const fetch=vi.fn(async(url:string,init?:RequestInit)=>url.endsWith('expense-categories')?response(catalog):error(403,'forbidden'));vi.stubGlobal('fetch',fetch);
  await render();await reviewExpense();await click('حفظ المسودة');expect(host.textContent).toContain('مش متاح حاليًا');const save=button('حفظ المسودة')!;expect(save.disabled).toBe(true);await act(async()=>save.click());expect(writes(fetch.mock.calls)).toHaveLength(1);
 });
 it('rejects fractional, unsafe, negative-zero or implicit currency amounts; parses decimal text without float arithmetic',async()=>{
  const me=actor('owner'),fetch=vi.fn();vi.stubGlobal('fetch',fetch);
  for(const amount of [0,-0,-1,1.01,Number.MAX_SAFE_INTEGER+1,NaN,Infinity])await expect(execute(me,{kind:'create',key,facts:{...facts,amount}},signal())).rejects.toMatchObject({status:400});
  for(const amount of [-0,0,1.1,Number.MAX_SAFE_INTEGER+1,NaN,Infinity])await expect(execute(me,{kind:'ad',spend:{...spend,amount}},signal())).rejects.toMatchObject({status:400});
  for(const currency of ['',undefined,'EUR']){await expect(execute(me,{kind:'create',key,facts:{...facts,currency} as ExpenseFacts},signal())).rejects.toMatchObject({status:400});await expect(execute(me,{kind:'ad',spend:{...spend,currency} as ManualSpend},signal())).rejects.toMatchObject({status:400});}
  expect(parseMinor('90071992547409.91')).toBe(Number.MAX_SAFE_INTEGER);expect(parseMinor('90071992547409.92')).toBeNull();expect(parseSpendMinor('-90071992547409.91','adjustment')).toBe(-Number.MAX_SAFE_INTEGER);expect(parseSpendMinor('-0.00','base')).toBeNull();expect(parseSpendMinor('-0','adjustment')).toBeNull();expect(parseSpendMinor('0.00','base')).toBe(0);expect(moneyText(-0,'EGP')).toBe(moneyText(0,'EGP'));expect(fetch).not.toHaveBeenCalled();
 });
 it('keeps account currency explicit and the review as one amount, not an aggregate across accounts',async()=>{
  const fetch=vi.fn(async(url:string,init?:RequestInit)=>url.endsWith('/accounts')?response(adCatalog):url.endsWith('expense-categories')?response(catalog):response({entry_id:entry}));vi.stubGlobal('fetch',fetch);
  await render();await click('الصرف الإعلاني');await set('الحساب الإعلاني',account);await set('اليوم (القاهرة)',day);await set('المبلغ','0.10');await set('الحساب الإعلاني',otherAccount);await click('مراجعة الصرف');
  const amounts=Array.from(host.querySelectorAll('.expense-review .billing-money'));expect(amounts.map(x=>x.textContent)).toEqual([moneyText(10,'USD')]);expect(writes(fetch.mock.calls)).toHaveLength(0);await click('تأكيد تسجيل الصرف');
  const posts=writes(fetch.mock.calls);expect(posts).toHaveLength(1);expect(JSON.parse(String(posts[0]?.[1]?.body))).toEqual({account_id:otherAccount,day,campaign_key:'account',currency:'USD',amount:10,kind:'base',reason_code:null,idempotency_key:key});expect(fetch.mock.calls.filter(([url])=>url.includes('/meta/')).map(([url,init])=>(init?.method??'GET')+' '+new URL(url,'https://x').pathname).every(c=>c==='GET /api/meta/spend/sync')).toBe(true);
 });
 it('unmounts the old actor review on session identity change and never sends its payload',async()=>{
  const fetch=vi.fn(async(url:string,init?:RequestInit)=>response(catalog));vi.stubGlobal('fetch',fetch);await render();await reviewExpense();const stale=button('حفظ المسودة')!;
  await render(actor('owner','fictional-replacement'));expect(host.querySelector('.expense-review')).toBeNull();expect(button('حفظ المسودة')).toBeUndefined();await act(async()=>stale.click());expect(writes(fetch.mock.calls)).toHaveLength(0);
 });
});
