import { expectErrorBody } from './support/reason-body';
// UNAPPROVED DRAFT, owner to confirm; reviewed by ChatGPT only. E2 real HTTP, fictional fixtures.
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Equal receipts in this older scenario are intentional; acknowledge only the specified writes.
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Role } from '../src/contracts/types';
import { ulid } from '../src/shared/ulid';
import { createApp } from '../src/worker/app';
import { dispatchEvent } from '../src/worker/outbox';
import { funnelCounts, computeStage } from '../src/modules/pipeline/queries';
import { createCard, frt, req, resetFamilies } from './support/families-harness';
import { call, count, fakeResolver, ORIGIN } from './support/harness';

const path='/api/billing/payment-requests',from='0100-01-01T00:00:00.000Z',to='9999-01-01T00:00:00.000Z';
const key=(n=1)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const at=new Date(Date.now()-2*86400000).toISOString();
const adminError='payment request decision requires administration',decisionError='invalid payment request decision',reasonError='invalid payment request reason',decidedError='payment request already decided';
type Options=NonNullable<Parameters<typeof call>[3]>;
type View={request_id:string;status:string;confirmed_payment_id?:string|null;confirmed_payment_reference?:string|null};
type ListRow={id:string;family_id:string;amount:number;currency:string;status:string;allocations:{invoice_id:string;amount:number}[]};
type Page={rows:ListRow[];next_cursor:string|null};
async function cleanup(){
  const names=['billing_request_allocation_no_delete','billing_request_no_delete'];
  const trgs=await Promise.all(names.map(n=>env.DB.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?1").bind(n).first<{sql:string}>()));
  await env.DB.batch([...names.map(n=>env.DB.prepare('DROP TRIGGER '+n)),env.DB.prepare('DELETE FROM payment_request_allocations'),env.DB.prepare('DELETE FROM payment_requests'),...trgs.map(t=>env.DB.prepare(t!.sql))]);
}
beforeEach(async()=>{await cleanup();await env.DB.batch(['payment_allocations','invoice_lines','payments','invoices'].map(t=>env.DB.prepare('DELETE FROM '+t)));await resetFamilies();});
afterEach(cleanup);
const rows=async(t:string)=>(await env.DB.prepare('SELECT * FROM '+t+' ORDER BY '+(t==='event_handlers_done'?'event_id, handler':'id')).all()).results;
const revenue=async()=>(await env.DB.prepare("SELECT currency,SUM(CASE WHEN kind='payment' THEN amount ELSE -amount END) AS amount FROM payments WHERE deleted_at IS NULL GROUP BY currency ORDER BY currency").all()).results;
const financial=async()=>({payments:await rows('payments'),allocations:await rows('payment_allocations'),invoices:await rows('invoices'),lines:await rows('invoice_lines'),events:await rows('events'),markers:await rows('event_handlers_done'),history:await rows('stage_history'),families:await rows('families'),revenue:await revenue()});
const business=async()=>({financial:await financial(),requests:await rows('payment_requests'),requested:await rows('payment_request_allocations')});
const snapshot=async()=>({business:await business(),audit:await rows('audit_log')});
const post=(body:unknown,opts:Options={role:'sales'})=>call(frt,'POST',path,{...opts,body});
const get=(query='',opts:Options={role:'admin'})=>call(frt,'GET',path+query,opts);
const decide=(id:string,action:'confirm'|'reject',opts:Options={role:'admin'},body:unknown=action==='confirm'?{}:{reason_code:'no_proof'})=>call(frt,'POST',path+'/'+id+'/'+action,{...opts,body});
async function create(body:unknown,opts:Options={role:'sales'}):Promise<View>{
  const r=await post(body,opts);expect(r.status).toBe(200);return r.json<View>();
}
// reason/field إضافة للعقد (دفعة رسائل الخطأ ١): الرسالة والكود زي ما هما، والسبب المنظم بيتأكد لما الاختبار بيحدده.
async function fail(run:()=>Promise<Response>,status:number,code:string,message:string,reason?:string){
  const before=await snapshot(),r=await run();expect(r.status).toBe(status);expectErrorBody(await r.json(),code,message,reason);expect(await snapshot()).toEqual(before);
}
async function page(query='',opts:Options={role:'admin'}):Promise<Page>{
  const before=await snapshot(),r=await get(query,opts);expect(r.status).toBe(200);const result=await r.json<Page>();expect(await snapshot()).toEqual(before);return result;
}
async function invoice(f:string,currency='USD'){
  const i=ulid();await env.DB.prepare("INSERT INTO invoices(id,family_id,period_start,period_end,due_date,currency,subtotal,discount_total,total,status,created_at,updated_at) VALUES(?1,?2,'2026-01-01','2026-02-01','2026-01-05',?3,1000,0,1000,'open',?4,?4)").bind(i,f,currency,at).run();return i;
}
const input=(f:string,i:string,n=1,currency='USD')=>({family_id:f,amount:100,currency,paid_at:at,idempotency_key:key(n),allocations:[{invoice_id:i,amount:100}]});
async function fixture(){
  const f=(await createCard('+12125550180')).family.id,i=await invoice(f);return {f,i,body:input(f,i)};
}
async function raw(url:string,body:BodyInit|null,media='application/json',length?:string){
  const ctx=createExecutionContext(),app=createApp(frt,{resolvePrincipal:fakeResolver});
  const request=new Request(ORIGIN+url,{method:'POST',headers:{'content-type':media,'x-test-role':'admin',origin:ORIGIN},body});
  if(length!==undefined)request.headers.set('content-length',length);
  const r=await app.fetch(request,env,ctx);await waitOnExecutionContext(ctx);return r;
}
const roles=['owner','admin','sales','marketing','coordinator','teacher'] as const;
const missing=(role:Role,permission:string)=>'role "'+role+'" lacks "'+permission+'"';
describe('E2 permissions, same-origin and decision route binding',()=>{
  it.each(roles)('%s matrix on all four routes',async role=>{
    const {f,i,body}=await fixture(),opts={role},write=['owner','admin','sales'].includes(role),manage=['owner','admin'].includes(role);
    const a=await create(body),b=await create(input(f,i,2));
    if(write)expect(await create(input(f,i,3),opts)).toEqual({request_id:expect.any(String),status:'pending'});
    else await fail(()=>post(input(f,i,3),opts),403,'forbidden',missing(role,'billing.recordPayment'),'not_permitted');
    if(manage){
      const r=await decide(a.request_id,'confirm',opts,{duplicate_ack:true});expect(r.status).toBe(200);expect(await r.json()).toMatchObject({request_id:a.request_id,status:'confirmed',confirmed_payment_id:expect.any(String)});
      const s=await decide(b.request_id,'reject',opts);expect(s.status).toBe(200);expect(await s.json()).toEqual({request_id:b.request_id,status:'rejected',confirmed_payment_id:null});
      expect((await page('',opts)).rows).toHaveLength(3);
    }else{
      const msg=write?adminError:missing(role,'billing.recordPayment');
      await fail(()=>decide(a.request_id,'confirm',opts),403,'forbidden',msg);await fail(()=>decide(b.request_id,'reject',opts),403,'forbidden',msg);
      await fail(()=>get('',opts),403,'forbidden',missing(role,'billing.read'),'not_permitted');
    }
    expect(await count('SELECT COUNT(*) AS n FROM payments')).toBe(manage?1:0);
  });
  it('anonymous and service token scope; record token can create but never decide or list',async()=>{
    const {body}=await fixture(),id=ulid();
    await fail(()=>post(body,{}),401,'unauthorized','login required');await fail(()=>get('',{}),401,'unauthorized','login required');
    for(const action of ['confirm','reject'] as const)await fail(()=>decide(id,action,{}),401,'unauthorized','login required');
    await fail(()=>post(body,{token:'billing.read'}),403,'forbidden','token lacks "billing.recordPayment"');
    await fail(()=>get('',{token:'billing.recordPayment'}),403,'forbidden','token lacks "billing.read"');
    await fail(()=>get('',{token:'billing.read'}),403,'forbidden','payment request list requires administration');
    const r=await create(body,{token:'billing.recordPayment',origin:null});expect(r.status).toBe('pending');
    for(const action of ['confirm','reject'] as const){
      await fail(()=>decide(r.request_id,action,{token:'billing.recordPayment',origin:null}),403,'forbidden',adminError);
      await fail(()=>decide(r.request_id,action,{token:'billing.read'}),403,'forbidden','token lacks "billing.recordPayment"');
    }
    expect(await count('SELECT COUNT(*) AS n FROM payments')).toBe(0);
  });
  it('creator cannot decide own request; other human administrator can',async()=>{
    const {f,i,body}=await fixture(),a=await create(body,{role:'admin'}),b=await create(input(f,i,2),{role:'owner'});
    for(const action of ['confirm','reject'] as const){
      await fail(()=>decide(a.request_id,action,{role:'admin'}),403,'forbidden','cannot decide own payment request');
      await fail(()=>decide(b.request_id,action,{role:'owner'}),403,'forbidden','cannot decide own payment request');
    }
    expect((await decide(a.request_id,'confirm',{role:'owner'},{duplicate_ack:true})).status).toBe(200);
    expect((await decide(b.request_id,'reject',{role:'admin'})).status).toBe(200);
  });
  it('all three writes enforce origin; same-origin fetch header and token exception match runtime',async()=>{
    const {f,i,body}=await fixture(),r=await create(body);
    for(const [origin,message] of [['https://other.example','cross-origin write rejected'],[null,'missing Origin on write request']] as const){
      await fail(()=>post(input(f,i,2),{role:'sales',origin}),403,'csrf',message);
      for(const action of ['confirm','reject'] as const)await fail(()=>decide(r.request_id,action,{role:'admin',origin}),403,'csrf',message);
    }
    const same={role:'admin' as const,origin:null,headers:{'Sec-Fetch-Site':'same-origin'}};
    expect((await post(input(f,i,2),same)).status).toBe(200);expect((await decide(r.request_id,'confirm',same,{duplicate_ack:true})).status).toBe(200);
    expect((await get('',{role:'admin',origin:'https://other.example'})).status).toBe(200);
  });
  it('route fixes the decision, rejects extra keys and validates path and reason',async()=>{
    const {body}=await fixture(),r=await create(body);
    for(const b of [null,[],42,{decision:'reject'},{reason_code:'no_proof'},{extra:1}])await fail(()=>decide(r.request_id,'confirm',{role:'admin'},b),400,'validation',decisionError);
    for(const b of [null,[],{decision:'confirm',reason_code:'no_proof'},{reason_code:'no_proof',extra:1}])await fail(()=>decide(r.request_id,'reject',{role:'admin'},b),400,'validation',decisionError);
    for(const b of [{},{reason_code:'free text'},{reason_code:null}])await fail(()=>decide(r.request_id,'reject',{role:'admin'},b),400,'validation',reasonError);
    for(const action of ['confirm','reject'] as const){
      await fail(()=>decide('bad-id',action),400,'validation',decisionError);
      await fail(()=>decide(ulid(),action),404,'not_found','payment request not found');
      await fail(()=>decide(r.request_id,action,{role:'sales'},null),403,'forbidden',adminError);
    }
  });
});
describe('E2 strict JSON and financial lifecycle',()=>{
  it('create shares payment field validation, integer lexemes, duplicate keys, UTF-8 and byte bound',async()=>{
    const {body}=await fixture(),text=JSON.stringify(body);
    for(const [b,message,reason] of [[{...body,currency:'EUR'},'explicit supported currency required','field_invalid_format'],[{...body,amount:0},'amount must be a positive integer in minor units','field_invalid_format'],[{...body,note:'fake'},'invalid payment fields','field_unknown'],[{...body,amount:101},'allocations must equal payment amount','allocation_total_mismatch'],[{...body,paid_at:new Date(Date.now()+600000).toISOString()},'paid_at must not be more than 5 minutes in the future','paid_at_future']] as const)await fail(()=>post(b),400,'validation',message,reason);
    for(const token of ['100.0','1e2','100.000000000000001'])await fail(()=>raw(path,text.replace('"amount":100','"amount":'+token)),400,'validation','amount must be a positive integer in minor units');
    await fail(()=>raw(path,'{"amount" :200,'+text.slice(1)),400,'validation','invalid JSON or UTF-8');
    await fail(()=>raw(path,text.slice(0,-1)),400,'validation','invalid JSON or UTF-8');
    const bytes=new ArrayBuffer(text.length),view=new Uint8Array(bytes);view.set(new TextEncoder().encode(text));view[2]=255;
    await fail(()=>raw(path,bytes),400,'validation','invalid JSON or UTF-8');
    await fail(()=>raw(path,text,'text/plain'),400,'validation','expected application/json');
    const exact=text+' '.repeat(16384-text.length),stream=(s:string)=>new ReadableStream<Uint8Array>({start(c){c.enqueue(new TextEncoder().encode(s.slice(0,8192)));c.enqueue(new TextEncoder().encode(s.slice(8192)));c.close();}});
    await fail(()=>raw(path,exact+' ','application/json','16385'),400,'validation','body too large or invalid Content-Length');
    await fail(()=>raw(path,stream(exact+' ')),400,'validation','body too large');
    expect((await raw(path,stream(exact))).status).toBe(200);
  });
  it('decision routes also reject malformed, duplicate and oversized JSON',async()=>{
    const {body}=await fixture(),r=await create(body),confirm=path+'/'+r.request_id+'/confirm',reject=path+'/'+r.request_id+'/reject';
    await fail(()=>raw(confirm,'{"x":1,"x":2}'),400,'validation','invalid JSON or UTF-8');
    await fail(()=>raw(reject,'{"reason_code":"duplicate","reason_code":"no_proof"}'),400,'validation','invalid JSON or UTF-8');
    await fail(()=>raw(confirm,null),400,'validation','empty body');
    await fail(()=>raw(reject,'{}','text/plain'),400,'validation','expected application/json');
    await fail(()=>raw(confirm,'{}'+' '.repeat(16383),'application/json','16385'),400,'validation','body too large or invalid Content-Length');
  });
  it('pending and rejected have no money, invoice, event or funnel effect; exact request replay is nonfinancial',async()=>{
    const {f,i,body}=await fixture(),before=await financial(),base=await rows('audit_log'),a=await create({...body,txn_ref:key(9)});
    expect(a).toEqual({request_id:expect.any(String),status:'pending'});expect(await financial()).toEqual(before);
    const prior=new Set(base.map(x=>x.id)),newAudits=(await rows('audit_log')).filter(x=>!prior.has(x.id));
    expect(newAudits.map(x=>[x.entity,x.action]).sort()).toEqual([['payment_request_allocations','create'],['payment_requests','create']]);
    const funnel=await funnelCounts(env.DB,from,to);expect(funnel.converted).toBe(0);expect(funnel.entered.paid??0).toBe(0);
    const saved=await business();expect(await create({...body,txn_ref:key(9)})).toEqual(a);expect(await business()).toEqual(saved);
    // Runtime writes one request-level audit for successful no-op HTTP writes; no domain audit is repeated.
    const b=await create(input(f,i,2));expect((await decide(b.request_id,'reject')).status).toBe(200);expect(await financial()).toEqual(before);
    await fail(()=>decide(b.request_id,'confirm'),409,'conflict',decidedError);await fail(()=>decide(b.request_id,'reject'),409,'conflict',decidedError);
    await fail(()=>post({...body,txn_ref:key(8)}),409,'conflict','idempotency key already used for a different payment request');
  });
  it('confirmation emits one payment and conversion, real outbox replay skips, second payment never converts again',async()=>{
    const {f,i,body}=await fixture(),cur=await computeStage(env.DB,f);
    expect((await req('POST','/pipeline/families/'+f+'/move','admin',{to_stage_key:'lost',reason_key:'price',expected_last_history_id:cur.last_history_id})).status).toBe(200);
    const a=await create(body);
    expect(await computeStage(env.DB,f)).toMatchObject({stage_key:'lost'});
    expect(await count("SELECT COUNT(*) AS n FROM events WHERE name='payment.recorded'")).toBe(0);
    const r=await decide(a.request_id,'confirm');expect(r.status).toBe(200);const result=await r.json<View>();
    expect(result).toMatchObject({request_id:a.request_id,status:'confirmed',confirmed_payment_id:expect.any(String)});
    expect(await rows('payments')).toMatchObject([{id:result.confirmed_payment_id,family_id:f,amount:100,currency:'USD'}]);
    expect(await rows('payment_allocations')).toMatchObject([{payment_id:result.confirmed_payment_id,invoice_id:i,amount:100,invoice_status_after:'partial'}]);
    expect(await revenue()).toEqual([{currency:'USD',amount:100}]);
    const ev=await env.DB.prepare("SELECT id,status,payload_json FROM events WHERE name='payment.recorded'").first<{id:string;status:string;payload_json:string}>();
    expect(ev!.status).toBe('done');expect(JSON.parse(ev!.payload_json)).toEqual({paymentId:result.confirmed_payment_id,familyId:f,amountMinor:100,currency:'USD'});
    expect(await count("SELECT COUNT(*) AS n FROM events WHERE name='payment.recorded'")).toBe(1);
    const paid=async()=>(await env.DB.prepare("SELECT * FROM stage_history WHERE family_id=?1 AND to_stage_key='paid' ORDER BY id").bind(f).all()).results;
    const h=await paid();expect(h).toMatchObject([{from_stage_key:'lost',to_stage_key:'paid',actor:'handler:pipeline.onPaymentRecorded'}]);expect(h).toHaveLength(1);
    expect(await env.DB.prepare('SELECT stage_key FROM families WHERE id=?1').bind(f).first()).toEqual({stage_key:'paid'});
    expect(await funnelCounts(env.DB,from,to)).toMatchObject({converted:1,entered:{paid:1}});
    expect(await count("SELECT COUNT(*) AS n FROM event_handlers_done WHERE event_id=?1 AND handler='pipeline.onPaymentRecorded'",ev!.id)).toBe(1);
    await fail(()=>decide(a.request_id,'confirm'),409,'conflict',decidedError);await fail(()=>decide(a.request_id,'reject'),409,'conflict',decidedError);
    const second=await create(input(f,i,2));expect((await decide(second.request_id,'confirm',{role:'owner'},{duplicate_ack:true})).status).toBe(200);
    expect(await paid()).toEqual(h);expect(await funnelCounts(env.DB,from,to)).toMatchObject({converted:1,entered:{paid:1}});
    expect(await count("SELECT COUNT(*) AS n FROM events WHERE name='payment.recorded'")).toBe(2);
    const settled=await snapshot();expect(await dispatchEvent(env,frt,ev!.id)).toBe('skipped');expect(await snapshot()).toEqual(settled);
  });
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  it('P1-T09-14: sales submits a receipt but cannot read revenue after administration confirms it',async()=>{
    const {f,i,body}=await fixture(),a=await create(body);
    expect(a).toEqual({request_id:expect.any(String),status:'pending'});
    expect(await count('SELECT COUNT(*) AS n FROM payments')).toBe(0);
    const confirmed=await decide(a.request_id,'confirm');expect(confirmed.status).toBe(200);const result=await confirmed.json<View>();
    expect(result).toMatchObject({request_id:a.request_id,status:'confirmed',confirmed_payment_id:expect.any(String)});
    expect(await revenue()).toEqual([{currency:'USD',amount:100}]);
    const mine=await call(frt,'GET',path+'/mine',{role:'sales'});expect(mine.status).toBe(200);
    expect(await mine.json()).toEqual({rows:[{id:a.request_id,family_id:f,amount:100,currency:'USD',paid_at:at,status:'confirmed',created_at:expect.any(String),created_by:'user:u_sales',decided_at:expect.any(String),reason_code:null,confirmed_payment_id:result.confirmed_payment_id,confirmed_payment_reference:result.confirmed_payment_reference,allocations:[{invoice_id:i,amount:100,invoice_reference:null}]}],next_cursor:null});
    const before=await snapshot();
    for(const url of ['/api/billing/payments','/api/billing/invoices',path,'/api/billing/ledger/health','/api/billing/prices/'+i,'/api/billing/invoice-drafts/'+i,'/api/reports/funnel?from=2026-01-01&to=2026-02-01','/api/reports/acquisition?from=2026-01-01&to=2026-02-01','/api/reports/decision-metrics?month=2026-01','/api/reports/hours?month=2026-01','/api/reports/stop-reasons?month=2026-01']){const r=await call(frt,'GET',url,{role:'sales'});expect(r.status,url).toBe(403);expect(await r.json()).toMatchObject({error:{code:'forbidden',message:expect.any(String)}});}
    expect(await snapshot()).toEqual(before);
  });
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  it('sales direct payment is forbidden; admin cannot reuse a pending request key; independent full payment blocks stale confirm',async()=>{
    const {body,i}=await fixture(),r=await create(body);
    await fail(()=>call(frt,'POST','/api/billing/payments',{role:'sales',body}),403,'forbidden','direct payment requires administration');
    await fail(()=>call(frt,'POST','/api/billing/payments',{role:'admin',body}),409,'conflict','payment conflicts with existing records');
    expect((await call(frt,'POST','/api/billing/payments',{role:'admin',body:{...body,idempotency_key:key(2),amount:1000,allocations:[{invoice_id:i,amount:1000}]}})).status).toBe(200);
    await fail(()=>decide(r.request_id,'confirm'),409,'conflict','invoice cannot accept allocation');
  });
});
describe('E2 financial list, explicit field projection and cursor',()=>{
  it('filters family and status, pages in ascending ID order, includes requested allocations but no hashes',async()=>{
    const {f,i,body}=await fixture(),g=(await createCard('+12125550181')).family.id,j=await invoice(g,'EGP');
    const a=await create({...body,txn_ref:key(9)}),b=await create(input(f,i,2)),c=await create(input(g,j,3,'EGP'));
    expect((await decide(b.request_id,'confirm',{role:'admin'},{duplicate_ack:true})).status).toBe(200);expect((await decide(c.request_id,'reject')).status).toBe(200);
    const all=await page(),ids=[a.request_id,b.request_id,c.request_id].sort();expect(all.rows.map(x=>x.id)).toEqual(ids);expect(all.next_cursor).toBeNull();
    const pending=all.rows.find(x=>x.id===a.request_id)!;
    expect(pending).toMatchObject({family_id:f,status:'pending',amount:100,currency:'USD',allocations:[{invoice_id:i,amount:100}],confirmed_payment_id:null,reason_code:null});
    expect(all.rows.find(x=>x.id===c.request_id)).toMatchObject({family_id:g,status:'rejected',currency:'EGP',reason_code:'no_proof',allocations:[{invoice_id:j,amount:100}]});
    const allowed=['id','family_id','amount','currency','paid_at','status','created_at','created_by','decided_by','decided_at','reason_code','confirmed_payment_id','confirmed_payment_reference','allocations'].sort();
    for(const row of all.rows){const keys=Object.keys(row).sort();expect(keys.filter(k=>k!=='confirmed_payment_reference')).toEqual(allowed.filter(k=>k!=='confirmed_payment_reference'));if('confirmed_payment_reference' in row)expect(row.id).toBe(b.request_id);for(const a of row.allocations)expect(Object.keys(a).sort()).toEqual(['amount','invoice_id','invoice_reference']);}
    expect(JSON.stringify(all)).not.toContain(key(9));expect(JSON.stringify(all)).not.toMatch(/txn_ref|request_hash|idempotency_key_hash/);
    expect((await page('?family_id='+f)).rows.map(x=>x.id)).toEqual([a.request_id,b.request_id].sort());
    expect((await page('?status=confirmed')).rows.map(x=>x.id)).toEqual([b.request_id]);
    expect((await page('?family_id='+g+'&status=pending')).rows).toEqual([]);
    expect((await page('?family_id='+g+'&status=rejected')).rows.map(x=>x.id)).toEqual([c.request_id]);
    const one=await page('?limit=1');expect(one.rows.map(x=>x.id)).toEqual(ids.slice(0,1));expect(one.next_cursor).toBe(ids[0]);
    const two=await page('?limit=1&cursor='+one.next_cursor);expect(two.rows.map(x=>x.id)).toEqual(ids.slice(1,2));expect(two.next_cursor).toBe(ids[1]);
    const three=await page('?limit=1&cursor='+two.next_cursor);expect(three.rows.map(x=>x.id)).toEqual(ids.slice(2));expect(three.next_cursor).toBeNull();
    expect((await page('?limit=100&cursor='+ids[2])).rows).toEqual([]);
  });
  it('rejects invalid or repeated filters, status and cursor, enforces page bounds',async()=>{
    for(const [query,message] of [['?foo=x','invalid query parameters'],['?status=pending&status=rejected','invalid query parameters'],['?limit=1&limit=2','invalid query parameters'],['?family_id=x','invalid family or cursor'],['?cursor=x','invalid family or cursor'],['?cursor=','invalid family or cursor'],['?status=paid','invalid payment request status'],['?status=','invalid payment request status'],['?limit=0','invalid page size'],['?limit=101','invalid page size'],['?limit=1.5','invalid page size'],['?limit=01','invalid page size'],['?limit=1e2','invalid page size']] as const)await fail(()=>get(query),400,'validation',message);
  });
});
