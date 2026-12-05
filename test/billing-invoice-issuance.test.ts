// Pilot invoice issuance: fictional local D1, real transactions, no HTTP or gateway.
import { env } from 'cloudflare:test';
import { afterEach,beforeEach,describe,expect,it } from 'vitest';
import type { Principal } from '../src/contracts/api';
import { authorize } from '../src/worker/rbac';
import { TxImpl } from '../src/worker/tx';
import { def } from '../src/modules/billing/module';
import { issueInvoice } from '../src/modules/billing/invoice-issuance';
import { record,type Ctx } from '../src/modules/billing/service';
import { ulid } from '../src/shared/ulid';
import { createCard,req,resetFamilies } from './support/families-harness';

const at='2026-01-15T12:00:00.000Z',now=new Date(at);
const admin:Principal={kind:'user',userId:'u_admin',role:'admin'},owner:Principal={kind:'user',userId:'u_owner',role:'owner'},sales:Principal={kind:'user',userId:'u_sales',role:'sales'},token:Principal={kind:'service',tokenId:'fake',scopes:['billing.recordPayment']};
function ctx(p:Principal=admin,db=env.DB):Ctx{
  return {db,now,auth:authorize(p,'billing.recordPayment')!,tx:new TxImpl({db,module:def,actor:p.kind==='user'?`user:${p.userId}`:`service:${p.tokenId}`,now:()=>now})};
}
const key=(n=1)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const rows=async(t:string)=>(await env.DB.prepare('SELECT * FROM '+t+' ORDER BY id').all()).results;
const snapshot=()=>Promise.all(['invoices','invoice_lines','invoice_issuances','payments','payment_allocations','entity_messages','audit_log','events'].map(rows));
async function clean(){
  const name='billing_issuance_no_delete',guard=await env.DB.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?1").bind(name).first<{sql:string}>();
  if(!guard)throw new Error('missing issuance delete guard');
  // الشاتر append-only (trigger) — الاختبارات بس بتشيل الـ triggers مؤقتًا عشان تفضّي الجدول.
  const chat=(await env.DB.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND name IN ('entity_messages_no_update','entity_messages_no_delete')").all<{name:string;sql:string}>()).results;
  await env.DB.batch([env.DB.prepare('DROP TRIGGER '+name),env.DB.prepare('DELETE FROM invoice_issuances'),
    ...chat.map(t=>env.DB.prepare('DROP TRIGGER '+t.name)),env.DB.prepare('DELETE FROM entity_messages'),
    ...chat.map(t=>env.DB.prepare(t.sql)),env.DB.prepare(guard.sql)]);
}
beforeEach(async()=>{await clean();await env.DB.batch(['payment_allocations','invoice_lines','payments','invoices'].map(t=>env.DB.prepare('DELETE FROM '+t)));await resetFamilies();});
afterEach(clean);
async function fixture(phone='+12125550180'){
  const f=(await createCard(phone)).family.id,t=ulid(),subs=[ulid(),ulid()],children=[ulid(),ulid()];
  await env.DB.prepare("INSERT INTO teachers(id,name,gender,max_weekly_minutes,created_at,updated_at) VALUES(?1,'Fake Teacher','male',600,?2,?2)").bind(t,at).run();
  for(let i=0;i<2;i++){
    await env.DB.prepare("INSERT INTO children(id,family_id,name,created_at,updated_at) VALUES(?1,?2,'Fake Child',?3,?3)").bind(children[i],f,at).run();
    await env.DB.prepare("INSERT INTO subscriptions(id,child_id,family_id,teacher_id,package_id,agreed_amount,currency,start_date,schedule_tz,created_at,updated_at) VALUES(?1,?2,?3,?4,'pkg_m30_w2',1000,'USD','2026-01-01','Africa/Cairo',?5,?5)").bind(subs[i],children[i],f,t,at).run();
  }
  return {f,body:{family_id:f,period_start:'2026-01-01',period_end:'2026-02-01',due_date:'2026-01-05',currency:'USD',subtotal:2000,discount_total:100,total:1900,idempotency_key:key(),lines:subs.map(subscription_id=>({subscription_id,currency:'USD',amount:1000,discount_amount:50}))}};
}
async function unchanged(fn:()=>Promise<unknown>,code:string){const before=await snapshot();await expect(fn()).rejects.toMatchObject({code});expect(await snapshot()).toEqual(before);}
describe('invoice issuance service only',()=>{
  it('issues explicit two-line invoice, audits each write, emits one event; exact replay including reversed lines is read-only',async()=>{
    const {f,body}=await fixture(),beforeAudit=await rows('audit_log'),r=await issueInvoice(ctx(owner),body);
    expect(await rows('invoices')).toMatchObject([{id:r.invoice_id,family_id:f,period_start:body.period_start,period_end:body.period_end,due_date:body.due_date,currency:'USD',subtotal:2000,discount_total:100,total:1900,status:'open',created_by:'user:u_owner'}]);
    expect(await rows('invoice_lines')).toHaveLength(2);
    // الشاتر: صف نظام في نفس ترانزاكشن الإصدار — مستحيل يبقى فيه فاتورة بلا صف، أو صف بلا فاتورة.
    expect(await rows('entity_messages')).toMatchObject([{entity_type:'invoice',entity_id:r.invoice_id,kind:'system',body:'تم إنشاء فاتورة',created_by:'module:billing'}]);
    for(const l of body.lines)expect(await rows('invoice_lines')).toContainEqual(expect.objectContaining({...l,invoice_id:r.invoice_id}));
    expect(await rows('invoice_issuances')).toMatchObject([{invoice_id:r.invoice_id,created_by:'user:u_owner',idempotency_key_hash:expect.stringMatching(/^[0-9a-f]{64}$/),request_hash:expect.stringMatching(/^[0-9a-f]{64}$/)}]);
    const events=(await rows('events')).filter(e=>e.name==='invoice.issued');expect(events).toHaveLength(1);expect(JSON.parse(String(events[0]!.payload_json))).toEqual({invoiceId:r.invoice_id,familyId:f});
    const old=new Set(beforeAudit.map(a=>a.id)),added=(await rows('audit_log')).filter(a=>!old.has(a.id));
    // 0140: الإصدار بقى كتابتين على invoices — الإدخال (بلا رقم) ثم تحديث حجز الرقم بالصيغة الجديدة
    expect(added.map(a=>a.entity).sort()).toEqual(['entity_messages','invoice_issuances','invoice_lines','invoice_lines','invoices','invoices']);expect(JSON.stringify(added)).not.toContain(body.idempotency_key);
    const numbering=added.find(a=>a.entity==='invoices'&&a.action==='update');expect(numbering).toBeDefined();
    expect(JSON.parse(String(numbering!.after_json)).reference).toMatch(/^INV\/\d{4}\/\d{5}$/);
    const settled=await snapshot();expect(await issueInvoice(ctx(owner),{...body,lines:[...body.lines].reverse()})).toEqual(r);expect(await snapshot()).toEqual(settled);
    // Existing real recording flow can still transition status; replay returns original issuance ID.
    await record(ctx(admin),{family_id:f,amount:1900,currency:'USD',paid_at:at,idempotency_key:key(9),allocations:[{invoice_id:r.invoice_id,amount:1900}]});
    expect(await rows('invoices')).toMatchObject([{status:'paid'}]);const paid=await snapshot();
    expect(await issueInvoice(ctx(owner),body)).toEqual(r);expect(await snapshot()).toEqual(paid);
  });
  it('rejects duplicate/overlapping periods, key reuse with changed facts and different actor; permits adjacent period',async()=>{
    const {body}=await fixture();await issueInvoice(ctx(),body);
    await unchanged(()=>issueInvoice(ctx(),{...body,idempotency_key:key(2)}),'conflict');
    await unchanged(()=>issueInvoice(ctx(),{...body,period_start:'2026-01-20',period_end:'2026-02-20',idempotency_key:key(3)}),'conflict');
    await unchanged(()=>issueInvoice(ctx(),{...body,due_date:'2026-01-06'}),'conflict');
    await unchanged(()=>issueInvoice(ctx(owner),body),'conflict');
    await issueInvoice(ctx(),{...body,period_start:'2026-02-01',period_end:'2026-03-01',due_date:'2026-02-05',idempotency_key:key(4)});
    expect(await rows('invoices')).toHaveLength(2);
  });
  it('rejects overlapping same-currency legacy invoices of merged predecessors',async()=>{
    const {f,body}=await fixture(),source=(await createCard('+12125550181')).family.id;
    await env.DB.prepare("INSERT INTO invoices(id,family_id,period_start,period_end,due_date,currency,subtotal,discount_total,total,status,created_at,updated_at) VALUES(?1,?2,'2026-01-01','2026-02-01','2026-01-05','USD',1000,0,1000,'open',?3,?3)").bind(ulid(),source,at).run();
    // Explicit committed merge lineage, before asynchronous billing merge handler catches up.
    await env.DB.prepare('UPDATE families SET merged_into_id=?2,deleted_at=?3,updated_at=?3 WHERE id=?1').bind(source,f,at).run();
    await unchanged(()=>issueInvoice(ctx(),body),'conflict');
  });
  it('Claude Q4: an EGP invoice for the same family and period does not block a USD invoice, but a USD one still does',async()=>{
    const {f,body}=await fixture();
    await env.DB.prepare("INSERT INTO invoices(id,family_id,period_start,period_end,due_date,currency,subtotal,discount_total,total,status,created_at,updated_at) VALUES(?1,?2,'2026-01-01','2026-02-01','2026-01-05','EGP',1000,0,1000,'open',?3,?3)").bind(ulid(),f,at).run();
    const r=await issueInvoice(ctx(owner),body);expect(r).toBeTruthy();
    await unchanged(()=>issueInvoice(ctx(owner),{...body,idempotency_key:key(9)}),'conflict');
  });
  it('rejects invalid dates/currency/totals, duplicate lines, foreign subscription and DB currency mismatch',async()=>{
    const {body}=await fixture();
    for(const over of [{currency:undefined},{total:1899},{subtotal:2001,total:1901},{discount_total:101,total:1899},{period_end:'2026-02-30'},{period_end:body.period_start},{lines:[{...body.lines[0]!,currency:'EGP'},body.lines[1]]},{lines:[body.lines[0],body.lines[0]]},{lines:[{...body.lines[0]!,amount:1000.1},body.lines[1]]}]){
      await unchanged(()=>issueInvoice(ctx(),{...body,...over}),'validation');
    }
    await unchanged(()=>issueInvoice(ctx(),{...body,currency:'EGP',lines:body.lines.map(l=>({...l,currency:'EGP'}))}),'conflict');
    await unchanged(()=>issueInvoice(ctx(),{...body,lines:[{...body.lines[0]!,subscription_id:ulid()},body.lines[1]]}),'conflict');
  });
  it('rejects sales, service, mismatched actor and stale role; no caller approval flag',async()=>{
    const {body}=await fixture();
    for(const p of [sales,token])await unchanged(()=>issueInvoice(ctx(p),body),'forbidden');
    const bad=ctx();bad.tx=new TxImpl({db:env.DB,module:def,actor:'user:u_owner',now:()=>now});
    await unchanged(()=>issueInvoice(bad,body),'forbidden');
    await unchanged(()=>issueInvoice(ctx(),{...body,approved:true}),'validation');
    await env.DB.prepare("UPDATE users SET active=0 WHERE id='u_admin'").run();
    await unchanged(()=>issueInvoice(ctx(),body),'forbidden');
  });
  it('rolls back invoice, lines, receipt and audit if outbox insert fails',async()=>{
    const {body}=await fixture(),before=await snapshot();
    await env.DB.prepare("CREATE TRIGGER test_issue_fail BEFORE INSERT ON events WHEN NEW.name='invoice.issued' BEGIN SELECT RAISE(ABORT,'test issuance rollback'); END").run();
    try{await expect(issueInvoice(ctx(),body)).rejects.toThrow(/test issuance rollback/);expect(await snapshot()).toEqual(before);}
    finally{await env.DB.prepare('DROP TRIGGER test_issue_fail').run();}
    await issueInvoice(ctx(),body);expect(await rows('invoices')).toHaveLength(1);
  });
  it.each([true,false])('commit race with %s same key returns winner or conflict, never duplicates',async(same)=>{
    const {body}=await fixture(),real=env.DB,proxy=Object.create(real) as D1Database;proxy.prepare=real.prepare.bind(real);
    let winner:{invoice_id:string}|undefined;
    proxy.batch=async statements=>{winner=await issueInvoice(ctx(),same?body:{...body,idempotency_key:key(2)});return real.batch(statements);};
    const result=issueInvoice(ctx(admin,proxy),body);
    if(same)expect(await result).toEqual(winner);else await expect(result).rejects.toMatchObject({code:'conflict'});
    expect(winner).toBeDefined();expect(await rows('invoices')).toHaveLength(1);expect(await rows('invoice_lines')).toHaveLength(2);expect(await rows('invoice_issuances')).toHaveLength(1);
    expect((await rows('events')).filter(e=>e.name==='invoice.issued')).toHaveLength(1);
  });
  it('new issuance receipt rejects raw update, delete and replace; family anonymization preserves facts',async()=>{
    const {f,body}=await fixture(),r=await issueInvoice(ctx(),body),receipt=await rows('invoice_issuances');
    for(const sql of ["UPDATE invoice_issuances SET request_hash=lower(hex(randomblob(32)))","DELETE FROM invoice_issuances","INSERT OR REPLACE INTO invoice_issuances SELECT * FROM invoice_issuances"]){
      await expect(env.DB.prepare(sql).run()).rejects.toThrow(/billing_issuance_(append_only|conflict)/);
      expect(await rows('invoice_issuances')).toEqual(receipt);
    }
    const card=await env.DB.prepare('SELECT updated_at FROM families WHERE id=?').bind(f).first<{updated_at:string}>();
    expect((await req('POST','/families/'+f+'/anonymize','admin',{reason:'erasure_request',expected_updated_at:card!.updated_at})).status).toBe(200);
    expect(await rows('invoice_issuances')).toEqual(receipt);expect(await rows('invoices')).toMatchObject([{id:r.invoice_id,total:1900}]);
    await unchanged(()=>issueInvoice(ctx(),body),'conflict');
  });
});

describe('invoice issuance mutation hardening',()=>{
  it('validates supported currency, UUID format and line-count boundary before SQL writes',async()=>{
    const {body}=await fixture();
    await unchanged(()=>issueInvoice(ctx(),{...body,currency:'XXX',lines:body.lines.map(l=>({...l,currency:'XXX'}))}),'validation');
    for(const idempotency_key of ['not-a-uuid','00000000-0000-1000-8000-000000000001','00000000-0000-4000-0000-000000000001'])await unchanged(()=>issueInvoice(ctx(),{...body,idempotency_key}),'validation');
    await unchanged(()=>issueInvoice(ctx(),{...body,lines:[]}),'validation');
    const lines=Array.from({length:51},()=>({subscription_id:ulid(),currency:'USD',amount:1,discount_amount:0}));
    await unchanged(()=>issueInvoice(ctx(),{...body,subtotal:51,discount_total:0,total:51,lines}),'validation');
  });
  it('rejects zero total/line, balanced fractional or unsafe totals and negative-zero discounts',async()=>{
    const {body}=await fixture(),[a,b]=body.lines;
    const l=(amount:number,discount_amount:number,otherAmount:number,otherDiscount:number)=>[{...a!,amount,discount_amount},{...b!,amount:otherAmount,discount_amount:otherDiscount}];
    const cases=[
      {...body,subtotal:0,discount_total:0,total:0,lines:l(0,0,0,0)},
      {...body,discount_total:2000,total:0,lines:l(1000,1000,1000,1000)},
      {...body,lines:l(0,0,2000,100)},
      {...body,lines:l(10,20,1990,80)},
      {...body,discount_total:0,total:2000,lines:l(1000,-0,1000,0)},
      {...body,discount_total:-0,total:2000,lines:l(1000,0,1000,0)},
      {...body,subtotal:2000.5,total:1900.5,lines:l(1000.5,50,1000,50)},
      {...body,subtotal:9007199254740992,discount_total:0,total:9007199254740992,lines:l(4503599627370496,0,4503599627370496,0)},
      {...body,total:NaN},{...body,total:Infinity},{...body,total:'1900'},
      {...body,discount_total:2001,total:1},
    ];
    for(const input of cases)await unchanged(()=>issueInvoice(ctx(),input),'validation');
  });
  it('rejects arrays even when non-index properties supply every valid invoice or line field',async()=>{
    const {body}=await fixture();
    await unchanged(()=>issueInvoice(ctx(),Object.assign([],body)),'validation');
    await unchanged(()=>issueInvoice(ctx(),{...body,lines:[Object.assign([],body.lines[0]!),body.lines[1]!] }),'validation');
  });
  it('requires billing write scope and a fresh transaction rather than committing caller-staged writes',async()=>{
    const {body}=await fixture();
    const read=ctx();read.auth=authorize(admin,'billing.read')!;
    await unchanged(()=>issueInvoice(read,body),'forbidden');
    const scoped=ctx();scoped.auth={...scoped.auth,scope:'own'};
    await unchanged(()=>issueInvoice(scoped,body),'forbidden');
    const issued=await issueInvoice(ctx(),body),pending=ctx();
    pending.tx.run('UPDATE invoices SET updated_at=?2 WHERE id=?1',[issued.invoice_id,'2026-01-16T12:00:00.000Z'],{entity:'invoices',entityId:issued.invoice_id,action:'update'});
    expect(pending.tx.pending).toBe(1);
    await unchanged(()=>issueInvoice(pending,{...body,period_start:'2026-02-01',period_end:'2026-03-01',due_date:'2026-02-05',idempotency_key:key(2)}),'conflict');
    expect(pending.tx.pending).toBe(1);
  });
  it('does not replay a receipt if the invoice was reassigned or soft-deleted',async()=>{
    const {f,body}=await fixture(),other=(await createCard('+12125550181')).family.id,issued=await issueInvoice(ctx(),body);
    // Simulate a pre-0056 historical attribution drift; isolate the synthetic fixture to one batch.
    const guard='billing_issued_invoice_attribution_immutable',saved=await env.DB.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?1").bind(guard).first<{sql:string}>();
    if(!saved?.sql)throw Error('missing 0056 fixture guard');
    const historical=async(write:D1PreparedStatement)=>{
      try{await env.DB.batch([env.DB.prepare('DROP TRIGGER '+guard),write,env.DB.prepare(saved.sql)]);}
      finally{if(!await env.DB.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?1").bind(guard).first())await env.DB.prepare(saved.sql).run();}
    };
    await historical(env.DB.prepare('UPDATE invoices SET family_id=?2 WHERE id=?1').bind(issued.invoice_id,other));
    await unchanged(()=>issueInvoice(ctx(),body),'conflict');
    await historical(env.DB.prepare('UPDATE invoices SET family_id=?2,deleted_at=?3 WHERE id=?1').bind(issued.invoice_id,f,at));
    await unchanged(()=>issueInvoice(ctx(),body),'conflict');
  });
  it('rejects real foreign, soft-deleted and future subscriptions despite matching currency and amounts',async()=>{
    const {body}=await fixture(),other=await fixture('+12125550181'),line=body.lines[0]!;
    await unchanged(()=>issueInvoice(ctx(),{...body,lines:[{...line,subscription_id:other.body.lines[0]!.subscription_id},body.lines[1]!] }),'conflict');
    await env.DB.prepare('UPDATE subscriptions SET deleted_at=?2 WHERE id=?1').bind(line.subscription_id,at).run();
    await unchanged(()=>issueInvoice(ctx(),body),'conflict');
    await env.DB.prepare("UPDATE subscriptions SET deleted_at=NULL,start_date='2026-02-01' WHERE id=?1").bind(line.subscription_id).run();
    await unchanged(()=>issueInvoice(ctx(),body),'conflict');
  });
  it.each(['actor','subscription','family'] as const)('rechecks %s at commit after successful initial checks',async(target)=>{
    const {f,body}=await fixture(),other=(await createCard('+12125550181')).family.id,real=env.DB,proxy=Object.create(real) as D1Database;
    proxy.prepare=real.prepare.bind(real);let raced=false;
    const before=await snapshot();
    proxy.batch=async statements=>{
      raced=true;
      if(target==='actor')await real.prepare("UPDATE users SET active=0 WHERE id='u_admin'").run();
      else if(target==='subscription')await real.prepare("UPDATE subscriptions SET currency='EGP' WHERE id=?1").bind(body.lines[0]!.subscription_id).run();
      else await real.prepare('UPDATE families SET merged_into_id=?2,deleted_at=?3,updated_at=?3 WHERE id=?1').bind(f,other,at).run();
      return real.batch(statements);
    };
    await expect(issueInvoice(ctx(admin,proxy),body)).rejects.toMatchObject({code:'conflict'});
    expect(raced).toBe(true);expect(await snapshot()).toEqual(before);
  });
  it.each(['actor','family'] as const)('lost same-key race must not replay after %s is closed',async(target)=>{
    const {f,body}=await fixture(),other=(await createCard('+12125550181')).family.id,real=env.DB,proxy=Object.create(real) as D1Database;
    proxy.prepare=real.prepare.bind(real);let winner:{invoice_id:string}|undefined,settled:Awaited<ReturnType<typeof snapshot>>|undefined;
    proxy.batch=async statements=>{
      winner=await issueInvoice(ctx(),body);
      if(target==='actor')await real.prepare("UPDATE users SET active=0 WHERE id='u_admin'").run();
      else await real.prepare('UPDATE families SET merged_into_id=?2,deleted_at=?3,updated_at=?3 WHERE id=?1').bind(f,other,at).run();
      settled=await snapshot();return real.batch(statements);
    };
    await expect(issueInvoice(ctx(admin,proxy),body)).rejects.toMatchObject({code:'conflict'});
    expect(winner).toBeDefined();expect(settled).toBeDefined();expect(await snapshot()).toEqual(settled);
    expect(await rows('invoices')).toHaveLength(1);expect(await rows('invoice_issuances')).toHaveLength(1);
    expect((await rows('events')).filter(e=>e.name==='invoice.issued')).toHaveLength(1);
  });
});
