import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import { webcrypto } from 'node:crypto';
import { App } from '../App';
import { response, me } from '../../modules/subscriptions/ui/__tests__/fixtures';
import { chunks, parseArchive } from '../../modules/imports/ui/old-chat-client';
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
const sample={phone:'+12025550101',parent_name:'أسرة تجريبية',raw_text:'ميعاد تجربة تجريبية'};
const progress={total:1,uploaded:1,assignee_id:'fictional-sales',pending:0,classified:1,converted:0,failed:0,erased:0};
const settings={provider:'fake',daily_neurons:9000,ready:true,upload_enabled:true,available_providers:['off','fake'],model:'fictional-model',test_status:'real-service test pending deployment'};
it('validates NDJSON and chunks by UTF-8 bytes without truncation',async()=>{
  vi.stubGlobal('crypto',webcrypto);try{
  const archive=await parseArchive(Array.from({length:10},()=>JSON.stringify({...sample,raw_text:'م'.repeat(2000)})).join('\n'));
  const batches=chunks(archive,'fictional-sales');expect(batches.length).toBeGreaterThan(1);expect(batches.flatMap(b=>b.rows)).toEqual(archive.rows);
  for(const b of batches){expect(b.rows.length).toBeLessThanOrEqual(10);expect(new TextEncoder().encode(JSON.stringify(b)).byteLength).toBeLessThanOrEqual(8192);}
  await expect(parseArchive(JSON.stringify({...sample,raw_text:'x'.repeat(2001)}))).rejects.toThrow();
  await expect(parseArchive('{bad JSON')).rejects.toThrow();
  }finally{vi.unstubAllGlobals();}
});
it.each(['owner','admin'] as const)('settings screen %s: owner-only, review actions and mobile CSS',async role=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);vi.stubGlobal('innerWidth',390);
  const host=document.createElement('div');host.dir='rtl';host.style.width='390px';document.body.append(host);const root=createRoot(host);
  const css=readFileSync(new NodeURL('../../modules/imports/ui/old-chat.css',import.meta.url),'utf8'),style=document.createElement('style');style.textContent=css;document.head.append(style);
  const fetcher=vi.fn(async(url:string,init?:RequestInit)=>{
    const path=new URL(url,'https://fictional.test').pathname;
    if(path==='/api/auth/me'){const user=me(role);return response({...user,permissions:role==='owner'?[...user.permissions,'imports.oldChats.manage','settings.manage']:user.permissions.filter(p=>p!=='imports.oldChats.manage')});}
    if(path.startsWith('/api/settings/labels/'))return response({labels:[]});
    if(path==='/api/settings/old-chats')return response(settings);
    if(path==='/api/users')return response({users:[{id:'fictional-sales',name:'موظف تجريبي',role:'sales',active:true}]});
    if(path==='/api/imports/old-chats/upload')return response(progress);
    if(path.endsWith('/review'))return response({rows:[{id:'fictional-chat',external_id:'upload-v1-0000',status:'classified',ai_category:'schedule_interest',priority:'hot',family_id:null,reason_key:null},{id:'fictional-chat-2',external_id:'upload-v1-0001',status:'classified',ai_category:'opt_out',priority:'cold',family_id:null,reason_key:null}],next:null});
    if(path.endsWith('/convert')&&init?.method==='POST')return response({id:'fictional-chat',family_id:'fictional-family',status:'converted'});
    return response({error:{code:'not_found'}},404);
  });vi.stubGlobal('fetch',fetcher);
  const button=(label:string)=>Array.from(host.querySelectorAll<HTMLButtonElement | HTMLAnchorElement>('button, a.launcher-link')).find(b=>b.textContent===label);
  try{
    await act(async()=>root.render(<App/>));await act(async()=>button('الإعدادات')!.click());
    const oldChatsTab=button('استيراد المحادثات القديمة');if(role==='admin')expect(oldChatsTab).toBeUndefined();else await act(async()=>oldChatsTab!.click());
    const screen=host.querySelector('.old-chat-screen');
    if(role==='admin'){expect(screen).toBeNull();expect(fetcher.mock.calls.some(([url])=>url.includes('/old-chats'))).toBe(false);return;}
    expect(screen?.getAttribute('dir')).toBe('rtl');expect(screen?.querySelector('input[type=file]')).not.toBeNull();
    await act(async()=>button('مراجعة التصنيف')!.click());
    expect(screen?.querySelectorAll('.old-chat-row')).toHaveLength(2);expect(screen?.querySelectorAll('button[aria-label^="تحويل المحادثة"]')).toHaveLength(1);
    expect(screen?.textContent).toContain('رفض التواصل');expect(screen?.textContent).not.toContain(sample.raw_text);
    await act(async()=>button('تحويل إلى بطاقة')!.click());expect(fetcher.mock.calls.some(([url,init])=>url.endsWith('/fictional-chat/convert')&&init?.method==='POST')).toBe(true);
    // jsdom validates DOM/CSS hooks, not rendered geometry. Real 390px screenshot is a staging acceptance check.
    expect(css).toContain('@media(max-width:600px)');expect(css).toContain('.old-chat-grid,.old-chat-review{grid-template-columns:minmax(0,1fr)}');expect(css).toContain('overflow-wrap:anywhere');
  }finally{await act(async()=>root.unmount());style.remove();host.remove();vi.unstubAllGlobals();}
});
