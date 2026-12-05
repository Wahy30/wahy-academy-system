import { env } from 'cloudflare:test';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { runDaily } from '../src/worker/cron';
import { module as billing } from '../src/modules/billing/module';
import { module as chatterModule } from '../src/modules/chatter/module';
import { buildRuntime } from '../src/worker/registry';
const rt=buildRuntime([billing,chatterModule]);
const run=(at:Date)=>runDaily({...env,APP_ENV:'staging'} as never,rt,at);
const rows=async()=>(await env.DB.prepare("SELECT effective_date,rate_scaled,status,source,carried_from_date FROM exchange_rates WHERE created_by='cron:daily' ORDER BY effective_date,id").all<{effective_date:string;rate_scaled:number;status:string;source:string;carried_from_date:string|null}>()).results;
function stub(map:Record<string,unknown>){
  vi.spyOn(globalThis,'fetch').mockImplementation(async(u:RequestInfo|URL)=>{const url=String(u);const k=Object.keys(map).find(x=>url.includes(x));
    if(!k||map[k]===null)throw new Error('down');return new Response(JSON.stringify(map[k]),{status:200});});
}
const ok=(d:string,er:number,a=er,b=er)=>({'open.er-api.com':{result:'success',time_last_update_unix:Date.parse(d+'T00:00:01Z')/1000,rates:{EGP:er}},'jsdelivr':{date:d,usd:{egp:a}},'currency-api.pages.dev':{date:d,usd:{egp:b}}});
const D=(d:string)=>new Date(d+'T10:00:00.000Z');
describe('M43 daily FX fetch',()=>{
  beforeEach(()=>{});afterEach(()=>vi.restoreAllMocks());
  it('stores an accepted rate when two sources agree, once per day, append-only',async()=>{
    stub(ok('2031-03-01',48.5,48.6,48.4));const base=(await rows()).length;
    expect((await run(D('2031-03-01'))).failed).toEqual([]);
    const r=(await rows()).slice(base);expect(r).toEqual([{effective_date:'2031-03-01',rate_scaled:48_500_000,status:'accepted',source:'open_er_api+fawaz_jsdelivr',carried_from_date:null}]);
    await run(D('2031-03-01'));expect((await rows()).length).toBe(base+1);
  });
  it('holds and alerts when sources disagree, carrying the last usable rate forward',async()=>{
    stub(ok('2031-03-02',48.5));await run(D('2031-03-02'));
    stub(ok('2031-03-03',48.5,60,70));await run(D('2031-03-03'));
    const r=(await rows()).filter(x=>x.effective_date==='2031-03-03');
    expect(r).toEqual([{effective_date:'2031-03-03',rate_scaled:48_500_000,status:'carried',source:'carried',carried_from_date:'2031-03-02'}]);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM tasks WHERE title LIKE '%مش متفقة%'").first<{n:number}>())!.n).toBeGreaterThanOrEqual(1);
  });
  it('holds a jump over 3% (stored as held, unusable) until the owner confirms',async()=>{
    stub(ok('2031-03-04',49));await run(D('2031-03-04'));stub(ok('2031-03-05',55));await run(D('2031-03-05'));
    const r=(await rows()).filter(x=>x.effective_date==='2031-03-05');
    expect(r).toEqual([{effective_date:'2031-03-05',rate_scaled:55_000_000,status:'held',source:'open_er_api',carried_from_date:null}]);
  });
  it('when every source is down it carries the last usable rate (never the held one) and alerts',async()=>{
    stub({});await run(D('2031-03-06'));
    expect((await rows()).filter(x=>x.effective_date==='2031-03-06')).toEqual([{effective_date:'2031-03-06',rate_scaled:49_000_000,status:'carried',source:'carried',carried_from_date:'2031-03-04'}]);
  });  it('never supersedes a manual rate: keeps it and alerts when the source differs by more than 1%',async()=>{
    await env.DB.prepare("INSERT INTO exchange_rates(id,from_currency,to_currency,effective_date,rate_scaled,rate_scale,idempotency_key_hash,created_at,created_by,source,status,reference) VALUES('m1','USD','EGP','2031-03-09',49000000,1000000,'mk1','2031-03-09T00:00:00Z','user:u_owner','manual_cbe','manual','ref')").run();
    stub(ok('2031-03-09',52));await run(D('2031-03-09'));
    expect((await rows()).filter(x=>x.effective_date==='2031-03-09')).toEqual([]);
    expect((await env.DB.prepare("SELECT status,rate_scaled FROM exchange_rates WHERE effective_date='2031-03-09'").all()).results).toEqual([{status:'manual',rate_scaled:49000000}]);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM tasks WHERE title LIKE '%اليدوي%'").first<{n:number}>())!.n).toBeGreaterThanOrEqual(1);
  });
  it('keeps the original accepted date across carry chains and stops carrying once it is 5+ days stale',async()=>{
    stub(ok('2031-03-10',48.5));await run(D('2031-03-10'));
    stub({});for(const d of ['2031-03-11','2031-03-12','2031-03-13','2031-03-14','2031-03-15'])await run(D(d));
    const carried=(await rows()).filter(x=>x.status==='carried'&&x.effective_date>='2031-03-10');
    expect(carried.length).toBe(5);
    expect(carried.every(x=>x.carried_from_date==='2031-03-10')).toBe(true);
    await run(D('2031-03-16'));
    expect((await rows()).filter(x=>x.effective_date==='2031-03-16')).toEqual([]);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM tasks WHERE title LIKE '%قديم%'").first<{n:number}>())!.n).toBeGreaterThanOrEqual(1);
  });
  it('never carries a future-dated manual rate into today',async()=>{
    stub(ok('2031-03-17',48.5));await run(D('2031-03-17'));
    await env.DB.prepare("INSERT INTO exchange_rates(id,from_currency,to_currency,effective_date,rate_scaled,rate_scale,idempotency_key_hash,created_at,created_by,source,status,reference) VALUES('m2','USD','EGP','2031-04-01',70000000,1000000,'mk2','2031-03-17T00:00:00Z','user:u_owner','manual_cbe','manual','ref')").run();
    stub({});await run(D('2031-03-18'));
    expect((await rows()).filter(x=>x.effective_date==='2031-03-18')).toEqual([{effective_date:'2031-03-18',rate_scaled:48_500_000,status:'carried',source:'carried',carried_from_date:'2031-03-17'}]);
  });
  it('a repeated run on a held day does not fail or duplicate the held row',async()=>{
    stub(ok('2031-03-19',49));await run(D('2031-03-19'));
    stub(ok('2031-03-20',55));
    expect((await run(D('2031-03-20'))).failed).toEqual([]);
    expect((await run(D('2031-03-20'))).failed).toEqual([]);
    expect((await rows()).filter(x=>x.effective_date==='2031-03-20'&&x.status==='held')).toHaveLength(1);
  });
  it('a repeated run on a carried day does not fail or duplicate the carried row, and a recovered source is recorded',async()=>{
    // Rates track the future-dated manual row (2031-04-01, 70 EGP) so the jump check accepts them.
    stub(ok('2031-04-10',70));await run(D('2031-04-10'));
    stub({});await run(D('2031-04-11'));
    expect((await run(D('2031-04-11'))).failed).toEqual([]);
    expect((await rows()).filter(x=>x.effective_date==='2031-04-11')).toHaveLength(1);
    stub(ok('2031-04-11',70.2));await run(D('2031-04-11'));
    const r=(await rows()).filter(x=>x.effective_date==='2031-04-11');
    expect(r.map(x=>x.status).sort()).toEqual(['accepted','carried']);
  });
  it('a manual rate recorded while the fetch is in flight is never superseded by the automatic row',async()=>{
    vi.spyOn(globalThis,'fetch').mockImplementation(async(u:RequestInfo|URL)=>{
      const url=String(u);
      if(new URL(url).hostname==='open.er-api.com'){
        await env.DB.prepare("INSERT INTO exchange_rates(id,from_currency,to_currency,effective_date,rate_scaled,rate_scale,idempotency_key_hash,created_at,created_by,source,status,reference) VALUES('m3','USD','EGP','2031-04-20',70000000,1000000,'mk3','2031-04-20T00:00:00Z','user:u_owner','manual_cbe','manual','ref')").run();
        return new Response(JSON.stringify({result:'success',rates:{EGP:70.3}}),{status:200});
      }
      if(url.includes('jsdelivr'))return new Response(JSON.stringify({usd:{egp:70.4}}),{status:200});
      throw new Error('down');
    });
    await run(D('2031-04-20'));
    expect((await env.DB.prepare("SELECT status FROM exchange_rates WHERE effective_date='2031-04-20'").all()).results).toEqual([{status:'manual'}]);
  });
  it('مراجعة جزء ٢٣ N1: الترحيل بيرجع لآخر سعر سليم جوه الحدود — صف موروث زبالة ميتنسخش في carried جديد',async()=>{
    stub(ok('2031-03-20',48.5));await run(D('2031-03-20')); // accepted سليم
    const g=(await env.DB.prepare("SELECT sql FROM sqlite_master WHERE name='billing_exchange_rates_insert_guard'").first<{sql:string}>())!.sql;
    await env.DB.prepare('DROP TRIGGER billing_exchange_rates_insert_guard').run();
    await env.DB.prepare("INSERT INTO exchange_rates(id,from_currency,to_currency,effective_date,rate_scaled,rate_scale,idempotency_key_hash,created_at,created_by,source,status) VALUES('n1_garbage_row','USD','EGP','2031-03-21',1000000,1000000,'n1_garbage_key','2031-03-21T00:00:00Z','user:u_owner','manual_legacy','accepted')").run();
    await env.DB.prepare(g).run();
    stub({}); // المصادر كلها واقعة (نفس نمط اختبارات السلسلة)
    const rr=await run(D('2031-03-22'));
    expect(rr.failed).toEqual([]);
    expect((await rows()).filter(x=>x.effective_date==='2031-03-22')).toEqual([{effective_date:'2031-03-22',rate_scaled:48_500_000,status:'carried',source:'carried',carried_from_date:'2031-03-20'}]); // مش ١٬٠٠٠٬٠٠٠ الزبالة
  });
  it('تدقيق ٣٢ M5: سعر يدوي بتاريخ رجعي ظهر أثناء الجلب بيبطل القرار (أساس المقارنة اتغير) — مفيش صف لليوم والكرون بيفشل مغلق',async()=>{
    stub(ok('2031-04-01',48.5));await run(D('2031-04-01'));
    const base=ok('2031-04-03',48.6);let done=false;
    vi.spyOn(globalThis,'fetch').mockImplementation(async(u:RequestInfo|URL)=>{
      if(!done){done=true;await env.DB.prepare("INSERT INTO exchange_rates(id,from_currency,to_currency,effective_date,rate_scaled,rate_scale,idempotency_key_hash,created_at,created_by,source,status,reference) VALUES('m5race','USD','EGP','2031-04-02',48800000,1000000,'m5racekey','2031-04-02T00:00:00Z','user:u_owner','manual_cbe','manual','ref')").run();}
      const url=String(u);const k=Object.keys(base).find(x=>url.includes(x));return new Response(JSON.stringify((base as Record<string,unknown>)[k!]),{status:200});});
    const rr=await run(D('2031-04-03'));
    expect(rr.failed.length).toBeGreaterThan(0);
    expect((await rows()).filter(x=>x.effective_date==='2031-04-03')).toEqual([]);
  });
  it('تدقيق ٣٣ F1: صف accepted موروث خارج الحدود لليوم مبيمنعش الكرون من تسجيل سعر سليم',async()=>{
    const g=(await env.DB.prepare("SELECT sql FROM sqlite_master WHERE name='billing_exchange_rates_insert_guard'").first<{sql:string}>())!.sql;
    await env.DB.prepare('DROP TRIGGER billing_exchange_rates_insert_guard').run();
    await env.DB.prepare("INSERT INTO exchange_rates(id,from_currency,to_currency,effective_date,rate_scaled,rate_scale,idempotency_key_hash,created_at,created_by,source,status) VALUES('f1_daily_garbage','USD','EGP','2031-05-02',1000000,1000000,'f1_daily_key','2031-05-02T00:00:00Z','user:u_owner','manual_legacy','accepted')").run();
    await env.DB.prepare(g).run();
    const prev=(await env.DB.prepare("SELECT rate_scaled FROM exchange_rates WHERE from_currency='USD' AND to_currency='EGP' AND status<>'held' AND effective_date<'2031-05-02' AND rate_scaled BETWEEN 5000000 AND 500000000 ORDER BY effective_date DESC,id DESC LIMIT 1").first<{rate_scaled:number}>())?.rate_scaled??48_500_000;
    stub(ok('2031-05-02',prev/1e6));
    expect((await run(D('2031-05-02'))).failed).toEqual([]);
    expect((await rows()).filter(x=>x.effective_date==='2031-05-02')).toEqual([{effective_date:'2031-05-02',rate_scaled:prev,status:'accepted',source:'open_er_api+fawaz_jsdelivr',carried_from_date:null}]);
  });
  it('تدقيق ٣٤ N3: صف manual موروث خارج الحدود لليوم مبيمنعش الكرون من تسجيل سعر سليم',async()=>{
    const g=(await env.DB.prepare("SELECT sql FROM sqlite_master WHERE name='billing_exchange_rates_insert_guard'").first<{sql:string}>())!.sql;
    await env.DB.prepare('DROP TRIGGER billing_exchange_rates_insert_guard').run();
    await env.DB.prepare("INSERT INTO exchange_rates(id,from_currency,to_currency,effective_date,rate_scaled,rate_scale,idempotency_key_hash,created_at,created_by,source,status,reference) VALUES('n3_daily_garbage','USD','EGP','2031-06-02',1000000,1000000,'n3_daily_key','2031-06-02T00:00:00Z','user:u_owner','manual_other','manual','legacy')").run();
    await env.DB.prepare(g).run();
    const prev=(await env.DB.prepare("SELECT rate_scaled FROM exchange_rates WHERE from_currency='USD' AND to_currency='EGP' AND status<>'held' AND effective_date<'2031-06-02' AND rate_scaled BETWEEN 5000000 AND 500000000 ORDER BY effective_date DESC,id DESC LIMIT 1").first<{rate_scaled:number}>())?.rate_scaled??48_500_000;
    stub(ok('2031-06-02',prev/1e6));
    expect((await run(D('2031-06-02'))).failed).toEqual([]);
    expect((await rows()).filter(x=>x.effective_date==='2031-06-02')).toEqual([{effective_date:'2031-06-02',rate_scaled:prev,status:'accepted',source:'open_er_api+fawaz_jsdelivr',carried_from_date:null}]);
  });
  it('تدقيق ٣٤ F1: صف accepted موروث بنفس مفتاح الـ idempotency الآلي مبيمنعش البديل السليم',async()=>{
    const g=(await env.DB.prepare("SELECT sql FROM sqlite_master WHERE name='billing_exchange_rates_insert_guard'").first<{sql:string}>())!.sql;
    const key=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('fx_auto:2031-06-03:accepted')))).map(b=>b.toString(16).padStart(2,'0')).join('');
    await env.DB.prepare('DROP TRIGGER billing_exchange_rates_insert_guard').run();
    await env.DB.prepare("INSERT INTO exchange_rates(id,from_currency,to_currency,effective_date,rate_scaled,rate_scale,idempotency_key_hash,created_at,created_by,source,status) VALUES('f1k_garbage','USD','EGP','2031-06-03',1000000,1000000,?1,'2031-06-03T00:00:00Z','cron:daily','open_er_api','accepted')").bind(key).run();
    await env.DB.prepare(g).run();
    const prev=(await env.DB.prepare("SELECT rate_scaled FROM exchange_rates WHERE from_currency='USD' AND to_currency='EGP' AND status<>'held' AND effective_date<'2031-06-03' AND rate_scaled BETWEEN 5000000 AND 500000000 ORDER BY effective_date DESC,id DESC LIMIT 1").first<{rate_scaled:number}>())?.rate_scaled??48_500_000;
    stub(ok('2031-06-03',prev/1e6));
    expect((await run(D('2031-06-03'))).failed).toEqual([]);
    expect((await rows()).filter(x=>x.effective_date==='2031-06-03'&&x.rate_scaled===prev)).toHaveLength(1);
  });
  it('تدقيق ٣٤ N4: سعر مقبول اتسجل لنفس اليوم أثناء جلب المصادر ← الكرون مبيضيفش صف carried فوقه',async()=>{
    stub(ok('2031-06-04',48.5));await run(D('2031-06-03')); // موجود سعر سابق
    let done=false;
    vi.spyOn(globalThis,'fetch').mockImplementation(async()=>{
      if(!done){done=true;await env.DB.prepare("INSERT INTO exchange_rates(id,from_currency,to_currency,effective_date,rate_scaled,rate_scale,idempotency_key_hash,created_at,created_by,source,status) VALUES('n4_race','USD','EGP','2031-06-04',48500000,1000000,'n4_race_key','2031-06-04T09:00:00Z','user:u_owner','open_er_api','accepted')").run();}
      throw new Error('down');});
    await run(D('2031-06-04'));
    expect((await rows()).filter(x=>x.effective_date==='2031-06-04'&&x.status==='carried')).toEqual([]);
  });
});
