// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ModuleImpl } from '../src/contracts/module';
import { module as core } from '../src/modules/core/module';
import { buildRuntime } from '../src/worker/registry';
import { CRON_DAILY, CRON_EVERY_5_MIN, cronHeartbeatKey, handleScheduled } from '../src/worker/cron';
import { cairoToday } from '../src/shared/time';
import { ulid } from '../src/shared/ulid';
import { call, count } from './support/harness';

const path = '/api/system/health-check', prefix = 'cron_stale:every5m:';
const clock = (hours: number) => new Date(Date.now() - hours * 3600000);
const alertCount = () => count("SELECT COUNT(*) AS n FROM tasks WHERE dedupe_key LIKE 'cron_stale:every5m:%'");
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Reset only the monitoring fixtures; audit_log remains append-only.
async function resetCronFixtures() {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM settings WHERE key IN (?1,?2,?3)').bind(cronHeartbeatKey('every5m'),cronHeartbeatKey('daily'),'system.last_health_check'),
    env.DB.prepare("DELETE FROM tasks WHERE dedupe_key GLOB 'cron_stale:every5m:*' OR dedupe_key GLOB 'cron_5m_failed:cronProbe.check:*'"),
  ]);
}
const legacy = async (name: 'every5m' | 'daily', at: Date, result: unknown) => {
  const stamp = at.toISOString();
  await env.DB.prepare('INSERT INTO settings(id,key,value_json,created_at,updated_at) VALUES(?1,?2,?3,?4,?4) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at').bind(ulid(),cronHeartbeatKey(name),JSON.stringify({at:stamp,result}),stamp).run();
};
const legacySuccess = {outbox:{done:0},jobs:{done:0},hooks:{failed:[]},outbox_failed:false};
function runtime() {
  let fail = false;
  const probe: ModuleImpl = {def:{name:'cronProbe',routes:[],tables:[],emits:[],handles:{}},api:{},every5m:{async check(){if(fail)throw Error('fictional hook error');}}};
  return {rt:buildRuntime([core,probe]), fail:()=>{fail=true;}};
}
describe('cron visibility through the registered health route',()=>{
  beforeEach(resetCronFixtures);afterEach(resetCronFixtures);
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  it('health diagnostics expose only registered job names and counts to human owner/admin, preserve unknowns and scoped service access',async()=>{
    const done=async()=>({cursor:null,done:true,processed:0});
    const probe:ModuleImpl={def:{name:'healthProbe',routes:[],tables:[],emits:[],handles:{}},api:{},jobs:{'healthProbe.failed':done,'healthProbe.clean':done,'healthProbe.unseen':done}};
    const rt=buildRuntime([core,probe]),stamp=clock(0.01).toISOString(),secret='Fake confidential job text',unknown='Fake unknown job type',ids:string[]=[];
    const add=async(type:string,status:string,deleted:string|null=null)=>{
      const id=ulid();ids.push(id);
      await env.DB.prepare('INSERT INTO jobs(id,type,status,payload_json,cursor,error,created_at,updated_at,deleted_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?7,?8)').bind(id,type,status,JSON.stringify({note:secret}),secret,secret,stamp,deleted).run();
    };
    try{
      for(const auth of [{},{role:'sales' as const},{role:'marketing' as const},{role:'coordinator' as const},{role:'teacher' as const},{token:'account.self'}]){
        const res=await call(rt,'POST',path,auth);expect(res.status).toBe(Object.keys(auth).length?403:401);
        expect(await count("SELECT COUNT(*) AS n FROM settings WHERE key='system.last_health_check'")).toBe(0);
      }
      const empty=await call(rt,'POST',path,{role:'admin'});expect(empty.status).toBe(200);
      expect(await empty.json()).toMatchObject({cron:{every5m:{at:null,last_success_at:null,duration_ms:null},daily:{at:null,last_success_at:null,duration_ms:null}},failed_jobs_by_name:{'healthProbe.failed':null,'healthProbe.clean':null,'healthProbe.unseen':null}});
      const fresh=clock(0.01),daily=clock(20);await handleScheduled(CRON_DAILY,env,rt,daily);await handleScheduled(CRON_EVERY_5_MIN,env,rt,fresh);
      await add('healthProbe.failed','failed');await add('healthProbe.failed','failed');await add('healthProbe.failed','running');await add('healthProbe.failed','failed',stamp);
      await add('healthProbe.clean','done');await add(unknown,'failed');
      for(const role of ['owner','admin'] as const){
        const res=await call(rt,'POST',path,{role});expect(res.status).toBe(200);const raw=await res.text(),body=JSON.parse(raw);
        expect(body.cron).toMatchObject({every5m:{at:fresh.toISOString(),last_success_at:fresh.toISOString()},daily:{at:daily.toISOString(),last_success_at:daily.toISOString()}});
        // Ahmed 29 Nov 2026: core now registers its Drive backup job. Was: only the three probe names.
        expect(body.failed_jobs_by_name).toEqual({'auth.passwordResetEmail':null,'core.driveBackup':null,'core.driveLink':null,'healthProbe.failed':2,'healthProbe.clean':0,'healthProbe.unseen':null});
        expect(body.unregistered_failed_job_count).toBe(1);
        expect(raw).not.toContain(secret);expect(raw).not.toContain(unknown);expect(raw).not.toContain('payload_json');expect(raw).not.toContain('"cursor"');
      }
      // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
      const service=await call(rt,'POST',path,{token:'system.health',origin:null});expect(service.status).toBe(200);
      const raw=await service.text(),body=JSON.parse(raw);
      expect(Object.keys(body).sort()).toEqual(['cron','db','dead_event_count','env','ok']);
      expect(body).toMatchObject({ok:true,db:{wrote:expect.any(String),read:expect.any(String)},dead_event_count:expect.any(Number),cron:{every5m:{at:fresh.toISOString(),last_success_at:fresh.toISOString()},daily:{at:daily.toISOString(),last_success_at:daily.toISOString()}}});
      expect(body.db.read).toBe(body.db.wrote);
      expect(body).not.toHaveProperty('failed_jobs_by_name');expect(body).not.toHaveProperty('unregistered_failed_job_count');
      expect(raw).not.toContain(secret);expect(raw).not.toContain(unknown);
      const publicHealth=await call(rt,'GET','/api/health',{});expect(publicHealth.status).toBe(200);expect(await publicHealth.json()).toEqual({ok:true,env:'local',build:'unknown'});
    }finally{for(const id of ids)await env.DB.prepare('DELETE FROM jobs WHERE id=?1').bind(id).run();}
  });
  it('owner and admin read fresh attempt, result and duration; an old daily run does not create a two-hour alert',async()=>{
    const {rt}=runtime(),fresh=clock(0.01),daily=clock(20);
    await handleScheduled(CRON_DAILY,env,rt,daily);
    await handleScheduled(CRON_EVERY_5_MIN,env,rt,fresh);
    for(const role of ['owner','admin'] as const){
      const res=await call(rt,'POST',path,{role});expect(res.status).toBe(200);
      const body=await res.json<{cron:{every5m:{duration_ms:number};daily:{duration_ms:number}}}>();
      expect(body.cron).toMatchObject({every5m:{at:fresh.toISOString(),last_success_at:fresh.toISOString(),result:'success',duration_ms:expect.any(Number)},daily:{at:daily.toISOString(),last_success_at:daily.toISOString(),result:'success',duration_ms:expect.any(Number)}});
      expect(body.cron.every5m.duration_ms).toBeGreaterThanOrEqual(0);expect(body.cron.daily.duration_ms).toBeGreaterThanOrEqual(0);
    }
    expect(await alertCount()).toBe(0);
  });
  it('a recent failed attempt keeps the old successful run; repeated authorized checks dedupe task and audit',async()=>{
    const {rt,fail}=runtime(),old=clock(3),recent=clock(0.01);
    await handleScheduled(CRON_EVERY_5_MIN,env,rt,old);fail();
    await handleScheduled(CRON_EVERY_5_MIN,env,rt,recent);
    const first=await call(rt,'POST',path,{role:'admin'});expect(first.status).toBe(200);
    const body=await first.json<{db:{wrote:string};cron:{every5m:unknown;daily:unknown}}>();
    expect(body.cron).toBeDefined();expect(body.cron.every5m).toMatchObject({at:recent.toISOString(),last_success_at:old.toISOString(),result:'failed',duration_ms:expect.any(Number),failed_hooks:['cronProbe.check']});
    const key=prefix+cairoToday(new Date(body.db.wrote));
    const task=await env.DB.prepare('SELECT id,scope,type_key FROM tasks WHERE dedupe_key=?1').bind(key).first<{id:string;scope:string;type_key:string}>();
    expect(task).toMatchObject({scope:'system',type_key:'system_alert'});
    const repeat=await call(rt,'POST',path,{role:'owner'});expect(repeat.status).toBe(200);
    expect(await count('SELECT COUNT(*) AS n FROM tasks WHERE dedupe_key=?1',key)).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE entity='tasks' AND entity_id=?1 AND action='create'",task!.id)).toBe(1);
  });
  it('legacy stale success is recognized, while anonymous and other roles cannot trigger its alert',async()=>{
    const {rt}=runtime(),old=clock(3);await legacy('every5m',old,legacySuccess);
    const anonymous=await SELF.fetch('https://example.com'+path,{method:'POST',headers:{Origin:'https://example.com'}});expect(anonymous.status).toBe(401);
    for(const role of ['sales','marketing','teacher','coordinator'] as const)expect((await call(rt,'POST',path,{role})).status).toBe(403);
    expect(await alertCount()).toBe(0);
    const res=await call(rt,'POST',path,{role:'owner'});expect(res.status).toBe(200);
    const body=await res.json<{cron:{every5m:unknown}}>();expect(body.cron).toBeDefined();
    expect(body.cron.every5m).toMatchObject({at:old.toISOString(),last_success_at:old.toISOString(),result:'success',duration_ms:null});
    expect(await alertCount()).toBe(1);
  });
  it('a failed first run has no invented success timestamp or stale-success alert',async()=>{
    const {rt,fail}=runtime();fail();await handleScheduled(CRON_EVERY_5_MIN,env,rt,clock(3));
    const res=await call(rt,'POST',path,{role:'admin'});expect(res.status).toBe(200);
    const body=await res.json<{cron:{every5m:unknown}}>();expect(body.cron).toBeDefined();
    expect(body.cron.every5m).toMatchObject({last_success_at:null,result:'failed'});expect(await alertCount()).toBe(0);
  });
  it('a late older attempt cannot overwrite the newer attempt or move last success backwards',async()=>{
    const {rt}=runtime(),newer=clock(0.01),older=clock(3);
    await handleScheduled(CRON_EVERY_5_MIN,env,rt,newer);await handleScheduled(CRON_EVERY_5_MIN,env,rt,older);
    const res=await call(rt,'POST',path,{role:'admin'});expect(res.status).toBe(200);
    const body=await res.json<{cron:{every5m:unknown}}>();expect(body.cron).toBeDefined();
    expect(body.cron.every5m).toMatchObject({at:newer.toISOString(),last_success_at:newer.toISOString(),result:'success'});expect(await alertCount()).toBe(0);
  });
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  it('a failed attempt after a recent success is not stale, including repeated health checks',async()=>{
    const {rt,fail}=runtime(),successful=clock(1),recent=clock(0.01);
    const tick=await handleScheduled(CRON_EVERY_5_MIN,env,rt,successful);
    expect(tick.outbox).not.toBeNull();expect(tick.outbox_failed).toBe(false);expect(tick.hooks.failed).toEqual([]);
    fail();await handleScheduled(CRON_EVERY_5_MIN,env,rt,recent);
    for(const role of ['admin','owner'] as const){
      const res=await call(rt,'POST',path,{role});expect(res.status).toBe(200);
      const body=await res.json<{cron:{every5m:unknown}}>();expect(body.cron).toBeDefined();
      expect(body.cron.every5m).toMatchObject({at:recent.toISOString(),last_success_at:successful.toISOString(),result:'failed',failed_hooks:['cronProbe.check']});
      expect(await alertCount()).toBe(0);
    }
  });
});
