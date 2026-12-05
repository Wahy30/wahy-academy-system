// M44: FX source settings. Fictional data only.
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { env } from 'cloudflare:test';
import { listFxSources,setFxSourceEnabled,testFxSource } from '../src/modules/billing/fx-settings';
import { runDaily } from '../src/worker/cron';
import { module as billing } from '../src/modules/billing/module';
import { module as chatterModule } from '../src/modules/chatter/module';
import { buildRuntime } from '../src/worker/registry';
import { resetFamilies } from './support/families-harness';
import { user,sctx,rows } from './support/finance-routes';
const now=new Date('2031-05-10T12:00:00.000Z');
const ctx=(role:'owner'|'admin'='owner')=>sctx(user(role),now);
const restore=()=>env.DB.prepare("UPDATE fx_source_settings SET enabled=1").run();
beforeEach(async()=>{await restore();await resetFamilies();});afterEach(async()=>{vi.restoreAllMocks();await restore();});
const stamp=async(code:string)=>(await env.DB.prepare('SELECT updated_at FROM fx_source_settings WHERE code=?1').bind(code).first<{updated_at:string}>())!.updated_at;
describe('M44 fx source settings',()=>{
  it('lists the fixed sources with attribution; owner and admin can read',async()=>{
    const r=await listFxSources(ctx('admin'));
    expect(r.sources.map(s=>[s.code,s.enabled])).toEqual([['open_er_api',true],['fawaz_jsdelivr',true],['fawaz_pages',true]]);
    expect(r.sources[0]!.attribution).toEqual({text:'Rates By Exchange Rate API',url:'https://www.exchangerate-api.com'});
  });
  it('owner disables one source (audited); the last two cannot be disabled, in code and in the database',async()=>{
    const a=await setFxSourceEnabled(ctx(),{code:'fawaz_pages',enabled:false,expected_updated_at:await stamp('fawaz_pages')});
    expect(a).toEqual({code:'fawaz_pages',enabled:false});
    expect((await rows('audit_log')).filter(x=>x.entity==='fx_source_settings'&&x.entity_id==='fawaz_pages')).toHaveLength(1);
    await expect(setFxSourceEnabled(ctx(),{code:'fawaz_jsdelivr',enabled:false,expected_updated_at:await stamp('fawaz_jsdelivr')})).rejects.toMatchObject({code:'conflict'});
    await expect(env.DB.prepare("UPDATE fx_source_settings SET enabled=0 WHERE code='fawaz_jsdelivr'").run()).rejects.toThrow();
    await expect(env.DB.prepare("DELETE FROM fx_source_settings WHERE code='open_er_api'").run()).rejects.toThrow();
  });
  it('is owner only, validates the code and flag, and rejects a stale stamp',async()=>{
    const t=await stamp('open_er_api');
    await expect(setFxSourceEnabled(ctx('admin'),{code:'open_er_api',enabled:false,expected_updated_at:t})).rejects.toMatchObject({code:'forbidden'});
    await expect(setFxSourceEnabled(ctx(),{code:'bad',enabled:false,expected_updated_at:t})).rejects.toMatchObject({code:'validation'});
    await expect(setFxSourceEnabled(ctx(),{code:'open_er_api',enabled:'no',expected_updated_at:t})).rejects.toMatchObject({code:'validation'});
    await expect(setFxSourceEnabled(ctx(),{code:'open_er_api',enabled:false,expected_updated_at:'2020-01-01T00:00:00.000Z'})).rejects.toMatchObject({code:'conflict'});
  });
  it('test connection fetches one fixed source and writes nothing; owner only',async()=>{
    vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(JSON.stringify({result:'success',time_last_update_unix:1936137600,rates:{EGP:48.5}})));
    const before=(await rows('exchange_rates')).length;
    expect(await testFxSource(ctx(),{code:'open_er_api'})).toEqual({code:'open_er_api',ok:true,rate_scaled:48_500_000,error:null});
    expect((await rows('exchange_rates')).length).toBe(before);
    vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response('x',{status:503}));
    expect(await testFxSource(ctx(),{code:'fawaz_pages'})).toEqual({code:'fawaz_pages',ok:false,rate_scaled:null,error:'http_503'});
    await expect(testFxSource(ctx('admin'),{code:'open_er_api'})).rejects.toMatchObject({code:'forbidden'});
    await expect(testFxSource(ctx(),{code:'http://evil.example'})).rejects.toMatchObject({code:'validation'});
  });
  it('the daily job only calls enabled sources',async()=>{
    await setFxSourceEnabled(ctx(),{code:'fawaz_pages',enabled:false,expected_updated_at:await stamp('fawaz_pages')});
    const urls:string[]=[];
    vi.spyOn(globalThis,'fetch').mockImplementation(async(u:RequestInfo|URL)=>{urls.push(String(u));return new Response(JSON.stringify(String(u).includes('open.er-api')?{result:'success',rates:{EGP:48}}:{usd:{egp:48}}));});
    await runDaily({...env,APP_ENV:'staging'} as never,buildRuntime([billing,chatterModule]),new Date('2031-05-11T10:00:00.000Z'));
    expect(urls.sort()).toEqual(['https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json','https://open.er-api.com/v6/latest/USD']);
  });
});
