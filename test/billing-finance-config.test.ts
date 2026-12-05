// 3D1: real service calls and independent D1 trigger checks; fictional data, no production settings.
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Equal receipts in this older scenario are intentional; acknowledge only the specified writes.
import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectErrorBody } from './support/reason-body';
import { ulid } from '../src/shared/ulid';
import type { Principal } from '../src/contracts/api';
import { authorize } from '../src/worker/rbac';
import { TxImpl } from '../src/worker/tx';
import { def } from '../src/modules/billing/module';
import { record, type Ctx } from '../src/modules/billing/service';
import { createRequest, decide } from '../src/modules/billing/requests';
import { createCard, frt, resetFamilies } from './support/families-harness';
import { call } from './support/harness';

const at=new Date(Date.now()-2*86400000).toISOString(),now=new Date(at),maxKey='finance.max_allocations',skewKey='finance.future_skew_minutes';
const sales:Principal={kind:'user',userId:'u_sales',role:'sales'},admin:Principal={kind:'user',userId:'u_admin',role:'admin'};
function ctx(p:Principal=admin,clock=now,db=env.DB):Ctx{
  if(p.kind!=='user')throw new Error('fixture requires human');
  return {db,now:clock,auth:authorize(p,'billing.recordPayment')!,tx:new TxImpl({db,module:def,actor:`user:${p.userId}`,now:()=>clock})};
}
const run=(sql:string,...args:unknown[])=>env.DB.prepare(sql).bind(...args).run();
const rows=async(t:string)=>(await env.DB.prepare('SELECT * FROM '+t+' ORDER BY '+(t==='event_handlers_done'?'event_id,handler':'id')).all()).results;
const snapshot=()=>Promise.all(['payment_requests','payment_request_allocations','payments','payment_allocations','invoices','invoice_lines','families','stage_history','settings','events','event_handlers_done','audit_log'].map(rows));
async function cleanup(){
  const names=['billing_request_allocation_no_delete','billing_request_no_delete'];
  const trgs=await Promise.all(names.map(name=>env.DB.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?1").bind(name).first<{sql:string}>()));
  if(trgs.some(t=>!t?.sql))throw new Error('missing request delete guard');
  await env.DB.batch([...names.map(name=>env.DB.prepare('DROP TRIGGER '+name)),...['payment_request_allocations','payment_requests','payment_allocations','invoice_lines','payments','invoices'].map(t=>env.DB.prepare('DELETE FROM '+t)),...trgs.map(t=>env.DB.prepare(t!.sql)),env.DB.prepare('DELETE FROM settings WHERE key IN (?1,?2)').bind(maxKey,skewKey)]);
}
beforeEach(async()=>{await cleanup();await resetFamilies();});
afterEach(cleanup);
async function setting(key:string,raw:string|null,deleted=false){
  await run('DELETE FROM settings WHERE key=?1',key);
  if(raw!==null)await run('INSERT INTO settings(id,key,value_json,created_at,updated_at,deleted_at) VALUES(?1,?2,?3,?4,?4,?5)',ulid(),key,raw,at,deleted?at:null);
}
async function fixture(n:number){
  const f=(await createCard('+12125550180')).family.id,ids=Array.from({length:n},()=>ulid());
  await env.DB.batch(ids.map(id=>env.DB.prepare("INSERT INTO invoices(id,family_id,period_start,period_end,due_date,currency,subtotal,discount_total,total,status,created_at,updated_at) VALUES(?1,?2,'2026-01-01','2026-02-01','2026-01-05','USD',1000,0,1000,'open',?3,?3)").bind(id,f,at)));
  return {f,ids};
}
const key=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const body=(f:string,ids:string[],n:number,paid_at=at)=>({family_id:f,amount:ids.length,currency:'USD',paid_at,idempotency_key:key(n),allocations:ids.map(invoice_id=>({invoice_id,amount:1}))});
async function unchanged(fn:()=>Promise<unknown>,code:string,message:string){
  const before=await snapshot();await expect(fn()).rejects.toMatchObject({code,message});expect(await snapshot()).toEqual(before);
}
async function rawRequest(f:string,total:number){
  const id=ulid();
  await run("INSERT INTO payment_requests(id,family_id,amount,currency,paid_at,idempotency_key_hash,request_hash,status,created_at,created_by,updated_at) VALUES(?1,?2,?3,'USD',?4,?5,?6,'pending',?4,'user:u_sales',?4)",id,f,total,at,'a'.repeat(64),'b'.repeat(64));return id;
}
const rawAlloc=(id:string,i:string)=>env.DB.prepare("INSERT INTO payment_request_allocations(id,request_id,invoice_id,currency,amount,created_at,created_by,updated_at) VALUES(?1,?2,?3,'USD',1,?4,'user:u_sales',?4)").bind(ulid(),id,i,at);
const countAlloc=async(id:string)=>(await env.DB.prepare('SELECT COUNT(*) AS n FROM payment_request_allocations WHERE request_id=?1').bind(id).first<{n:number}>())!.n;
const triggerName='billing_request_allocation_guard';
const objects=async()=>(await env.DB.prepare("SELECT type,name,sql FROM sqlite_master WHERE type IN ('trigger','index') AND sql IS NOT NULL ORDER BY name").all<{type:string;name:string;sql:string}>()).results;
describe('3D1 finance allocation policy',()=>{
  it.each([
    {raw:null,limit:10},{raw:'1',limit:1},{raw:'3',limit:3},{raw:'12',limit:12},{raw:'12.0',limit:12},{raw:'1.2e1',limit:12},{raw:'50',limit:50},
    {raw:'"12"',limit:10},{raw:'true',limit:10},{raw:'-1',limit:10},{raw:'0',limit:10},{raw:'51',limit:10},{raw:'2.5',limit:10},{raw:'null',limit:10},{raw:'[]',limit:10},{raw:'{',limit:10},{raw:'2',limit:10,deleted:true},
  ] as {raw:string|null;limit:number;deleted?:boolean}[])('request service and raw allocation trigger agree: $raw -> $limit',async({raw,limit,deleted})=>{
    await setting(maxKey,raw,deleted);const {f,ids}=await fixture(limit+1),message='expected 1–'+limit+' allocations';
    const accepted=await createRequest(ctx(sales),body(f,ids.slice(0,limit),1));
    expect(accepted.status).toBe('pending');expect(await countAlloc(accepted.request_id)).toBe(limit);
    await unchanged(()=>createRequest(ctx(sales),body(f,ids,2)),'validation',message);
    const rawId=await rawRequest(f,limit+1);
    await env.DB.batch(ids.slice(0,limit).map(i=>rawAlloc(rawId,i)));expect(await countAlloc(rawId)).toBe(limit);
    const before=await snapshot();await expect(rawAlloc(rawId,ids[limit]!).run()).rejects.toThrow(/billing_request_allocation_conflict/);
    expect(await countAlloc(rawId)).toBe(limit);expect(await snapshot()).toEqual(before);
  },20000);
  it.each([2,12,50])('direct payment and confirmation honor configured allocation limit %i',async limit=>{
    await setting(maxKey,String(limit));const {f,ids}=await fixture(limit+1),allowed=ids.slice(0,limit),message='expected 1–'+limit+' allocations';
    await unchanged(()=>record(ctx(),body(f,ids,1)),'validation',message);
    const payment=await record(ctx(),body(f,allowed,2));expect(payment.allocations).toHaveLength(limit);
    const request=await createRequest(ctx(sales),body(f,allowed,3));
    const confirmed=await decide(ctx(),request.request_id,{decision:'confirm',duplicate_ack:true});expect(confirmed.status).toBe('confirmed');
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM payment_allocations WHERE payment_id=?1').bind(confirmed.confirmed_payment_id).first<{n:number}>())!.n).toBe(limit);
  },20000);
  it('configured allocation boundaries also apply through HTTP',async()=>{
    await setting(maxKey,'2');const {f,ids}=await fixture(3),before=await snapshot();
    for(const [path,role,n] of [['/api/billing/payments','admin',1],['/api/billing/payment-requests','sales',2]] as const){
      const r=await call(frt,'POST',path,{role,body:body(f,ids,n)});expect(r.status).toBe(400);expectErrorBody(await r.json(),'validation','expected 1–2 allocations','field_invalid_format');expect(await snapshot()).toEqual(before);
    }
    for(const [path,role,n] of [['/api/billing/payments','admin',3],['/api/billing/payment-requests','sales',4]] as const)expect((await call(frt,'POST',path,{role,body:body(f,ids.slice(0,2),n)})).status).toBe(200);
  });
  it('request allocation DB guard rejects a limit lowered after the service read and rolls back the entire request',async()=>{
    await setting(maxKey,'3');const {f,ids}=await fixture(3),real=env.DB,proxy=Object.create(real) as D1Database;
    proxy.prepare=real.prepare.bind(real);let calls=0,afterSetting:Awaited<ReturnType<typeof snapshot>>|undefined;
    proxy.batch=async statements=>{calls++;await setting(maxKey,'2');afterSetting=await snapshot();return real.batch(statements);};
    await expect(createRequest(ctx(sales,now,proxy),body(f,ids,1))).rejects.toMatchObject({code:'conflict',message:'payment request conflicts with existing records'});
    expect(calls).toBe(1);expect(afterSetting).toBeDefined();expect(await snapshot()).toEqual(afterSetting);
    expect(await rows('payment_requests')).toEqual([]);expect(await rows('payment_request_allocations')).toEqual([]);
    await setting(maxKey,'3');expect((await createRequest(ctx(sales),body(f,ids,1))).status).toBe('pending');
  });
  it('lowering the limit preserves exact replays and historical facts; pending confirmation respects current limit',async()=>{
    await setting(maxKey,'3');const {f,ids}=await fixture(3),direct=body(f,ids,1),pending=body(f,ids,2);
    const payment=await record(ctx(),direct),request=await createRequest(ctx(sales),pending);
    await setting(maxKey,'2');const settled=await snapshot();
    expect(await record(ctx(),direct)).toEqual(payment);expect(await createRequest(ctx(sales),pending)).toEqual(request);expect(await snapshot()).toEqual(settled);
    await unchanged(()=>decide(ctx(),request.request_id,{decision:'confirm'}),'conflict','payment request allocations do not match amount');
    await unchanged(()=>record(ctx(),body(f,ids,3)),'validation','expected 1–2 allocations');
    await setting(maxKey,'3');expect((await decide(ctx(),request.request_id,{decision:'confirm',duplicate_ack:true})).status).toBe('confirmed');
  });
  it('0025 replaces only the old trigger and preserves populated rows and every other schema object',async()=>{
    const oldMigration=env.TEST_MIGRATIONS.find(m=>m.name.startsWith('0024_'))!,next=env.TEST_MIGRATIONS.find(m=>m.name.startsWith('0025_'))!;
    const old=oldMigration.queries.find(q=>q.includes('CREATE TRIGGER '+triggerName))!;
    expect(old).toBeDefined();expect(next.queries).toHaveLength(2);
    const latest=await objects(),newTrigger=latest.find(o=>o.name===triggerName)!;
    await env.DB.batch([env.DB.prepare('DROP TRIGGER '+triggerName),env.DB.prepare(old)]);
    try{
      const beforeObjects=await objects(),{f,ids}=await fixture(2),id=await rawRequest(f,2);
      await rawAlloc(id,ids[0]!).run();const before=await snapshot();
      await env.DB.batch(next.queries.map(q=>env.DB.prepare(q)));
      expect(await snapshot()).toEqual(before);expect(await objects()).toEqual(latest);
      const oldSql=beforeObjects.find(o=>o.name===triggerName)!.sql;
      // All conditions outside the cap expression must stay byte-for-byte unchanged.
      const prefix=oldSql.slice(0,oldSql.indexOf('<10')),suffix=oldSql.slice(oldSql.indexOf('<10')+3);
      expect(newTrigger.sql.startsWith(prefix+'<COALESCE((')).toBe(true);expect(newTrigger.sql.endsWith(suffix)).toBe(true);
      expect((await env.DB.prepare('PRAGMA foreign_key_check').all()).results).toEqual([]);
      await rawAlloc(id,ids[1]!).run();expect(await countAlloc(id)).toBe(2);
    }finally{await env.DB.batch([env.DB.prepare('DROP TRIGGER '+triggerName),env.DB.prepare(newTrigger.sql)]);}
  });
});
describe('3D1 future date policy',()=>{
  it.each([
    {raw:null,minutes:5},{raw:'0',minutes:0},{raw:'2',minutes:2},{raw:'5',minutes:5},{raw:'"2"',minutes:5},{raw:'true',minutes:5},{raw:'-1',minutes:5},{raw:'6',minutes:5},{raw:'1.5',minutes:5},{raw:'{',minutes:5},{raw:'0',minutes:5,deleted:true},
  ] as {raw:string|null;minutes:number;deleted?:boolean}[])('paid_at boundary and fallback: $raw -> $minutes minutes',async({raw,minutes,deleted})=>{
    await setting(skewKey,raw,deleted);const {f,ids}=await fixture(1),limit=now.getTime()+minutes*60000,accepted=new Date(limit).toISOString(),over=new Date(limit+1).toISOString(),message='paid_at must not be more than '+minutes+' minutes in the future';
    await unchanged(()=>record(ctx(),body(f,ids,1,over)),'validation',message);
    await unchanged(()=>createRequest(ctx(sales),body(f,ids,2,over)),'validation',message);
    expect((await record(ctx(),body(f,ids,3,accepted))).allocations).toHaveLength(1);
    const r=await createRequest(ctx(sales),body(f,ids,4,accepted));
    await unchanged(()=>decide(ctx(admin,new Date(now.getTime()-1)),r.request_id,{decision:'confirm'}),'validation',message);
    expect((await decide(ctx(),r.request_id,{decision:'confirm',duplicate_ack:true})).status).toBe('confirmed');
  });
  it('configured skew is used by HTTP for new records and requests, without sales backdating changes',async()=>{
    await setting(skewKey,'0');const {f,ids}=await fixture(1),future=new Date(Date.now()+120000).toISOString(),message='paid_at must not be more than 0 minutes in the future';
    const before=await snapshot();
    for(const [path,role,n] of [['/api/billing/payments','admin',1],['/api/billing/payment-requests','sales',2]] as const){
      const r=await call(frt,'POST',path,{role,body:body(f,ids,n,future)});expect(r.status).toBe(400);expectErrorBody(await r.json(),'validation',message,'paid_at_future');
      expect(await snapshot()).toEqual(before);
    }
    expect((await call(frt,'POST','/api/billing/payment-requests',{role:'sales',body:body(f,ids,3,at)})).status).toBe(200);
  });
  it('tightening skew does not invalidate exact replays but blocks a new confirmation until eligible',async()=>{
    await setting(skewKey,'5');const {f,ids}=await fixture(1),future=new Date(now.getTime()+120000).toISOString(),direct=body(f,ids,1,future),pending=body(f,ids,2,future);
    const p=await record(ctx(),direct),r=await createRequest(ctx(sales),pending);await setting(skewKey,'0');const before=await snapshot();
    expect(await record(ctx(),direct)).toEqual(p);expect(await createRequest(ctx(sales),pending)).toEqual(r);expect(await snapshot()).toEqual(before);
    await unchanged(()=>decide(ctx(),r.request_id,{decision:'confirm'}),'validation','paid_at must not be more than 0 minutes in the future');
    expect((await decide(ctx(admin,new Date(future)),r.request_id,{decision:'confirm',duplicate_ack:true})).status).toBe('confirmed');
  });
});
