import { expectErrorBody } from './support/reason-body';
// Partial Task 9 — Billing hardening C, UNREVIEWED. Fictional data only.
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { ulid } from '../src/shared/ulid';
import { createApp } from '../src/worker/app';
import { TxImpl } from '../src/worker/tx';
import { authorize } from '../src/worker/rbac';
import { def } from '../src/modules/billing/module';
import { record, type Ctx } from '../src/modules/billing/service';
import { readJson } from '../src/modules/billing/validation';
import { createCard, frt, resetFamilies } from './support/families-harness';
import { count, fakeResolver, ORIGIN } from './support/harness';

const at='2026-01-15T12:00:00.000Z',path='/api/billing/payments';
const amountError='amount must be a positive integer in minor units',dateError='paid_at must not be more than 5 minutes in the future';
const key=(n=1)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const auth=authorize({kind:'user',userId:'u_admin',role:'admin'},'billing.recordPayment')!;
beforeEach(async()=>{await env.DB.batch(['payment_allocations','invoice_lines','payments','invoices'].map(t=>env.DB.prepare('DELETE FROM '+t)));await resetFamilies();});
async function fixture(){
  const f=(await createCard('+12125550180')).family.id,i=ulid();
  await env.DB.prepare("INSERT INTO invoices(id,family_id,period_start,period_end,due_date,currency,subtotal,discount_total,total,status,created_at,updated_at) VALUES(?1,?2,'2026-01-01','2026-02-01','2026-01-05','USD',1000,0,1000,'open',?3,?3)").bind(i,f,at).run();
  return {f,i,body:{family_id:f,amount:100,currency:'USD',paid_at:at,idempotency_key:key(),allocations:[{invoice_id:i,amount:100}]}};
}
const rows=async(t:string)=>(await env.DB.prepare('SELECT * FROM '+t+' ORDER BY id').all()).results;
const snapshot=async()=>({invoices:await rows('invoices'),payments:await rows('payments'),allocations:await rows('payment_allocations'),history:await rows('stage_history'),families:await rows('families'),events:await rows('events'),audit:await count('SELECT COUNT(*) AS n FROM audit_log')});
async function raw(body:BodyInit|null,length?:string){
  const ctx=createExecutionContext(),app=createApp(frt,{resolvePrincipal:fakeResolver});
  const request=new Request(ORIGIN+path,{method:'POST',headers:{'content-type':'application/json','x-test-role':'admin',origin:ORIGIN},body});
  if(length!==undefined)request.headers.set('content-length',length);
  const r=await app.fetch(request,env,ctx);await waitOnExecutionContext(ctx);return r;
}
async function bad(text:BodyInit|null,message:string,length?:string){
  const before=await snapshot(),r=await raw(text,length);
  expect(r.status).toBe(400);expectErrorBody(await r.json(),'validation',message);expect(await snapshot()).toEqual(before);
}
function serviceCtx(now:Date):Ctx{return {db:env.DB,auth,now,tx:new TxImpl({db:env.DB,module:def,actor:'user:u_admin',now:()=>now})};}

describe('strict payment JSON on real HTTP route',()=>{
  it.each(['100.000000000000001','100.0','1e2','1E+2','100e0','-0','1e-999','9007199254740991.1'])('rejects numeric lexeme %s in both amount locations',async token=>{
    const {body}=await fixture(),text=JSON.stringify(body);
    await bad(text.replace('"amount":100','"amount":'+token),amountError);
    const index=text.lastIndexOf('"amount":100');
    await bad(text.slice(0,index)+text.slice(index).replace('"amount":100','"amount":'+token),amountError);
  });
  it.each(['0100','-0100','+100','100.','NaN','Infinity'])('rejects invalid JSON number %s',async token=>{
    const {body}=await fixture();await bad(JSON.stringify(body).replace('"amount":100','"amount":'+token),'invalid JSON or UTF-8');
  });
  it('rejects duplicate root keys including identical values, escaped spellings and conflicting currencies',async()=>{
    const {body}=await fixture(),text=JSON.stringify(body);
    for(const extra of ['"amount":100,','"amount":200,','"\\u0061mount":100,','"currency":"EGP",','"idempotency_key":"'+key(2)+'",','"family_id":"'+ulid()+'",'])await bad('{'+extra+text.slice(1),'invalid JSON or UTF-8');
  });
  it('rejects duplicate keys nested in allocation objects, arrays and unknown nested fields',async()=>{
    const {body}=await fixture(),text=JSON.stringify(body),index=text.lastIndexOf('"amount":100');
    await bad(text.slice(0,index)+'"amount":100,"\\u0061mount":100'+text.slice(index+'"amount":100'.length),'invalid JSON or UTF-8');
    await bad(text.slice(0,-1)+',"extra":[{"deep":{"x":1,"\\u0078":1}}]}','invalid JSON or UTF-8');
  });
  it('allows escaped keys, independent object scopes, whitespace and ordinary integers',async()=>{
    const {body}=await fixture(),text=JSON.stringify(body).replace('"amount":100','"\\u0061mount" \t:\r\n 100');
    const r=await raw(text);expect(r.status).toBe(200);expect(await count('SELECT COUNT(*) AS n FROM payments')).toBe(1);
    const sample='{"x":[{"x":1},{"x":2}],"s":"escaped \\"quote\\" { [ 1.0 e2 -0 }","t":"\\\\","u":"\\u0061"}';
    const parsed=await readJson(new Request(ORIGIN+path,{method:'POST',headers:{'content-type':'application/json'},body:sample}));
    expect(parsed).toEqual(JSON.parse(sample));
  });
  it.each([' ','\t','\r','\n',' \t\r\n'])('rejects duplicate keys with whitespace %j before the colon',async whitespace=>{
    const {body}=await fixture(),text=JSON.stringify(body);
    await bad('{"amount"'+whitespace+':200,'+text.slice(1),'invalid JSON or UTF-8');
    await bad('{"amount":200,'+text.slice(1).replace('"amount":100','"amount"'+whitespace+':100'),'invalid JSON or UTF-8');
  });
  it.each(['a"b','a\\'])('rejects duplicate escaped key %j',async name=>{
    const encoded=JSON.stringify(name);
    await bad('{'+encoded+':1,'+encoded+':2}','invalid JSON or UTF-8');
    // A distinct escaped key is valid JSON; test the parser separately from payment field allowlisting.
    const sample=JSON.stringify({[name]:1,[name+'c']:2});
    const parsed=await readJson(new Request(ORIGIN+path,{method:'POST',headers:{'content-type':'application/json'},body:sample}));
    expect(parsed).toEqual({[name]:1,[name+'c']:2});
  });
  it('restores the root key scope after nested objects and arrays while allowing sibling allocation keys',async()=>{
    const {f,i,body}=await fixture(),j=ulid();
    await env.DB.prepare("INSERT INTO invoices(id,family_id,period_start,period_end,due_date,currency,subtotal,discount_total,total,status,created_at,updated_at) SELECT ?1,family_id,period_start,period_end,due_date,currency,subtotal,discount_total,total,status,created_at,updated_at FROM invoices WHERE id=?2").bind(j,i).run();
    const {family_id,...rest}=body,allocations=[{invoice_id:i,amount:1},{invoice_id:j,amount:2}],tail=JSON.stringify({...rest,amount:3,allocations});
    const root='"family_id":'+JSON.stringify(family_id),valid=tail.slice(0,-1)+','+root+'}';
    // Both copies after the nested array, and one copy on each side of it.
    await bad(valid.slice(0,-1)+',"family_id":'+JSON.stringify(ulid())+'}','invalid JSON or UTF-8');
    await bad('{'+root+','+valid.slice(1),'invalid JSON or UTF-8');
    await bad('{"outer":{"x":1},"outer":2}','invalid JSON or UTF-8');
    const r=await raw(valid);expect(r.status).toBe(200);
    expect(await r.json()).toEqual({payment_id:expect.any(String),reference:expect.stringMatching(/^PAY\/\d{4}\/\d{5}$/),amount:3,currency:'USD',allocations:allocations.map(a=>({...a,status:'partial'})).sort((a,b)=>a.invoice_id.localeCompare(b.invoice_id)),ledger_warning:expect.any(String)});
    expect(await count('SELECT COUNT(*) AS n FROM payments WHERE family_id=?1',f)).toBe(1);
    expect(await count('SELECT COUNT(*) AS n FROM payment_allocations')).toBe(2);
  });
  it('iterative scanner detects duplicate keys deep in bounded valid JSON without recursion',async()=>{
    const text='['.repeat(2000)+'{"x":1,"x":2}'+']'.repeat(2000);
    await bad(text,'invalid JSON or UTF-8');
  });
  it('retains byte limit, chunked UTF-8 and grammar errors',async()=>{
    const {body}=await fixture(),text=JSON.stringify(body),exact=text+' '.repeat(16384-text.length);
    const stream=(s:string)=>new ReadableStream<Uint8Array>({start(c){c.enqueue(new TextEncoder().encode(s.slice(0,8192)));c.enqueue(new TextEncoder().encode(s.slice(8192)));c.close();}});
    await bad(exact+' ','body too large or invalid Content-Length','16385');await bad(stream(exact+' '),'body too large');
    await bad(text.slice(0,-1),'invalid JSON or UTF-8');
    const bytes=new ArrayBuffer(text.length),view=new Uint8Array(bytes);view.set(new TextEncoder().encode(text));view[2]=255;
    await bad(bytes,'invalid JSON or UTF-8');
    expect((await raw(stream(exact))).status).toBe(200);
  });
});

describe('new payment date, exact replay and fixed skew',()=>{
  it('rejects future HTTP payment without writes; no arbitrary backdate cutoff',async()=>{
    const {body}=await fixture();
    await bad(JSON.stringify({...body,paid_at:new Date(Date.now()+10*60*1000).toISOString()}),dateError);
    expect((await raw(JSON.stringify({...body,paid_at:'2000-01-01T00:00:00.000Z'}))).status).toBe(200);
  });
  it('uses fixed context clock, accepts exactly five minutes, rejects one ms over and preserves exact replay',async()=>{
    const {body}=await fixture(),now=new Date(at),limit=new Date(now.getTime()+300000).toISOString(),over=new Date(now.getTime()+300001).toISOString();
    const before=await snapshot();
    await expect(record(serviceCtx(now),{...body,paid_at:over})).rejects.toMatchObject({code:'validation',reasonCode:'paid_at_future'});
    expect(await snapshot()).toEqual(before);
    const accepted={...body,paid_at:limit},result=await record(serviceCtx(now),accepted),settled=await snapshot();
    // A replay must remain valid even if the request clock moves backwards.
    const earlier=new Date(now.getTime()-3600000);
    expect(await record(serviceCtx(earlier),accepted)).toEqual(result);expect(await snapshot()).toEqual(settled);
    await expect(record(serviceCtx(earlier),{...accepted,idempotency_key:key(2)})).rejects.toMatchObject({code:'validation',reasonCode:'paid_at_future'});
    expect(await snapshot()).toEqual(settled);
  });
});
