// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { ROLES, STAGE_KEYS } from '../src/contracts/types';
import { MAX_EVENT_ATTEMPTS } from '../src/contracts/events';
import { scopeFor } from '../src/contracts/permissions';
import { authorize } from '../src/worker/rbac';
import { cronHeartbeatKey } from '../src/worker/cron';
import { DEFAULT_SYSTEM_ALERT_ASSIGNEE } from '../src/worker/alerts';
import { readSystemHealth } from '../src/modules/reports/system-health';
import { ulid } from '../src/shared/ulid';
import { cairoToday } from '../src/shared/time';
import { call, count } from './support/harness';
import { createCard, frt, resetFamilies } from './support/families-harness';
import { warmFunnel } from './support/daily-stats-harness';

const path='/api/reports/system-health', HOUR=3_600_000;
const now=new Date('2027-05-01T22:30:00.000Z'), today='2027-05-02';
const ago=(ms:number)=>new Date(now.getTime()-ms).toISOString();
const auth=authorize({kind:'user',userId:'u_owner',role:'owner'},'system.health')!;
const ctx={db:env.DB,auth};
const read=()=>readSystemHealth(ctx,new URLSearchParams(),now);
const warm=()=>warmFunnel('2027-05-01','2027-05-03');

async function heartbeat(name:'every5m'|'daily',value:unknown){
  await env.DB.prepare(`INSERT INTO settings(id,key,value_json,created_at,updated_at)
    VALUES(?1,?2,?3,?4,?4) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at,deleted_at=NULL`)
    .bind(ulid(),cronHeartbeatKey(name),JSON.stringify(value),now.toISOString()).run();
}
async function success(name:'every5m'|'daily',age:number){
  const at=ago(age);
  await heartbeat(name,{at,status:'success',last_success_at:at,duration_ms:12,result:{failed:[]}});
}
async function event(status:string,attempts:number){
  await env.DB.prepare(`INSERT INTO events(id,name,payload_json,emitted_by,at,updated_at,status,attempts,last_error)
    VALUES(?1,'family.created',?2,'cron:test',?3,?3,?4,?5,'FAKE_PRIVATE_EVENT_ERROR')`)
    .bind(ulid(),JSON.stringify({note:'FAKE_PRIVATE_PAYLOAD'}),now.toISOString(),status,attempts).run();
}
async function job(status:string,deleted=false){
  await env.DB.prepare(`INSERT INTO jobs(id,type,status,payload_json,cursor,error,created_at,updated_at,deleted_at)
    VALUES(?1,'FAKE_PRIVATE_JOB_TYPE',?2,'{}','FAKE_PRIVATE_CURSOR','FAKE_PRIVATE_JOB_ERROR',?3,?3,?4)`)
    .bind(ulid(),status,now.toISOString(),deleted?now.toISOString():null).run();
}
async function alert(status:string,deleted=false,assignee=DEFAULT_SYSTEM_ALERT_ASSIGNEE,type='system_alert',dueAt=now.toISOString()){
  await env.DB.prepare(`INSERT INTO tasks(id,scope,type_key,title,due_at,assignee_id,status,dedupe_key,created_at,updated_at,deleted_at)
    VALUES(?1,'system',?2,'FAKE_PRIVATE_TITLE',?3,?4,?5,?6,?3,?3,?7)`)
    .bind(ulid(),type,dueAt,assignee,status,'FAKE_PRIVATE_KEY:'+ulid(),deleted?now.toISOString():null).run();
}

beforeEach(async()=>{
  await resetFamilies();
  // daily_stats append-only (triggers) — الاختبارات بتشيل الـ triggers مؤقتًا عشان تفضّي الجدول زي stage_history.
  const trigs=(await env.DB.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name IN ('daily_stats_no_delete','daily_stats_no_replace')").all<{sql:string}>()).results;
  await env.DB.batch([
    env.DB.prepare('DROP TRIGGER IF EXISTS daily_stats_no_delete'),env.DB.prepare('DROP TRIGGER IF EXISTS daily_stats_no_replace'),
    env.DB.prepare('DELETE FROM daily_stats'),
    ...trigs.map(t=>env.DB.prepare(t.sql)),
  ]);
  await env.DB.prepare('DELETE FROM settings WHERE key IN (?1,?2)').bind(cronHeartbeatKey('every5m'),cronHeartbeatKey('daily')).run();
});

describe('T10-07 system health dashboard',()=>{
  it('reports all signals healthy, including observed zero metrics and Cairo date',async()=>{
    expect(cairoToday(now)).toBe(today);
    await success('every5m',3*60_000);await success('daily',10*HOUR);await warm();
    const r=await read();
    expect(r).toMatchObject({
      as_of:now.toISOString(),today,timezone:'Africa/Cairo',
      cron:{every5m:{status:'ok',stale:false},daily:{status:'ok',stale:false}},
      events:{status:'ok',failed_count:0,retryable_failed_count:0},
      jobs:{status:'ok',queued_count:0,running_count:0,backlog_count:0,failed_count:0,backlog_status:'ok',failed_status:'ok'},
      daily_stats:{status:'ok',window_days:2},
      system_alerts:{status:'ok',open_count:0}
    });
    expect(r.daily_stats.metrics).toHaveLength(STAGE_KEYS.length+1);
    for(const m of r.daily_stats.metrics)expect(m).toMatchObject({status:'ok',last_stat_date:today,source_current:true});
    expect(r.daily_stats.metrics.map(m=>m.metric_key).sort()).toEqual([...STAGE_KEYS,'converted'].map(k=>'funnel.v1.2.'+k).sort());
  });

  it('uses strict existing cron boundaries: exactly two or 26 hours is not stale',async()=>{
    await success('every5m',2*HOUR);await success('daily',26*HOUR);
    const atBoundary=await read();
    expect(atBoundary.cron.every5m).toMatchObject({status:'ok',stale:false,threshold_ms:2*HOUR});
    expect(atBoundary.cron.daily).toMatchObject({status:'ok',stale:false,threshold_ms:26*HOUR});
    await success('every5m',2*HOUR+1);await success('daily',26*HOUR+1);
    const stale=await read();
    expect(stale.cron.every5m).toMatchObject({status:'stale',stale:true});
    expect(stale.cron.daily).toMatchObject({status:'stale',stale:true});
  });

  it('preserves unknown heartbeat and stats before their first run',async()=>{
    const r=await read();
    for(const c of [r.cron.every5m,r.cron.daily])expect(c).toMatchObject({
      status:'unknown',at:null,last_success_at:null,duration_ms:null,stale:null
    });
    expect(r.daily_stats.status).toBe('unknown');
    for(const m of r.daily_stats.metrics)expect(m).toMatchObject({status:'unknown',last_stat_date:null,source_current:null});
    expect(r.events.failed_count).toBe(0);
    expect(r.jobs.backlog_count).toBe(0);
  });

  it('recognizes legacy rows and does not invent success for a failed first run',async()=>{
    await heartbeat('every5m',{at:ago(HOUR),result:{outbox:{done:0},jobs:{done:0},hooks:{failed:[]},outbox_failed:false}});
    await heartbeat('daily',{at:ago(1_000),status:'failed',result:null,duration_ms:8,last_success_at:null});
    const r=await read();
    expect(r.cron.every5m).toMatchObject({status:'ok',last_success_at:ago(HOUR),duration_ms:null});
    expect(r.cron.daily).toMatchObject({status:'failed',last_success_at:null,stale:null,duration_ms:8});
  });

  it('preserves last successful run and exposes simultaneous failure and staleness',async()=>{
    await heartbeat('every5m',{at:ago(1_000),status:'failed',duration_ms:10,last_success_at:ago(3*HOUR),result:{hooks:{failed:['FAKE_PRIVATE_HOOK']}}});
    const r=await read();
    expect(r.cron.every5m).toMatchObject({status:'failed',stale:true,last_success_at:ago(3*HOUR)});
    expect(JSON.stringify(r)).not.toContain('FAKE_PRIVATE_HOOK');
  });

  it('does not classify malformed or future heartbeat timestamps as healthy',async()=>{
    await heartbeat('every5m',{at:'invalid',status:'success'});
    await success('daily',-1_000);
    const r=await read();
    expect(r.cron.every5m.status).toBe('unknown');
    expect(r.cron.daily.status).toBe('unknown');
  });

  it('counts terminal events independently from retries, completed events and grouped alerts',async()=>{
    await event('failed',MAX_EVENT_ATTEMPTS);
    await event('failed',MAX_EVENT_ATTEMPTS+1);
    await event('failed',MAX_EVENT_ATTEMPTS-1);
    await event('pending',0);await event('done',MAX_EVENT_ATTEMPTS);
    await alert('open');
    const r=await read();
    expect(r.events).toMatchObject({status:'failed',failed_count:2,retryable_failed_count:1});
    expect(r.system_alerts.open_count).toBe(1);
  });

  it('reports a nonempty retry queue as unknown rather than a terminal failure',async()=>{
    await event('failed',MAX_EVENT_ATTEMPTS-1);
    expect((await read()).events).toMatchObject({status:'unknown',failed_count:0,retryable_failed_count:1});
  });

  it('counts queued, running and failed jobs while excluding completed and deleted jobs',async()=>{
    await job('queued');await job('running');await job('failed');await job('done');
    await job('queued',true);await job('failed',true);
    expect((await read()).jobs).toMatchObject({
      status:'failed',queued_count:1,running_count:1,backlog_count:2,failed_count:1,backlog_status:'unknown',failed_status:'failed'
    });
  });

  it('does not invent an unhealthy backlog threshold',async()=>{
    await job('queued');
    expect((await read()).jobs).toMatchObject({status:'unknown',backlog_count:1,failed_count:0,backlog_status:'unknown',failed_status:'ok'});
  });

  // QA 4 Dec 2026: مهمة قيد التشغيل لوحدها (طابور فاضي) = سليم، مش «غير معروف».
  it('a job that is only running is not a backlog',async()=>{
    await job('running');
    expect((await read()).jobs).toMatchObject({status:'ok',queued_count:0,running_count:1,failed_count:0,backlog_status:'ok',failed_status:'ok'});
  });

  it('counts open system alerts including reassignment, not completed or deleted tasks',async()=>{
    await alert('open');await alert('open',false,'u_admin');
    await alert('done');await alert('cancelled');await alert('open',true);
    await alert('open',false,'u_admin','next_step');
    // قرار 4 Dec 2026 (Odoo): الحالة من تاريخ الاستحقاق بتوقيت القاهرة — مستحق النهارده أو متأخر = «يحتاج انتباه».
    expect((await read()).system_alerts).toMatchObject({status:'stale',open_count:2,due_today:2,overdue:0,planned:0,due_total:2});
  });

  it('an alert due tomorrow is planned (still healthy); one due yesterday is overdue (needs attention)',async()=>{
    const tomorrow=new Date(now.getTime()+36e5*24).toISOString(), yesterday=new Date(now.getTime()-36e5*24).toISOString();
    await alert('open',false,DEFAULT_SYSTEM_ALERT_ASSIGNEE,'system_alert',tomorrow);
    expect((await read()).system_alerts).toMatchObject({status:'ok',planned:1,due_today:0,overdue:0,due_total:0});
    await alert('open',false,DEFAULT_SYSTEM_ALERT_ASSIGNEE,'system_alert',yesterday);
    expect((await read()).system_alerts).toMatchObject({status:'stale',planned:1,overdue:1,due_total:1});
  });

  it('reports old stat dates and a current-date cell with an obsolete source version',async()=>{
    await warmFunnel('2027-04-29','2027-05-01');
    const key='funnel.v1.2.qualified';
    await env.DB.prepare('INSERT INTO daily_stats(stat_date,metric_key,currency,value,source_version) VALUES(?1,?2,NULL,0,999999)')
      .bind(today,key).run();
    const r=await read();
    expect(r.daily_stats.status).toBe('stale');
    expect(r.daily_stats.metrics.find(m=>m.metric_key===key)).toMatchObject({status:'stale',last_stat_date:today,source_current:false});
    expect(r.daily_stats.metrics.find(m=>m.metric_key==='funnel.v1.2.converted')).toMatchObject({status:'stale',last_stat_date:'2027-04-30',source_current:null});
    await warm();
    expect((await read()).daily_stats.status).toBe('ok');
  });

  it('invalidates a same-day summary after a late source mutation',async()=>{
    const family=(await createCard('+12125550180')).family.id;
    await warm();
    expect((await read()).daily_stats.status).toBe('ok');
    await env.DB.prepare(`INSERT INTO stage_history(id,family_id,from_stage_key,to_stage_key,at,actor,prev_id,created_at,updated_at)
      VALUES(?1,?2,'new_conversation','qualified',?3,'handler:test',NULL,?3,?3)`)
      .bind(ulid(),family,now.toISOString()).run();
    const stale=await read();
    expect(stale.daily_stats.status).toBe('stale');
    expect(stale.daily_stats.metrics.find(m=>m.metric_key==='funnel.v1.2.qualified')).toMatchObject({last_stat_date:today,source_current:false,status:'stale'});
    await warm();
    expect((await read()).daily_stats.status).toBe('ok');
  });

  it.each(ROLES)('enforces the registered HTTP permission for %s',async role=>{
    const allowed=role==='owner'||role==='admin';
    expect(scopeFor(role,'system.health')).toBe(allowed?'all':null);
    const res=await call(frt,'GET',path,{role});
    expect(res.status).toBe(allowed?200:403);
    if(allowed)expect(res.headers.get('Cache-Control')).toBe('no-store');
    else expect(await res.json()).toMatchObject({error:{code:'forbidden'}});
  });

  it('denies anonymous, service tokens and unsupported parameters',async()=>{
    expect((await call(frt,'GET',path)).status).toBe(401);
    for(const token of ['system.health','reports.read','system.health,reports.read'])expect((await call(frt,'GET',path,{token})).status).toBe(403);
    for(const query of ['?scope=all','?today=2027-01-01','?unknown=1'])expect((await call(frt,'GET',path+query,{role:'owner'})).status).toBe(400);
    expect((await call(frt,'GET',path+'?scope=all',{role:'sales'})).status).toBe(403);
    expect((await call(frt,'POST',path,{role:'owner'})).status).toBe(404);
  });

  it('rejects direct service calls using another permission or an inactive user',async()=>{
    const wrong=authorize({kind:'user',userId:'u_owner',role:'owner'},'reports.read')!;
    await expect(readSystemHealth({db:env.DB,auth:wrong},new URLSearchParams(),now)).rejects.toMatchObject({code:'forbidden'});
    await env.DB.prepare("UPDATE users SET active=0 WHERE id='u_owner'").run();
    await expect(read()).rejects.toMatchObject({code:'forbidden'});
  });

  it('GET remains read-only even with stale cron, failed jobs and open alerts; no diagnostic text leaks',async()=>{
    await success('every5m',3*HOUR);
    await event('failed',MAX_EVENT_ATTEMPTS);await job('failed');await alert('open');await warm();
    const tables=['settings','tasks','jobs','events','daily_stats','audit_log'];
    const counts=()=>Promise.all(tables.map(t=>count(`SELECT COUNT(*) AS n FROM ${t}`)));
    const before=await counts();
    const key=cronHeartbeatKey('every5m');
    const stored=()=>env.DB.prepare('SELECT value_json,updated_at FROM settings WHERE key=?1').bind(key).first();
    const heartbeatBefore=await stored();
    const direct=await read();
    expect(direct.cron.every5m.status).toBe('stale');
    for(const role of ['owner','admin'] as const){
      const res=await call(frt,'GET',path,{role});
      expect(res.status).toBe(200);
      const raw=await res.text();
      expect(raw).not.toMatch(/FAKE_PRIVATE|payload_json|last_error|dedupe_key|failed_hooks|password_hash/);
    }
    expect(await counts()).toEqual(before);
    expect(await stored()).toEqual(heartbeatBefore);
    expect(await count("SELECT COUNT(*) AS n FROM tasks WHERE dedupe_key GLOB 'cron_stale:*'")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM settings WHERE key='system.last_health_check'")).toBe(0);
  });
});
