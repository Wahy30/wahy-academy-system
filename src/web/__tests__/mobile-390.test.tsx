/// <reference types="vite/client" />
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../App';
import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import entry from '../../../index.html?raw';
import { me, own, family, stamp, start, side, response } from '../../modules/subscriptions/ui/__tests__/fixtures';
import type { FamilySummary } from '../../modules/families/ui/client';
import type { Trial } from '../../modules/trials/ui/validation';
import { menuItem } from './shell-nav';

// Vitest 4.1.12 disables CSS imports by default, including .css?raw. Read the real file in this Node-backed test.
const css=readFileSync(new NodeURL('../styles.css',import.meta.url),'utf8');
const width=390;
const sample:FamilySummary={...family,source_key:'website',stage_key:'new_conversation',priority:null,next_step:'Fake followup',next_step_at:stamp,timezone:null,updated_at:stamp,primary_phone:'+12025550101',out_of_market:false,contact_opt_out:false,ads_opt_out:false};
const end=new Date(Date.parse(start)+30*60_000).toISOString();
const trial:Trial={id:'fictional-trial',child_id:family.children[0]!.id,family_id:family.id,teacher_id:own.id,status:'booked',starts_at:start,ends_at:end,duration_min:30,cairo:side(start,end),client:null,rescheduled_from_id:null,waiting_group_link:true,group_stage:'link_pending',group_link_deadline_at:stamp,group_link_sent_at:null,group_joined_at:null,report:null,offer_sent_at:null,created_at:stamp,updated_at:stamp};
afterEach(()=>vi.unstubAllGlobals());

// jsdom parses CSS rules; it does not render layout or evaluate viewport media queries.
// Select applicable max-width rules at 390px ourselves and inspect the actual DOM hooks, not measured rectangles.
function mobileRules(sheet:CSSStyleSheet){
  const rules:CSSStyleRule[]=[];
  for(const r of Array.from(sheet.cssRules)){
    if(r.type!==4)continue;
    const media=r as CSSMediaRule,match=/^\(max-width:\s*(\d+)px\)$/.exec(media.conditionText);
    if(match&&width<=Number(match[1]))for(const rule of Array.from(media.cssRules))if(rule.type===1)rules.push(rule as CSSStyleRule);
  }
  return rules;
}
function declaration(rules:CSSStyleRule[],selector:string,property:string){
  return rules.filter(r=>r.selectorText.split(',').map(s=>s.trim()).includes(selector)).at(-1)?.style.getPropertyValue(property).trim();
}

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
it.each([
  ['الأسر','الأسر'],
  ['التجارب','قائمة التجارب'],
  ['المدرسين','قائمة المدرسين'],
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  ['المهام','قائمة المهام'],
])('390px: %s renders labelled single-column cards under the actual RTL entry',async(nav,label)=>{
  const parsed=new DOMParser().parseFromString(entry,'text/html');
  expect(parsed.documentElement.getAttribute('dir')).toBe('rtl');
  expect(parsed.querySelector('meta[name="viewport"]')?.getAttribute('content')).toContain('width=device-width');
  const oldDir=document.documentElement.getAttribute('dir');
  const host=document.createElement('div'),style=document.createElement('style');
  host.style.width=width+'px';style.textContent=css;
  document.documentElement.dir=parsed.documentElement.dir;document.head.append(style);document.body.append(host);
  const root=createRoot(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);vi.stubGlobal('innerWidth',width);
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
    const p=new URL(url,'https://fictional.test').pathname;
    if(p==='/api/auth/me')return response(me('owner'));
    if(p.startsWith('/api/settings/labels/'))return response({labels:[]});
    if(p==='/api/families')return response({families:[sample,{...sample,id:'fictional-family-2',parent_name:'أسرة تجريبية ثانية'}],next_cursor:null});
    if(p==='/api/teachers')return response({teachers:[own,{...own,id:'fictional-teacher-2',name:'مدرس تجريبي ثاني'}]});
    if(p==='/api/trials')return response({trials:[trial,{...trial,id:'fictional-trial-2'}]});
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    if(p==='/api/tasks'){const row={id:'01ARZ3NDEKTSV4RRFFQ69G5FAV',scope:'family',family_id:'01ARZ3NDEKTSV4RRFFQ69G5FAX',teacher_id:null,subscription_id:null,type_key:'followup',due_at:stamp,assignee_id:null,status:'open',version:1};return response({rows:[row,{...row,id:'01ARZ3NDEKTSV4RRFFQ69G5FAW',type_key:'early_warning_reschedules'}],next_cursor:null});}
    return response({error:{code:'not_found'}},404);
  }));
  try{
    await act(async()=>root.render(<App/>));
    const button=await menuItem(host, nav, act);
    expect(button).toBeDefined();await act(async()=>button!.click());
    const table=Array.from(host.querySelectorAll('table')).find(t=>t.getAttribute('aria-label')===label);
    expect(table).toBeDefined();expect(table!.closest('[dir="rtl"]')).toBe(document.documentElement);
    const wrap=table!.parentElement!;
    expect(wrap.classList.contains('screen-table-scroll')).toBe(true);
    expect(style.sheet,'the actual stylesheet must be parsed by jsdom').not.toBeNull();
    const base=Array.from(style.sheet!.cssRules).filter(r=>r.type===1) as CSSStyleRule[];
    expect(base.length,'the stylesheet must contain parsed desktop rules').toBeGreaterThan(0);
    expect(declaration(base,'.screen-table-scroll table','min-width')).toBe('36rem');
    // At 16px/rem the desktop minimum is 576px. The opted-in mobile rule must override it.
    expect(wrap.classList.contains('mobile-cards')).toBe(true);
    const rules=mobileRules(style.sheet!),prefix='.screen-table-scroll:not(.no-cards)';
    expect(declaration(rules,prefix+' table','min-width')).toBe('0');
    expect(declaration(rules,prefix+' table','width')).toBe('100%');
    expect(declaration(rules,prefix+' tbody','grid-template-columns')).toBe('minmax(0, 1fr)');
    expect(declaration(rules,prefix+' tbody tr','display')).toBe('grid');
    expect(declaration(rules,prefix+' tbody tr','grid-template-columns')).toBe('minmax(0, 1fr)');
    expect(declaration(rules,prefix+' td','overflow-wrap')).toBe('anywhere');
    expect(declaration(rules,prefix,'overflow-x')).toBe('visible');
    const headers=Array.from(table!.querySelectorAll('thead th'),th=>th.textContent);
    const rows=Array.from(table!.querySelectorAll('tbody tr'));expect(rows).toHaveLength(2);
    for(const row of rows)expect(Array.from(row.querySelectorAll('td'),td=>td.dataset.label)).toEqual(headers);
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    if(nav==='المهام'){
      expect(declaration(base,'.task-workspace','overflow-wrap')).toBe('anywhere');
      expect(declaration(base,'.task-workspace button','min-height')).toBe('44px');
      expect(declaration(base,'.task-workspace input','min-width')).toBe('0');
      expect(declaration(rules,'.task-workspace .sales-fields','grid-template-columns')).toBe('minmax(0,1fr)');
      const create=Array.from(host.querySelectorAll('button')).find(b=>b.textContent==='مهمة جديدة');
      expect(create).toBeDefined();
      await act(async()=>create!.click());
      const form=host.querySelector('form[aria-label="إنشاء مهمة"]');
      expect(form).not.toBeNull();
      expect(form?.closest('[dir="rtl"]')).toBe(document.documentElement);
    }
    for(const el of Array.from(host.querySelectorAll<HTMLElement>('*')))for(const key of ['width','min-width','inline-size','min-inline-size']){
      const value=el.style.getPropertyValue(key),fixed=/^(\d+(?:\.\d+)?)(px|rem)$/.exec(value);
      if(fixed)expect(Number(fixed[1])*(fixed[2]==='rem'?16:1),el.tagName+' '+key).toBeLessThanOrEqual(width);
    }
  }finally{
    await act(async()=>root.unmount());host.remove();style.remove();
    if(oldDir===null)document.documentElement.removeAttribute('dir');else document.documentElement.setAttribute('dir',oldDir);
  }
});
