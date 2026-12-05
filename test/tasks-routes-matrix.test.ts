// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Q17 UNCONFIRMED — fictional fixtures; test the registered HTTP surface, not only scopeFor.
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { isPermission, scopeFor, type Permission } from '../src/contracts/permissions';
import { ROLES, type Role } from '../src/contracts/types';
import { MODULES } from '../src/worker/modules';
import { ulid } from '../src/shared/ulid';
import { call, count } from './support/harness';
import { createCard, frt, req, resetFamilies } from './support/families-harness';

const url='/api/tasks', at='2027-01-15T12:00:00.000Z', earlier='2027-01-14T12:00:00.000Z';
const grants={owner:'all',admin:'all',sales:'own',coordinator:'all',accountant:null,marketing:null,teacher:null} as const;
// Cast solely so the regression suite compiles against the pre-change permission union as well.
const permission='tasks.read' as Permission;
const read=(path:string,role:Role)=>call(frt,'GET',url+path,{role});
type Fixture={scope?:'family'|'teacher'|'system';family?:string|null;teacher?:string|null;assignee?:string;type?:string;status?:'open'|'done'|'cancelled';due?:string;deleted?:string|null};
async function task(x:Fixture={}) {
  const id=ulid();
  await env.DB.prepare('INSERT INTO tasks(id,scope,family_id,teacher_id,type_key,title,due_at,assignee_id,status,dedupe_key,created_at,updated_at,deleted_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(id,x.scope??'family',x.family??null,x.teacher??null,x.type??'followup','FAKE_PRIVATE_TITLE fake@example.test',x.due??at,x.assignee??'u_sales',x.status??'open','FAKE_INTERNAL_KEY:'+id,at,at,x.deleted??null).run();
  return id;
}
const listIds=async(path:string,role:Role)=>{
  const r=await read(path,role);expect(r.status).toBe(200);
  const j=await r.json() as {rows:{id:string}[];next_cursor:string|null};
  return j.rows.map(x=>x.id).sort();
};
async function setup() {
  const own=(await createCard('+12125550101')).family.id, other=(await createCard('+12125550102',{assignee_id:'u_sales2'})).family.id;
  const tr=await req('POST','/teachers','admin',{name:'Fake Teacher',gender:'female',subjects:['tajweed'],languages:['ar'],max_weekly_minutes:600,user_id:'u_teacher'});
  expect(tr.status).toBe(201);
  const teacher=tr.json.teacher.id as string;
  const mine=await task({family:own}), otherTask=await task({family:other,assignee:'u_sales2'}), assignedWrongFamily=await task({family:other}), assignedOther=await task({family:own,assignee:'u_sales2'});
  const queue=await task({family:own,assignee:'role:coordinator'}), coordination=await task({scope:'teacher',teacher,type:'teacher_near_capacity',assignee:'role:coordinator'});
  const personal=await task({scope:'teacher',teacher,type:'progress_report_fill',assignee:'u_teacher'}), system=await task({scope:'system',type:'system_alert',assignee:'role:admin'});
  const finance=await task({family:own,type:'early_warning_overdue'}), reward=await task({family:own,type:'referral_reward'});
  const done=await task({family:own,status:'done'}), deleted=await task({family:own,deleted:at});
  return {own,other,mine,otherTask,assignedWrongFamily,assignedOther,queue,coordination,personal,system,finance,reward,done,deleted};
}
beforeEach(resetFamilies);

describe('tasks.read contract and row-level access',()=>{
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  it('registers the read routes and owner/admin-only task write routes',()=>{
    expect(isPermission(permission)).toBe(true);
    expect(isPermission('tasks.write')).toBe(true);
    for(const role of ROLES)expect(scopeFor(role,permission)).toBe(grants[role]);
    for(const role of ROLES)expect(scopeFor(role,'tasks.write')).toBe(['owner','admin'].includes(role)?'all':null);
    expect(MODULES.find(m=>m.def.name==='tasks')!.def.routes.map(({method,path,permission})=>({method,path,permission}))).toEqual([
      {method:'GET',path:'/tasks',permission},{method:'GET',path:'/tasks/:id',permission},
      {method:'POST',path:'/tasks',permission:'tasks.write'},
      {method:'POST',path:'/tasks/:id/assign',permission:'tasks.write'},
      {method:'POST',path:'/tasks/:id/complete',permission:'tasks.write'},
      {method:'POST',path:'/tasks/:id/reschedule',permission:'tasks.write'},
    ]);
  });
  it('checks all roles, anonymous, and scoped/unscoped service tokens at both routes',async()=>{
    const f=await setup();
    for(const role of ROLES)for(const path of ['', '/'+f.mine])expect((await read(path,role)).status).toBe(grants[role]?200:403);
    for(const path of ['', '/'+f.mine]){
      expect((await call(frt,'GET',url+path)).status).toBe(401);
      for(const token of ['families.read','tasks.read','tasks.read,system.health'])expect((await call(frt,'GET',url+path,{token})).status).toBe(403);
      // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
      expect((await call(frt,'POST',url+path,{role:'owner',body:{}})).status).toBe(path?404:400);
    }
  });
  it('Gemini 150: list and detail rows carry the family display name; system tasks carry none',async()=>{
    const fam=(await createCard('+12125550103',{parent_name:'أسرة أحمد التجريبية'})).family.id;
    const familyTask=await task({family:fam}), systemTask=await task({scope:'system',type:'system_alert',assignee:'role:admin'});
    const r=await read('?status=all','owner');expect(r.status).toBe(200);
    const j=await r.json() as {rows:{id:string;family_name?:string|null}[]};
    expect(j.rows.find(x=>x.id===familyTask)?.family_name).toBe('أسرة أحمد التجريبية');
    expect(j.rows.find(x=>x.id===systemTask)?.family_name??null).toBeNull();
    const d=await read('/'+familyTask,'owner');expect(d.status).toBe(200);
    const dj=await d.json() as {task:{family_name?:string|null}};
    expect(dj.task.family_name).toBe('أسرة أحمد التجريبية');
  });
  it('sales requires BOTH task and canonical family ownership; coordinator sees operational family/teacher rows only',async()=>{
    const f=await setup();
    const all=[f.mine,f.otherTask,f.assignedWrongFamily,f.assignedOther,f.queue,f.coordination,f.personal,f.system,f.finance,f.reward].sort();
    const coordination=[f.mine,f.otherTask,f.assignedWrongFamily,f.assignedOther,f.queue,f.coordination].sort();
    for(const role of ['owner','admin'] as const)expect(await listIds('',role)).toEqual(all);
    expect(await listIds('','sales')).toEqual([f.mine]);
    expect(await listIds('','coordinator')).toEqual(coordination);
    const missing=await read('/'+ulid(),'sales');expect(missing.status).toBe(404);
    const missingBody=await missing.json();
    for(const id of all.filter(id=>id!==f.mine)){
      const r=await read('/'+id,'sales');expect(r.status).toBe(404);expect(await r.json()).toEqual(missingBody);
    }
    for(const id of [f.personal,f.system,f.finance,f.reward])expect((await read('/'+id,'coordinator')).status).toBe(404);
    for(const q of ['?scope=teacher','?scope=system','?assignee_id=u_sales2','?type_key=early_warning_overdue','?type_key=referral_reward'])expect(await listIds(q,'sales')).toEqual([]);
    expect(await listIds('?scope=system','coordinator')).toEqual([]);
    expect(await listIds('?type_key=progress_report_fill','coordinator')).toEqual([]);
    expect(await listIds('?assignee_id=role%3Acoordinator','coordinator')).toEqual([f.queue,f.coordination].sort());
    await env.DB.prepare("UPDATE families SET assignee_id='u_sales2' WHERE id=?").bind(f.own).run();
    expect(await listIds('','sales')).toEqual([]);
    expect((await read('/'+f.mine,'sales')).status).toBe(404);
  });
  it('immediately fences closed/erased families, deleted tasks and stale open contact work before handlers run',async()=>{
    const f=await setup(), target=(await createCard('+12125550103')).family.id;
    const internal=await task({family:f.own,type:'early_warning_absence'});
    await env.DB.prepare('UPDATE families SET contact_opt_out=1 WHERE id=?').bind(f.own).run();
    for(const role of ['owner','admin','sales','coordinator'] as const){
      expect((await read('/'+f.mine,role)).status).toBe(404);
      expect((await read('/'+internal,role)).status).toBe(200);
      expect((await read('/'+f.deleted,role)).status).toBe(404);
    }
    expect(await listIds('?status=done','sales')).toEqual([f.done]);
    await env.DB.prepare('UPDATE families SET merged_into_id=?,deleted_at=? WHERE id=?').bind(target,at,f.own).run();
    expect((await read('/'+internal,'owner')).status).toBe(404);
    expect((await read('/'+internal,'sales')).status).toBe(404);
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    // Separate live fixture: insert the task BEFORE erasure. Mirror the family redaction values
    // from families/service.ts:766-768, without dispatching the event (exercise the read-time fence).
    // A timestamp-only erasure leaves personal fields populated and makes the next resetFamilies UPDATE fail under migration 0010.
    const erasedFamily=(await createCard('+12125550104',{assignee_id:'u_sales2'})).family.id;
    const erasedTask=await task({family:erasedFamily,assignee:'u_sales2'});
    expect((await read('/'+erasedTask,'owner')).status).toBe(200);
    expect((await read('/'+erasedTask,'coordinator')).status).toBe(200);
    await env.DB.prepare("UPDATE families SET parent_name=NULL,email=NULL,portal_auth_version=portal_auth_version+1,state_city=NULL,notes=NULL,next_step='[REDACTED]',priority_suggested_reason=NULL,contact_opt_out=1,contact_opt_out_at=COALESCE(contact_opt_out_at,?1),anonymized_at=?1,updated_at=?1 WHERE id=?2").bind(at,erasedFamily).run();
    // Only reads after erasure: the task is still open until the outbox handler executes.
    expect(await count("SELECT COUNT(*) AS n FROM tasks WHERE id=? AND status='open'",erasedTask)).toBe(1);
    expect((await read('/'+erasedTask,'owner')).status).toBe(404);
    expect((await read('/'+erasedTask,'coordinator')).status).toBe(404);
    expect(await listIds('','owner')).not.toContain(erasedTask);
    expect(await listIds('','coordinator')).not.toContain(erasedTask);
  });
});

describe('tasks read HTTP contract',()=>{
  it('returns the real total regardless of limit and page, and never counts rows outside the caller scope',async()=>{
    await setup();
    const all=await (await read('?limit=1','admin')).json() as {rows:unknown[];total:number;next_cursor:string|null};
    expect(all.rows).toHaveLength(1);expect(all.next_cursor).not.toBeNull();
    const full=await (await read('?limit=100','admin')).json() as {rows:unknown[];total:number};
    expect(all.total).toBe(full.rows.length);expect(full.total).toBe(full.rows.length);
    const sales=await (await read('?limit=1','sales')).json() as {total:number};
    const salesFull=await (await read('?limit=100','sales')).json() as {rows:unknown[]};
    expect(sales.total).toBe(salesFull.rows.length);expect(sales.total).toBeLessThan(full.total);
  });
  it('uses a safe explicit projection, no-store, and performs no writes',async()=>{
    const f=await setup(), legacy=await task({scope:'system',type:'FAKE_UNKNOWN_TYPE',assignee:'FAKE_PRIVATE_ASSIGNEE'});
    const tables=['tasks','families','users','events','audit_log','notification_queue','task_write_requests'];
    const before=await Promise.all(tables.map(t=>count('SELECT COUNT(*) AS n FROM '+t)));
    const r=await read('','admin');expect(r.status).toBe(200);expect(r.headers.get('Cache-Control')).toBe('no-store');
    const j=await r.json() as {rows:Record<string,unknown>[];next_cursor:string|null};
    const detail=await read('/'+f.mine,'sales');expect(detail.status).toBe(200);expect(detail.headers.get('Cache-Control')).toBe('no-store');
    const d=await detail.json() as {task:Record<string,unknown>};
    expect(d.task).toEqual(j.rows.find(x=>x.id===f.mine));
    expect(d.task).toMatchObject({id:f.mine,scope:'family',type_key:'followup',family_id:f.own,assignee_id:'u_sales',status:'open',due_at:at});
    expect(Object.keys(d.task).sort()).toEqual(['id','scope','family_id','family_name','teacher_id','subscription_id','type_key','label','due_at','assignee_id','assignee_name','status','version'].sort());
    expect(typeof d.task.assignee_name).toBe('string'); // اسم المسؤول النشط بس (مش id)
    expect(d.task.version).toBe(1);
    expect(j.rows.find(x=>x.id===legacy)).toMatchObject({type_key:null,assignee_id:null,assignee_name:null});
    expect(JSON.stringify([j,d])).not.toMatch(/FAKE_PRIVATE|FAKE_INTERNAL|FAKE_UNKNOWN|fake@example|dedupe_key|template_id|created_by|token_hash|last_error/);
    expect(await Promise.all(tables.map(t=>count('SELECT COUNT(*) AS n FROM '+t)))).toEqual(before);
  });
  it('validates filter names, duplicates, enums, dates, limits, assignee, detail id and cursor',async()=>{
    for(const q of ['?nope=1','?__proto__=x','?status=open&status=done','?type_key=bad','?scope=all','?status=bad','?from=2027-02-30','?from=2027-01-16&to=2027-01-15','?from=2027-01-15&to=2027-01-15','?limit=0','?limit=101','?limit=1.2','?limit=','?assignee_id=role%3Ateacher','?cursor=bad','?cursor=']){
      expect((await read(q,'admin')).status,q).toBe(400);
    }
    expect((await read('/bad','admin')).status).toBe(400);
    expect((await read('/'+ulid()+'?scope=family','admin')).status).toBe(400);
    expect((await read('?scope=all','teacher')).status).toBe(403);
    expect((await call(frt,'GET',url+'?scope=all',{token:'tasks.read'})).status).toBe(403);
  });
  it('applies filters before pagination, uses Cairo dates, and pages equal due times without duplicates',async()=>{
    const f=await setup();
    const early=await task({family:f.own,due:earlier}), extra=await task({family:f.own});
    await task({family:f.other,due:earlier,assignee:'u_sales2'});
    expect(await listIds('?from=2027-01-15&to=2027-01-16','sales')).toEqual([f.mine,extra].sort());
    expect(await listIds('?status=done','sales')).toEqual([f.done]);
    const expected=[early,...[f.mine,extra].sort()], seen:string[]=[];
    let cursor:string|null=null;
    do {
      const r=await read('?limit=1'+(cursor?'&cursor='+encodeURIComponent(cursor):''),'sales');
      expect(r.status).toBe(200);const page=await r.json() as {rows:{id:string}[];next_cursor:string|null};
      expect(page.rows.length).toBeLessThanOrEqual(1);seen.push(...page.rows.map(x=>x.id));cursor=page.next_cursor;
      expect(seen.length).toBeLessThanOrEqual(expected.length);
    }while(cursor);
    expect(seen).toEqual(expected);
    for(let i=0;i<31;i++)await task({family:f.own});
    const page=await (await read('','sales')).json() as {rows:unknown[];next_cursor:string|null};
    expect(page.rows).toHaveLength(30);expect(page.next_cursor).toEqual(expect.any(String));
  });
});
