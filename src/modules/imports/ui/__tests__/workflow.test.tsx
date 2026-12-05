import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { App } from '../../../../web/App';
import { api, type Me } from '../../../../web/api';

vi.mock('../../../../web/api', async importOriginal => ({ ...await importOriginal<typeof import('../../../../web/api')>(), api: vi.fn() }));
// Isolate the account refresh trigger; the real import navigation/render guards remain under test.
vi.mock('../../../core/ui/Account', () => ({ Account: ({ onChanged }: { onChanged: () => void }) => <button onClick={onChanged}>Refresh test session</button> }));
const me = (role: Me['user']['role'], permissions: string[]): Me => ({ user: { id: 'fictional-user', name: 'Example User', username: 'example', role, totp_enabled: true, mfa_required: true }, permissions });
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  try { await act(async () => root.unmount()); }
  finally { host.remove(); localStorage.clear(); sessionStorage.clear(); vi.resetAllMocks(); vi.unstubAllGlobals(); }
});
const button = (label: string) => Array.from(host.querySelectorAll('button')).find(b => b.textContent === label);
async function mount(session: Me) {
  await act(async () => root.render(null));
  vi.mocked(api).mockResolvedValue(session);
  await act(async () => root.render(<App />));
}
// الشاشات بقت lazy (أداء): بعد التنقل لازم نستنى تحميل الشاشة قبل ما نقرا نصها.
async function settle() { for (let i = 0; i < 40 && host.textContent?.includes('جاري التحميل…'); i++) await act(async () => { await new Promise(r => setTimeout(r, 5)); }); }
async function click(label: string) {
  // الشل المشترك: صفحات القسم جوه منيو القسم، وكل الصفحات موجودة في nav مخفي بصريًا للتنقّل المباشر.
  const el = button(label) ?? await openPage(host, label, act);
  expect(el).toBeDefined();
  await act(async () => el!.click());
}

test('G01: import navigation requires role AND permission, and open page is hidden on revocation', async () => {
  await mount(me('admin', [])); expect(button('الاستيراد')).toBeUndefined();
  await mount(me('marketing', ['imports.manage'])); expect(button('الاستيراد')).toBeUndefined();
  await mount(me('owner', ['imports.manage'])); await click('الاستيراد'); await settle();
  expect(host.textContent).toContain('استيراد البيانات');
  await click('حسابي');
  let resolve!: (value: Me) => void;
  vi.mocked(api).mockImplementationOnce(() => new Promise<Me>(r => { resolve = r; }) as ReturnType<typeof api>);
  await click('Refresh test session'); await click('الاستيراد'); await settle();
  expect(host.textContent).toContain('استيراد البيانات');
  await act(async () => resolve(me('owner', [])));
  expect(button('الاستيراد')).toBeUndefined(); expect(host.textContent).not.toContain('استيراد البيانات');
});

import { LIMITS, KINDS, type ImportKind } from '../mapping-model';
import { confirmPreview, RunGate, runImport, type RunnerOptions } from '../import-runner';
import { makeClient, ImportError, rejectionBody, safeError, scanReport, type Detail, type Report, type Counts, type ImportClient, type Rejection, type StageAck, type Cursor } from '../import-client';
import type { Preview, PreviewRow, Payload } from '../normalize';
import { ImportReport } from '../ImportReport';
import Wizard from '../MappingEditor';
import { openPage } from '../../../../web/__tests__/shell-nav';

const row=(kind:ImportKind,row_number:number,cells:Record<string,unknown>={},issues:PreviewRow['issues']=[]):PreviewRow=>({kind,row_number,cells,issues});
const preview=(...rows:PreviewRow[]):Preview=>({rows,issues:[]});
function mockImport(){
  const records=new Map<string,Detail>();let status:Report['status']='open',maxPending=0;
  const key=(k:ImportKind,n:number)=>k+':'+n;
  const ordered=()=>[...records.values()].sort((a,b)=>a.kind<b.kind?-1:a.kind>b.kind?1:a.row_number-b.row_number);
  const tally=(list:Detail[]):Counts=>({total:list.length,succeeded:list.filter(r=>r.status==='succeeded').length,existing:list.filter(r=>r.status==='succeeded'&&r.reason_key==='existing_family').length,failed:list.filter(r=>r.status==='failed'||r.status==='erased').length,pending:list.filter(r=>r.status==='pending').length,duplicates_rejected:0,no_list_price:0});
  const report=():Report=>{const all=ordered();return {...tally(all),status,declared:{teachers:null,families:null,children:null,subscriptions:null},by_kind:Object.fromEntries(KINDS.map(k=>[k,tally(all.filter(r=>r.kind===k))])) as Report['by_kind'],rows:all,next:null};};
  const add=(k:ImportKind,n:number,s:Detail['status'],reason:string|null=null,origin:Detail['origin']='server')=>{records.set(key(k,n),{kind:k,row_number:n,status:s,reason_key:reason,origin});maxPending=Math.max(maxPending,report().pending);};
  const ack=(n:number):StageAck=>({id:'fake-row-'+n,status:'pending'});
  const stage=vi.fn(async(_id:string,k:ImportKind,p:Payload)=>{add(k,p.row_number,'pending');return ack(p.row_number);});
  const reject=vi.fn(async(_id:string,k:ImportKind,n:number,reason:Rejection)=>{add(k,n,'failed',reason,'client');return {};});
  const seal=vi.fn(async()=>{status='sealed';return {};});
  const complete=vi.fn(async()=>{status='completed';return {};});
  const client:ImportClient={create:vi.fn(async()=>({id:'fake-session',status:'open' as const})),stage,reject,rowStatus:vi.fn(async(k,id)=>{const r=records.get(key(k,Number(id.slice('fake-row-'.length))))!;return {row_number:r.row_number,status:r.status,reason_key:r.reason_key};}),report:vi.fn(async(_id:string,cursor?:Cursor)=>{const r=report(),remaining=r.rows.filter(x=>!cursor||x.kind>cursor.after_kind||(x.kind===cursor.after_kind&&x.row_number>cursor.after_row));r.rows=remaining.slice(0,100);const last=r.rows.at(-1);r.next=remaining.length>100&&last?{after_kind:last.kind,after_row:last.row_number}:null;return r;}),seal,complete};
  const tick=vi.fn(async()=>{for(const r of records.values())if(r.status==='pending')r.status='succeeded';});
  return {records,client,stage,reject,seal,complete,tick,report,add,ack,getMax:()=>maxPending,setStatus:(v:Report['status'])=>{status=v;}};
}
function options(m:ReturnType<typeof mockImport>,p:Preview,patch:Partial<RunnerOptions>={}):RunnerOptions{
  return {signal:new AbortController().signal,client:m.client,confirmed:confirmPreview(p,1,1,true,true),onSession:vi.fn(),onReport:vi.fn(),pause:m.tick,...patch};
}

async function selectField(label:string,value:string){
  const el=host.querySelector<HTMLSelectElement>('select[aria-label="'+label+'"]')!;expect(el).toBeTruthy();await act(async()=>{el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}));});
}
async function prepareWizard(){
  class FakeWorker{onmessage:((e:unknown)=>void)|null=null;onerror:null=null;terminate=vi.fn();postMessage(){this.onmessage?.({data:{ok:true,sheets:[{sheet:'Example',data:[['Name','Gender','Limit'],['Example Teacher','male',60]]}]}});}}
  vi.stubGlobal('Worker',FakeWorker);
  await act(async()=>root.render(<Wizard userId="fake-user"/>));const input=host.querySelector('input[type=file]')!;
  Object.defineProperty(input,'files',{configurable:true,value:[new File(['fake'],'example.xlsx')]});
  await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));
  await selectField('sheet teachers','0');await selectField('teachers name','0');await selectField('teachers gender','1');await selectField('teachers max_weekly_minutes','2');await click('معاينة');
}
async function approveWizard(){const checkbox=host.querySelector<HTMLInputElement>('input[type=checkbox]')!;expect(checkbox).toBeTruthy();await act(async()=>checkbox.click());}
test('G19: stale preview revision cannot authorize writes',async()=>{const p=preview(row('teachers',2));expect(()=>confirmPreview(p,2,1,true,true)).toThrow('not_confirmed');expect(confirmPreview(p,2,2,true,true).preview).toBe(p);await prepareWizard();await approveWizard();expect(button('تنفيذ الاستيراد')?.disabled).toBe(false);await selectField('teachers name','');expect(button('تنفيذ الاستيراد')).toBeUndefined();});
test('G20: explicit confirmation and partial-import consent precede writes',async()=>{const p=preview(row('teachers',2)),invalid=preview(row('teachers',2,{},[{field:'name',code:'required'}]));expect(()=>confirmPreview(p,1,1,true,false)).toThrow('not_confirmed');expect(()=>confirmPreview(invalid,1,1,false,true)).toThrow('not_confirmed');const m=mockImport();await expect(runImport(options(m,p,{confirmed:{revision:1,preview:invalid,allowRejected:false}}))).rejects.toThrow('not_confirmed');expect(m.client.create).not.toHaveBeenCalled();const actual=mockImport();const requests: {path:string;method:string;body:unknown}[]=[];const transport=vi.fn(async(path:string,init?:RequestInit)=>{const method=init?.method??'GET',body=init?.body?JSON.parse(String(init.body)):undefined;requests.push({path,method,body});let response:unknown;if(path==='/api/imports'&&method==='POST')response=await actual.client.create();else if(path==='/api/imports/fake-session/teachers'){const p=body as Payload;actual.add('teachers',p.row_number,'succeeded');response=actual.ack(p.row_number);}else if(path.endsWith('/report'))response=actual.report();else if(path.endsWith('/seal')){await actual.seal();response={status:'sealed'};}else if(path.endsWith('/complete')){await actual.complete();response={status:'completed'};}else throw new Error('unexpected path');return new Response(JSON.stringify(response),{status:200});});vi.stubGlobal('fetch',transport);await prepareWizard();expect(button('تنفيذ الاستيراد')?.disabled).toBe(true);await click('تنفيذ الاستيراد');expect(transport).not.toHaveBeenCalled();await approveWizard();await click('تنفيذ الاستيراد');expect(requests.find(x=>x.path.endsWith('/teachers'))?.body).toEqual({row_number:2,cells:{name:'Example Teacher',gender:'male',max_weekly_minutes:60}});expect(actual.report().status).toBe('completed');expect(host.textContent).toContain('التقرير الدائم، مكتمل');});
test('G21: concurrent runs cannot acquire the same gate',async()=>{const gate=new RunGate();let release!:()=>void;const first=gate.run(()=>new Promise<void>(r=>{release=r;})),second=vi.fn(async()=>{});try{await expect(gate.run(second)).rejects.toThrow('already_running');expect(second).not.toHaveBeenCalled();}finally{release();await first;}await gate.run(second);expect(second).toHaveBeenCalledTimes(1);});
test('G22: child and subscription wait for successful durable dependencies',async()=>{const m=mockImport();const seen:string[]=[];m.stage.mockImplementation(async(_id,k,p)=>{if(k==='children')expect(m.records.get('families:2')?.status).toBe('succeeded');if(k==='subscriptions'){expect(m.records.get('children:3')?.status).toBe('succeeded');expect(m.records.get('teachers:2')?.status).toBe('succeeded');}seen.push(k);m.add(k,p.row_number,'pending');return m.ack(p.row_number);});const p=preview(row('subscriptions',5,{teacher_row_number:2,child_row_number:3}),row('children',3,{family_row_number:2}),row('families',2),row('teachers',2));await runImport(options(m,p));expect(seen).toEqual(['teachers','families','children','subscriptions']);expect(m.tick).toHaveBeenCalled();const large=mockImport();await runImport(options(large,preview(...Array.from({length:101},(_,i)=>row('families',i+2)),row('children',104,{family_row_number:102}))));expect(large.client.rowStatus).toHaveBeenCalledWith('families','fake-row-102');expect(large.records.get('children:104')?.status).toBe('succeeded');});
test('G23: failed durable dependency is rejected without staging the child',async()=>{const m=mockImport();m.stage.mockImplementation(async(_id,k,p)=>{m.add(k,p.row_number,k==='families'?'failed':'pending','family_contact_conflict');return m.ack(p.row_number);});await runImport(options(m,preview(row('families',2),row('children',3,{family_row_number:2}))));expect(m.stage).toHaveBeenCalledTimes(1);expect(m.reject).toHaveBeenCalledWith('fake-session','children',3,'dependency_failed');});
test('G24: pending window enforces backpressure before next write',async()=>{const m=mockImport();await runImport(options(m,preview(...Array.from({length:LIMITS.pending+1},(_,i)=>row('teachers',i+2)))));expect(m.getMax()).toBe(LIMITS.pending);expect(m.stage).toHaveBeenCalledTimes(LIMITS.pending+1);});
test('G25: rejection ledger accepts only fixed reason codes',()=>{expect(()=>rejectionBody('teachers',2,'Example Person' as Rejection)).toThrow('validation');expect(rejectionBody('teachers',2,'client_invalid')).toEqual({kind:'teachers',row_number:2,reason_key:'client_invalid'});});
test('G26: uncertain write reconciles durable row or stops without blind retry',async()=>{const m=mockImport();m.stage.mockImplementationOnce(async(_id,k,p)=>{m.add(k,p.row_number,'pending');throw new Error('network');});await runImport(options(m,preview(row('teachers',2))));expect(m.stage).toHaveBeenCalledTimes(1);expect(m.reject).not.toHaveBeenCalled();const absent=mockImport();absent.stage.mockRejectedValueOnce(new Error('network'));await expect(runImport(options(absent,preview(row('teachers',2))))).rejects.toThrow('uncertain_write');expect(absent.stage).toHaveBeenCalledTimes(1);expect(absent.reject).not.toHaveBeenCalled();expect(absent.seal).not.toHaveBeenCalled();});
test('Gemini-98: wrong Import ID shows an Arabic message next to the field, never raw not_found', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'not_found', message: 'x' } }), { status: 404, headers: { 'content-type': 'application/json' } })));
  await act(async () => root.render(<Wizard userId="fictional-user" />));
  const input = host.querySelector<HTMLInputElement>('section.card input[dir="ltr"]')!;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => { setter.call(input, 'WRONGID123'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await click('فتح / تحديث التقرير');
  expect(host.textContent).toContain('مفيش تقرير بالرقم ده. اتأكد من رقم الاستيراد وجرب تاني.');
  expect(host.textContent).not.toContain('not_found');
  const card = Array.from(host.querySelectorAll('section.card')).find(c => c.textContent?.includes('التقرير الدائم'))!;
  expect(card.textContent).toContain('مفيش تقرير بالرقم ده');
});

test('G27: seal requires exact durable row and per-kind count reconciliation',async()=>{const m=mockImport();const original=m.client.report; m.client.report=vi.fn(async(id,cursor)=>{const r=await original(id,cursor);if(r.total){r.by_kind.teachers.total=0;}return r;});await expect(runImport(options(m,preview(row('teachers',2))))).rejects.toThrow('seal_mismatch');expect(m.seal).not.toHaveBeenCalled();});
test('G28: complete waits for pending rows and authoritative completed state',async()=>{const m=mockImport();let called=0;m.complete.mockImplementation(async()=>{expect(m.report().pending).toBe(0);called++;if(called===2)m.setStatus('completed');return {};});const r=await runImport(options(m,preview(row('teachers',2))));expect(called).toBe(2);expect(r.status).toBe('completed');expect(m.tick).toHaveBeenCalledTimes(2);});
test('G29: report renders server counts rather than reconstructing from current page',async()=>{const m=mockImport();m.add('teachers',2,'succeeded');m.add('teachers',3,'succeeded');m.add('teachers',4,'failed','duplicate_or_ambiguous_teacher');const r=m.report();r.rows=r.rows.slice(0,1);await act(async()=>root.render(<ImportReport report={r} busy={false} onNext={()=>{}} onRefresh={()=>{}}/>));expect(host.querySelector('[role=status]')?.textContent).toContain('وصل للسيستم: 3');expect(host.querySelector('[role=status]')?.textContent).toContain('اتعمل جديد: 2');expect(host.querySelector('[role=status]')?.textContent).toContain('فشل: 1');});
test('QA-I16: an unfinished run says how many rows never reached the server and separates reused families from new ones',async()=>{const m=mockImport();for(let n=2;n<=4;n++)m.add('families',n,'succeeded',n===2?'existing_family':null);m.add('children',2,'succeeded');const r={...m.report(),declared:{teachers:0,families:3,children:4,subscriptions:0}};await act(async()=>root.render(<ImportReport report={r} busy={false} onNext={()=>{}} onRefresh={()=>{}}/>));const alert=host.querySelector('[role=alert]')?.textContent??'',status=host.querySelector('[role=status]')?.textContent??'';expect(alert).toContain('وصل للسيستم 4 صف من 7');expect(alert).toContain('3 صف لسه متبعتش');expect(status).toContain('اتعمل جديد: 3');expect(status).toContain('كان موجود قبل كده (اتربط من غير تعديل): 1');expect(status).toContain('لسه متبعتش: 3');});
test('G30: report pagination rejects duplicate and mismatched cursor',async()=>{const m=mockImport();m.add('teachers',2,'succeeded');const r=m.report(),cursor={after_kind:'teachers' as const,after_row:2};m.client.report=vi.fn().mockResolvedValueOnce({...r,next:cursor}).mockResolvedValueOnce({...r,next:null});await expect(scanReport(m.client,'fake-session',new AbortController().signal)).rejects.toThrow('report_invalid');expect(m.client.report).toHaveBeenNthCalledWith(2,'fake-session',cursor);m.client.report=vi.fn().mockResolvedValueOnce({...r,next:{...cursor,after_row:5}});await expect(scanReport(m.client,'fake-session',new AbortController().signal)).rejects.toThrow('report_invalid');});
test('G31: raw server error and unknown report reason never reach rendered text',async()=>{const secret='Example Person +12125550100';const transport=vi.fn(async()=>new Response(JSON.stringify({error:{code:'validation',message:secret}}),{status:400}));await expect(makeClient(new AbortController().signal,transport as typeof fetch).create()).rejects.toThrow('validation');expect(safeError(new Error(secret))).toBe('internal');const m=mockImport();m.add('teachers',2,'failed',secret);await act(async()=>root.render(<ImportReport report={m.report()} busy={false} onNext={()=>{}} onRefresh={()=>{}}/>));expect(host.textContent).not.toContain(secret);expect(host.textContent).toContain('unknown_reason');});
test('G32: unmount aborts parser and aborted client cannot send requests',async()=>{let worker:FakeWorker|undefined;class FakeWorker{onmessage:((e:unknown)=>void)|null=null;onerror:null=null;postMessage=vi.fn();terminate=vi.fn();constructor(){worker=this;}}vi.stubGlobal('Worker',FakeWorker);const transport=vi.fn();vi.stubGlobal('fetch',transport);await act(async()=>root.render(<Wizard userId="fake-user"/>));const input=host.querySelector('input[type=file]')!;Object.defineProperty(input,'files',{configurable:true,value:[new File(['fake'],'example.xlsx')]});await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));expect(worker?.postMessage).toHaveBeenCalledTimes(1);await act(async()=>root.render(null));expect(worker?.terminate).toHaveBeenCalledTimes(1);worker?.onmessage?.({data:{ok:true,sheets:[{sheet:'Example',data:[['Example Person']]}]}});expect(host.textContent).toBe('');const c=new AbortController();c.abort();await expect(makeClient(c.signal,transport as typeof fetch).create()).rejects.toThrow('cancelled');expect(transport).not.toHaveBeenCalled();await mount(me('owner',['imports.manage']));await click('الاستيراد');let finishLogout!:()=>void;vi.mocked(api).mockImplementationOnce(()=>new Promise<void>(r=>{finishLogout=r;}) as ReturnType<typeof api>);await click('تسجيل الخروج');expect(button('الاستيراد')).toBeUndefined();await act(async()=>finishLogout());});
test('QA-I16: a running import explains the wait instead of showing a silently disabled button',async()=>{const p=preview(row('teachers',2));const actual=mockImport();let releaseCreate!:()=>void;const gate=new Promise<void>(r=>{releaseCreate=r;});const transport=vi.fn(async(path:string,init?:RequestInit)=>{const method=init?.method??'GET',body=init?.body?JSON.parse(String(init.body)):undefined;let response:unknown;if(path==='/api/imports'&&method==='POST'){await gate;response=await actual.client.create();}else if(path==='/api/imports/fake-session/teachers'){const b=body as Payload;actual.add('teachers',b.row_number,'succeeded');response=actual.ack(b.row_number);}else if(path.endsWith('/report'))response=actual.report();else if(path.endsWith('/seal')){await actual.seal();response={status:'sealed'};}else if(path.endsWith('/complete')){await actual.complete();response={status:'completed'};}else throw new Error('unexpected path');return new Response(JSON.stringify(response),{status:200});});vi.stubGlobal('fetch',transport);await prepareWizard();await approveWizard();await act(async()=>{button('تنفيذ الاستيراد')!.click();});const statuses=Array.from(host.querySelectorAll('[role=status]')).map(e=>e.textContent).join(' | ');expect(statuses).toContain('جاري التنفيذ');expect(statuses).toContain('السيستم بيكمّل الجلسة لوحده');expect(button('تنفيذ الاستيراد')?.disabled).toBe(true);await act(async()=>releaseCreate());expect(host.textContent).toContain('التقرير الدائم، مكتمل');});
