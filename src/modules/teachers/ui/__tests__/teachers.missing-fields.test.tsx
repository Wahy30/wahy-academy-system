import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLE_GRANTS } from '../../../../contracts/permissions';
import type { Me } from '../../../../web/api';
import { TeacherForm } from '../TeacherForm';
import type { TeacherLabels } from '../client';
const me:Me={user:{id:'fictional-owner',name:'موظف تجريبي',username:'fictional',role:'owner',totp_enabled:true,mfa_required:true},permissions:Object.keys(ROLE_GRANTS.owner)};
const labels={teacher_genders:[{key:'male',label:'ذكر'},{key:'female',label:'أنثى'}],teacher_subjects:[{key:'tajweed',label:'تجويد'}],teacher_languages:[{key:'ar',label:'عربي'}]} as unknown as TeacherLabels;
describe('teacher form missing fields (B8-16)',()=>{
  let host:HTMLDivElement,root:Root,saved:unknown[];
  beforeEach(()=>{
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');document.body.append(host);root=createRoot(host);saved=[];
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({users:[]}),{status:200,headers:{'content-type':'application/json'}})));
  });
  afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
  const button=(name:string)=>Array.from(host.querySelectorAll('button')).find(b=>b.textContent===name)!;
  async function click(name:string){await act(async()=>button(name).click());}
  async function set(id:string,value:string){const el=host.querySelector<HTMLInputElement|HTMLSelectElement>('#'+id)!;await act(async()=>{const proto=el instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value')!.set!.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));});}
  it('names only what is still missing, marks each field, and focuses the first one',async()=>{
    await act(async()=>root.render(<TeacherForm me={me} labels={labels} busy={false} onSave={d=>saved.push(d)} onCancel={()=>{}}/>));
    expect(button('حفظ الملف').disabled).toBe(false);
    await click('حفظ الملف');
    expect(host.textContent).toContain('فيه خانات لازم تتملى قبل الحفظ: اسم المدرس، النوع، الحد الأسبوعي بالدقائق.');
    expect(host.textContent).toContain('اكتب اسم المدرس، 120 حرف كحد أقصى.');expect(host.textContent).toContain('اختار النوع.');expect(host.textContent).toContain('اكتب الحد الأسبوعي بالدقائق');
    expect(document.activeElement).toBe(host.querySelector('#teacher-name'));
    await set('teacher-name','مدرس تجريبي');await click('حفظ الملف');
    expect(host.textContent).toContain('فيه خانات لازم تتملى قبل الحفظ: النوع، الحد الأسبوعي بالدقائق.');
    expect(host.textContent).not.toContain('اكتب اسم المدرس، 120 حرف كحد أقصى.');
    expect(document.activeElement).toBe(host.querySelector('#teacher-gender'));
    await set('teacher-gender','female');await click('حفظ الملف');
    expect(host.textContent).toContain('فيه خانات لازم تتملى قبل الحفظ: الحد الأسبوعي بالدقائق.');
    expect(document.activeElement).toBe(host.querySelector('#teacher-max_weekly_minutes'));
    await set('teacher-max_weekly_minutes','600');await click('حفظ الملف');
    expect(saved).toHaveLength(1);expect(host.querySelector('.field-error')).toBeNull();
  });
});
