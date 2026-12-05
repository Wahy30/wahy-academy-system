import { REASON_TEXT } from '../src/shared/reason-text';
// Partial Task 9 — Billing Slice 1 (A), UNREVIEWED. Fictional fixtures only.
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Equal receipts in this older scenario are intentional; acknowledge only the specified writes.
// Redundant under current invariants: amount typeof (isSafeInteger), negative allocated (status guard),
// early n>remaining (final nonzero remainder), live-family commit assert (DB insert trigger).
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Authorization } from '../src/contracts/api';
import type { EventEnvelope } from '../src/contracts/events';
import { ulid } from '../src/shared/ulid';
import { authorize } from '../src/worker/rbac';
import { TxImpl } from '../src/worker/tx';
import { createApp } from '../src/worker/app';
import { def } from '../src/modules/billing/module';
import { onFamilyMerged } from '../src/modules/billing/handlers';
import * as service from '../src/modules/billing/service';
import { MAX_ALLOCATIONS, MAX_BODY_BYTES } from '../src/modules/billing/validation';
import type { InvoiceRow } from '../src/modules/billing/queries';
import { createCard, frt, req, resetFamilies } from './support/families-harness';
import { call, count, fakeResolver, ORIGIN } from './support/harness';

const path='/api/billing/payments', at='2026-01-15T12:00:00.000Z';
const key=(n=1)=>'abcdefab-1234-4abc-8def-'+String(n).padStart(12,'0');
const allocation=(invoice_id:string,amount=100)=>({invoice_id,amount});
const pay=(family_id:string,allocations:{invoice_id:string;amount:number}[],n=1,currency='USD')=>({family_id,amount:allocations.reduce((s,a)=>s+a.amount,0),currency,paid_at:at,idempotency_key:key(n),allocations});
const post=(body:unknown,db=env.DB)=>call(frt,'POST',path,{role:'admin',body,envOverride:{DB:db}});
const get=(query='',resource='payments')=>call(frt,'GET','/api/billing/'+resource+query,{role:'owner'});
const rows=async(table:string)=>(await env.DB.prepare('SELECT * FROM '+table+' ORDER BY id').all()).results;
const snapshot=async()=>({payments:await rows('payments'),allocations:await rows('payment_allocations'),invoices:await rows('invoices'),lines:await rows('invoice_lines'),audit:await count('SELECT COUNT(*) AS n FROM audit_log'),events:await rows('events')});
const amountError='amount must be a positive integer in minor units',invoiceError='invoice cannot accept allocation';
const bad=(run:()=>Promise<Response>,message:string)=>reject(run,400,'validation',message);
const clash=(run:()=>Promise<Response>,message:string)=>reject(run,409,'conflict',message);
// قرار أحمد 4 Dec 2026: `message` في الجسم = نص السبب العربي من المصدر الواحد، والتفصيل التقني بيتسجل في السجل بس.
async function reject(run:()=>Promise<Response>,status:number,code:string,message:string){
  const before=await snapshot(),r=await run();expect(r.status).toBe(status);
  const j=await r.json<{error:{code:string;message:string;reason?:string;field?:string}}>();
  expect(j).toMatchObject({error:{code}});
  if(j.error.reason!==undefined)expect(j.error.message).toBe(REASON_TEXT[j.error.reason as keyof typeof REASON_TEXT]);
  else expect(j.error.message).toBe(message);
  if(j.error.reason!==undefined)expect(j.error.message).not.toBe(message);
  expect(await snapshot()).toEqual(before);
}
async function family(n=1){return (await createCard('+121255501'+String(70+n).padStart(2,'0'))).family.id;}
async function invoice(f:string,total=1000,currency='USD',status='open'){
  const i=ulid();
  await env.DB.prepare("INSERT INTO invoices(id,family_id,period_start,period_end,due_date,currency,subtotal,discount_total,total,status,created_at,updated_at) VALUES(?1,?2,'2026-01-01','2026-02-01','2026-01-05',?3,?4,0,?4,?5,?6,?6)").bind(i,f,currency,total,status,at).run();return i;
}
async function fixture(){const f=await family(),i=await invoice(f);return {f,i,body:pay(f,[allocation(i)])};}
async function raw(body:BodyInit|null,length?:string,media='application/json'){
  const app=createApp(frt,{resolvePrincipal:fakeResolver}),ctx=createExecutionContext();
  const request=new Request(ORIGIN+path,{method:'POST',headers:{'content-type':media,'x-test-role':'admin',origin:ORIGIN},body});
  if(length!==undefined)request.headers.set('content-length',length);
  const res=await app.fetch(request,env,ctx);await waitOnExecutionContext(ctx);return res;
}
function serviceCtx(auth:Authorization):service.Ctx{
  const now=new Date(at);
  return {db:env.DB,auth,now,tx:new TxImpl({db:env.DB,module:def,actor:'service:fake_billing',now:()=>now})};
}
const auth=authorize({kind:'service',tokenId:'fake_billing',scopes:['billing.read','billing.recordPayment']},'billing.recordPayment')!;
beforeEach(async()=>{await env.DB.batch(['payment_allocations','invoice_lines','payments','invoices'].map(t=>env.DB.prepare('DELETE FROM '+t)));await resetFamilies();});

describe('billing service defense in depth',()=>{
  it.each(['team','own'] as const)('rejects unsupported %s authorization context',async scope=>{
    const {body}=await fixture(),before=await snapshot();
    await expect(service.record(serviceCtx({...auth,scope}),body)).rejects.toMatchObject({code:'forbidden',message:'billing scope is not supported'});
    await expect(service.list(serviceCtx({...auth,scope,permission:'billing.read'}),'payments',{})).rejects.toMatchObject({code:'forbidden',message:'billing scope is not supported'});
    expect(await snapshot()).toEqual(before);
  });
  it('rejects the wrong permission even with all scope',async()=>{
    const {body}=await fixture(),before=await snapshot();
    await expect(service.record(serviceCtx({...auth,permission:'billing.read'}),body)).rejects.toMatchObject({code:'forbidden',message:'billing scope is not supported'});
    await expect(service.list(serviceCtx(auth),'payments',{})).rejects.toMatchObject({code:'forbidden',message:'billing scope is not supported'});
    expect(await snapshot()).toEqual(before);
  });
  it('never replays a soft-deleted payment',async()=>{
    const {body}=await fixture();expect((await post(body)).status).toBe(200);
    await env.DB.prepare('UPDATE payments SET deleted_at=?1').bind(at).run();
    await clash(()=>post(body),'idempotency key already used for a different payment');
  });
  it('unavailable family is rejected before checking invoice data',async()=>{
    const {f,i,body}=await fixture();
    await clash(()=>post({...body,family_id:ulid()}),'family unavailable');
    await env.DB.prepare('UPDATE families SET deleted_at=?2 WHERE id=?1').bind(f,at).run();
    await clash(()=>post(pay(f,[allocation(i)])),'family unavailable');
  });
});

describe('billing invoice preflight and concurrent balance',()=>{
  it('uniform precise preflight errors for missing, foreign-family, foreign-currency and void invoices',async()=>{
    const {f,i}=await fixture(),g=await family(2),other=await invoice(g),egp=await invoice(f,1000,'EGP'),voided=await invoice(f,1000,'USD','void');
    for(const id of [ulid(),other,egp,voided])await clash(()=>post(pay(f,[allocation(i,1),allocation(id,1)])),invoiceError);
  });
  it('rejects a second partial payment exceeding the remaining balance by one',async()=>{
    const {f,i}=await fixture();expect((await post(pay(f,[allocation(i,600)]))).status).toBe(200);
    await clash(()=>post(pay(f,[allocation(i,401)],2)),invoiceError);
    expect((await post(pay(f,[allocation(i,400)],2))).status).toBe(200);
  });
  it('rejects open with prior allocations and partial without allocations',async()=>{
    const {f,i}=await fixture(),j=await invoice(f,1000,'USD','partial');
    await clash(()=>post(pay(f,[allocation(j)])),invoiceError);
    expect((await post(pay(f,[allocation(i)]))).status).toBe(200);
    await env.DB.prepare("UPDATE invoices SET status='open' WHERE id=?1").bind(i).run();
    await clash(()=>post(pay(f,[allocation(i)],2)),invoiceError);
  });
  // Real SQLite CHECKs prevent these malformed numeric rows. Inject only the read result, not DB writes,
  // to verify fail-closed behavior even if a future query/driver or migration returns invalid numbers.
  function malformedRead(patch:Partial<InvoiceRow>):D1Database{
    const real=env.DB,proxy=Object.create(real) as D1Database;
    proxy.prepare=(sql:string)=>{
      const stmt=real.prepare(sql);
      if(!sql.includes('AS allocated FROM invoices'))return stmt;
      const wrapper=Object.create(stmt) as D1PreparedStatement;
      wrapper.bind=(...params:unknown[])=>{
        const bound=stmt.bind(...params),fake=Object.create(bound) as D1PreparedStatement;
        fake.all=(async()=>{const result=await bound.all<InvoiceRow>();return {...result,results:result.results.map(r=>({...r,...patch}))};}) as D1PreparedStatement['all'];
        return fake;
      };
      return wrapper;
    };return proxy;
  }
  it.each([{total:1000.5},{total:2**53},{allocated:0.5,status:'partial'},{allocated:2**53,status:'partial'},{allocated:-1,status:'partial'}])('rejects malformed invoice read %j',async patch=>{
    const {body}=await fixture();await clash(()=>post(body,malformedRead(patch)),invoiceError);
  });
  it('rejects stale allocation snapshot even when both competing payments fit and remain partial',async()=>{
    const {f,i}=await fixture();expect((await post(pay(f,[allocation(i,100)]))).status).toBe(200);
    const real=env.DB,proxy=Object.create(real) as D1Database;proxy.prepare=real.prepare.bind(real);
    let winner:Awaited<ReturnType<typeof snapshot>>|undefined;
    proxy.batch=async stmts=>{
      if(!winner){expect((await post({...pay(f,[allocation(i,100)],2),duplicate_ack:true})).status).toBe(200);winner=await snapshot();}
      return real.batch(stmts);
    };
    const r=await post({...pay(f,[allocation(i,100)],3),duplicate_ack:true},proxy);
    expect(r.status).toBe(409);expect(await r.json()).toMatchObject({error:{code:'conflict',reason:'record_changed'}});
    expect(winner).toBeDefined();expect(await snapshot()).toEqual(winner);
    expect((await post({...pay(f,[allocation(i,100)],3),duplicate_ack:true})).status).toBe(200);
  });
  it('live-family commit guard/trigger reject a concurrent close without payment writes',async()=>{
    const {f,body}=await fixture(),real=env.DB,proxy=Object.create(real) as D1Database,before=await snapshot();proxy.prepare=real.prepare.bind(real);
    let raced=false;
    proxy.batch=async stmts=>{
      if(!raced){raced=true;await real.prepare('UPDATE families SET deleted_at=?2 WHERE id=?1').bind(f,at).run();}
      return real.batch(stmts);
    };
    const r=await post(body,proxy);expect(raced).toBe(true);expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({error:{code:'conflict',reason:'record_changed'}});expect(await snapshot()).toEqual(before);
  });
});

describe('billing list boundaries',()=>{
  it.each([
    ['?limit=1&limit=2','invalid query parameters'],['?family_id=bad','invalid family or cursor'],['?cursor=bad','invalid family or cursor'],
    ['?limit=0','invalid page size'],['?limit=01','invalid page size'],['?limit=abc','invalid page size'],
  ])('rejects %s on both lists',async(query,message)=>{
    for(const resource of ['payments','invoices'])await bad(()=>get(query,resource),message);
  });
  it('filters by exact family and terminates a full final page',async()=>{
    const {f,i}=await fixture(),g=await family(2),j=await invoice(g);
    expect((await post(pay(f,[allocation(i)]))).status).toBe(200);
    expect((await post(pay(g,[allocation(j)],2))).status).toBe(200);
    const before=await snapshot();
    for(const resource of ['invoices','payments']){
      const first=await (await get('?limit=1',resource)).json<any>();
      expect(first.rows).toHaveLength(1);expect(first.next_cursor).toBe(first.rows[0].id);
      const last=await (await get('?limit=1&cursor='+first.next_cursor,resource)).json<any>();
      expect(last.rows).toHaveLength(1);expect(last.rows[0].id).not.toBe(first.rows[0].id);expect(last.next_cursor).toBeNull();
      const exact=await (await get('?limit=2',resource)).json<any>();expect(exact.rows).toHaveLength(2);expect(exact.next_cursor).toBeNull();
      const filtered=await (await get('?family_id='+f,resource)).json<any>();expect(filtered.rows).toHaveLength(1);expect(filtered.rows[0].family_id).toBe(f);
    }
    expect(await snapshot()).toEqual(before);
  });
});

describe('billing validation and opaque keys',()=>{
  it.each([{v:null},{v:[]},{v:1},{v:'fake'},{v:true}])('rejects non-object input %j',async({v})=>bad(()=>raw(JSON.stringify(v)),'invalid payment fields'));
  it.each([0,-1,1.5,2**53,'100'])('rejects invalid amount %j at both levels',async amount=>{
    const {i,body}=await fixture();
    await bad(()=>post({...body,amount}),amountError);
    await bad(()=>post({...body,allocations:[{invoice_id:i,amount}]}),amountError);
  });
  it.each(['abcdefab-1234-3abc-8def-000000000001','abcdefab-1234-4abc-7def-000000000001'])('rejects invalid UUID version/variant %s',async uuid=>{
    const {body}=await fixture();
    await bad(()=>post({...body,idempotency_key:uuid}),'idempotency_key must be a random UUID v4');
    await bad(()=>post({...body,txn_ref:uuid}),'txn_ref must be a random UUID v4');
  });
  it('normalizes uppercase keys and references before replay/fingerprint',async()=>{
    const {body}=await fixture(),input={...body,txn_ref:key(99)},r=await post(input);
    expect(r.status).toBe(200);const first=await r.json(),before=await snapshot(),again=await post({...input,idempotency_key:input.idempotency_key.toUpperCase(),txn_ref:input.txn_ref.toUpperCase()});
    expect(again.status).toBe(200);expect(await again.json()).toEqual(first);
    const after=await snapshot();expect({...after,audit:before.audit}).toEqual(before);
    await clash(()=>post({...input,idempotency_key:key(2),txn_ref:input.txn_ref.toUpperCase()}),'payment conflicts with existing records');
  });
  // قرار أحمد 5 ديسمبر: بنقبل التاريخ لوحده وأي وقت كامل بمنطقة زمنية (بيتطبّع على ISO UTC).
  it.each(['2026-01-15','2026-01-15T12:00:00Z','2026-01-15T12:00:00.000+00:00','2026-01-15T14:00:00.000+02:00'])('accepts paid_at %s',async paid_at=>{
    const {body}=await fixture();expect((await post({...body,paid_at})).status).toBe(200);
  });
  it.each(['2026-02-30T12:00:00.000Z','2026-01-15T24:00:00.000Z','2026-01-15T25:00:00.000Z','2026-01-15T12:00','not-a-date','0099-01-15T12:00:00.000Z'])('rejects paid_at %s',async paid_at=>{
    const {body}=await fixture();await bad(()=>post({...body,paid_at}),'paid_at must be YYYY-MM-DD or a full ISO instant');
  });
  it.each([{v:null},{v:{}},{v:'fake'},{v:[]}])('rejects invalid allocation collection %j',async({v})=>{
    const {body}=await fixture();await bad(()=>post({...body,allocations:v}),'expected 1–10 allocations');
  });
  it('accepts ten distinct invoice allocations and rejects eleven',async()=>{
    const f=await family(),all:ReturnType<typeof allocation>[]=[];
    for(let i=0;i<MAX_ALLOCATIONS+1;i++)all.push(allocation(await invoice(f),1));
    await bad(()=>post(pay(f,all)),'expected 1–10 allocations');
    const r=await post(pay(f,all.slice(0,MAX_ALLOCATIONS)));expect(r.status).toBe(200);
    expect(await count('SELECT COUNT(*) AS n FROM payment_allocations')).toBe(10);
    expect(await count('SELECT COUNT(*) AS n FROM payments')).toBe(1);
  });
  it('rejects duplicate invoice IDs and both sides of the allocation-sum mismatch',async()=>{
    const {f,i,body}=await fixture();
    await bad(()=>post(pay(f,[allocation(i,50),allocation(i,50)])),'duplicate invoice allocation');
    await bad(()=>post({...body,amount:99}),'allocations must equal payment amount');
    await bad(()=>post({...body,amount:101}),'allocations must equal payment amount');
  });
});

describe('billing bounded JSON body',()=>{
  it('accepts exactly 16 KiB of valid JSON and rejects one byte over, including streamed body',async()=>{
    const {body}=await fixture(),text=JSON.stringify(body),padded=text+' '.repeat(MAX_BODY_BYTES-text.length);
    expect(new TextEncoder().encode(padded).byteLength).toBe(MAX_BODY_BYTES);
    const stream=new ReadableStream<Uint8Array>({start(c){c.enqueue(new TextEncoder().encode(padded));c.enqueue(new Uint8Array([32]));c.close();}});
    await bad(()=>raw(stream),'body too large');
    await bad(()=>raw(padded+' '),'body too large');
    const r=await raw(padded,String(MAX_BODY_BYTES));expect(r.status).toBe(200);expect(await count('SELECT COUNT(*) AS n FROM payments')).toBe(1);
  });
  it('pins the literal 16384-byte limit for declared length and chunked bodies independently of MAX_BODY_BYTES',async()=>{
    const exact='{}'+' '.repeat(16384-2),over=exact+' ';
    const encoder=new TextEncoder();
    expect(encoder.encode(exact).byteLength).toBe(16384);
    expect(encoder.encode(over).byteLength).toBe(16385);
    const stream=(text:string)=>new ReadableStream<Uint8Array>({start(c){
      c.enqueue(encoder.encode(text.slice(0,8192)));c.enqueue(encoder.encode(text.slice(8192)));c.close();
    }});
    // Valid JSON, deliberately missing required fields: at the boundary validation must run.
    await bad(()=>raw(exact,'16384'),'family_id must be a ULID');
    await bad(()=>raw(over,'16385'),'body too large or invalid Content-Length');
    await bad(()=>raw(stream(exact)),'family_id must be a ULID');
    await bad(()=>raw(stream(over)),'body too large');
  });
  it.each(['abc','-1','1.5',String(MAX_BODY_BYTES+1)])('rejects invalid Content-Length %s before reading valid JSON',async length=>{
    const {body}=await fixture();await bad(()=>raw(JSON.stringify(body),length),'body too large or invalid Content-Length');
  });
  it('rejects no body and wrong media type',async()=>{
    const {body}=await fixture();await bad(()=>raw(null),'empty body');await bad(()=>raw(JSON.stringify(body),undefined,'text/plain'),'expected application/json');
  });
  it('rejects invalid UTF-8 before field validation',async()=>{
    const {body}=await fixture(),text=JSON.stringify(body),bytes=new TextEncoder().encode(text);
    bytes[text.indexOf(body.idempotency_key)]=0xff;
    const buffer=new ArrayBuffer(bytes.byteLength);new Uint8Array(buffer).set(bytes);
    await bad(()=>raw(buffer),'invalid JSON or UTF-8');
  });
});

describe('billing family merge ownership, audit and replay',()=>{
  const mergeAudit=async()=>(await env.DB.prepare("SELECT entity,entity_id,after_json FROM audit_log WHERE action='merge' AND entity IN ('payments','invoices') ORDER BY id").all<{entity:string;entity_id:string;after_json:string}>()).results;
  const stamp=async(id:string)=>(await env.DB.prepare('SELECT updated_at FROM families WHERE id=?1').bind(id).first<{updated_at:string}>())!.updated_at;
  async function merge(source:string,target:string){
    const r=await req('POST','/families/'+target+'/merge','admin',{source_family_id:source,expected_updated_at:await stamp(target),source_expected_updated_at:await stamp(source)});expect(r.status).toBe(200);
  }
  async function markMerged(source:string,target:string){await env.DB.prepare('UPDATE families SET merged_into_id=?2,deleted_at=?3,updated_at=?3 WHERE id=?1').bind(source,target,at).run();}
  const envelope=(sourceFamilyId:string,targetFamilyId:string):EventEnvelope<'family.merged'>=>({id:ulid(),name:'family.merged',payload:{sourceFamilyId,targetFamilyId},emittedBy:'user:u_admin',at,attempts:0});
  async function plan(source:string,target:string,db=env.DB){
    const now=new Date(at),tx=new TxImpl({db,module:def,actor:'handler:billing.onFamilyMerged',now:()=>now,runtimeCommitOnly:true});
    await onFamilyMerged(envelope(source,target),{env:{...env,DB:db},tx,now});return tx;
  }
  function financialFacts(list:Record<string,unknown>[]){return list.map(({family_id,updated_at,...r})=>r);}
  it('real A into B into C merges both financial tables, preserves facts and allocations, audits each move',async()=>{
    const a=await family(1),b=await family(2),c=await family(3),d=await family(4);
    for(const [index,f] of [a,b,c,d].entries())expect((await post(pay(f,[allocation(await invoice(f),100+index)],index+1))).status).toBe(200);
    const before=await snapshot(),auditBefore=(await mergeAudit()).length;
    await merge(a,b);await merge(b,c);
    for(const table of ['invoices','payments'] as const){
      const after=await rows(table),prior=before[table];
      expect(financialFacts(after)).toEqual(financialFacts(prior));
      for(const r of prior)expect(after.find(x=>x.id===r.id)!.family_id).toBe(r.family_id===d?d:c);
    }
    expect(await rows('payment_allocations')).toEqual(before.allocations);
    const audit=(await mergeAudit()).slice(auditBefore).map(r=>[r.entity,r.entity_id,JSON.parse(r.after_json).source_family_id].join(':')).sort();
    expect(audit).toEqual(['invoices:'+b+':'+a,'payments:'+b+':'+a,'invoices:'+c+':'+b,'payments:'+c+':'+b].sort());
    const settled=await snapshot();await (await plan(a,b)).commitByRuntime();await (await plan(b,c)).commitByRuntime();expect(await snapshot()).toEqual(settled);
  });
  it('late B→C event also moves A rows whose A→B handler was not processed',async()=>{
    const a=await family(1),b=await family(2),c=await family(3),d=await family(4);
    for(const [index,f] of [a,b,d].entries())expect((await post(pay(f,[allocation(await invoice(f))],index+1))).status).toBe(200);
    const before=await snapshot(),auditBefore=(await mergeAudit()).length;
    await markMerged(a,b);await markMerged(b,c);await (await plan(b,c)).commitByRuntime();
    for(const table of ['invoices','payments'] as const){
      const after=await rows(table);expect(financialFacts(after)).toEqual(financialFacts(before[table]));
      for(const r of before[table])expect(after.find(x=>x.id===r.id)!.family_id).toBe(r.family_id===d?d:c);
    }
    expect(await rows('payment_allocations')).toEqual(before.allocations);expect((await mergeAudit()).length-auditBefore).toBe(2);
    const settled=await snapshot();await (await plan(a,b)).commitByRuntime();expect(await snapshot()).toEqual(settled);
  });
  it('canonical-family assert prevents moving money to a target that merged after planning',async()=>{
    const a=await family(1),b=await family(2),c=await family(3);
    expect((await post(pay(a,[allocation(await invoice(a))]))).status).toBe(200);
    await markMerged(a,b);const tx=await plan(a,b);await markMerged(b,c);const before=await snapshot();
    await expect(tx.commitByRuntime()).rejects.toMatchObject({code:'conflict',message:'record changed since you loaded it; reload'});
    expect(await snapshot()).toEqual(before);
    await (await plan(a,b)).commitByRuntime();
    for(const table of ['invoices','payments'])expect((await rows(table))[0]!.family_id).toBe(c);
  });
  it('unmerged source is a no-op and empty tables produce no fake merge audits',async()=>{
    const a=await family(1),b=await family(2),c=await family(3),i=await invoice(a),before=await snapshot();
    await (await plan(a,b)).commitByRuntime();expect(await snapshot()).toEqual(before);
    await markMerged(a,b);const audits=(await mergeAudit()).length;
    await (await plan(a,b)).commitByRuntime();expect((await rows('invoices')).find(r=>r.id===i)!.family_id).toBe(b);
    const added=(await mergeAudit()).slice(audits);expect(added).toHaveLength(1);expect(added[0]).toMatchObject({entity:'invoices',entity_id:b});
    await markMerged(c,b);const settled=await snapshot();await (await plan(c,b)).commitByRuntime();expect(await snapshot()).toEqual(settled);
  });
});
