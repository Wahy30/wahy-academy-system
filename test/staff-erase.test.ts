// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Fictional staff only; no real payroll or identities.
import { beforeAll,expect,it } from 'vitest';
import { createStaffMember,listStaffMembers,anonymizeStaff } from '../src/modules/billing/departments';
import { createStaffPayroll,cancelStaffPayroll,reviseStaffPayroll } from '../src/modules/billing/staff-payroll';
import { module as billing } from '../src/modules/billing/module';
import { module as chatterModule } from '../src/modules/chatter/module';
import { buildRuntime } from '../src/worker/registry';
import { dispatchEvent } from '../src/worker/outbox';
import { auditStatement } from '../src/worker/tx';
import { call } from './support/harness';
import { env,ctx,owner,admin,resetFamilies,run,stmt,rows,teacher,competingBatch,mar } from './support/accounting-review-2';
import { authorize } from '../src/worker/rbac';
import type { Principal } from '../src/contracts/api';
const pctx=(p:Principal=admin,db?:never)=>({...ctx(p,db),auth:authorize(p,'payroll.manage')!});

beforeAll(resetFamilies,120000);
const rt=buildRuntime([billing,chatterModule]),label='Fake Staff Private Label',reason={reason:'erasure_request'};
const member=async(active=false,user_id:string|null=null,teacher_id:string|null=null)=>(await createStaffMember(ctx(admin),{department_code:teacher_id?'teachers':'sales',active,user_id,teacher_id,display_label:user_id||teacher_id?null:label})).id;
const erase=(id:string)=>anonymizeStaff(ctx(owner),id,reason);
const payroll=(id:string)=>({payroll:{staff_member_id:id,pay_type:'commission',currency:'USD',amount:1000,period_start:'2026-01-01',period_end:'2026-01-15'},idempotency_key:crypto.randomUUID()});
const financial=()=>Promise.all(['staff_payroll_documents','staff_payroll_history','payroll_documents','payroll_history','payroll_payments','journal_entries','journal_lines'].map(rows));
const state=(id:string)=>stmt('SELECT * FROM staff_members WHERE id=?1',id).first();
const events=async(id:string)=>(await stmt("SELECT id,payload_json FROM events WHERE name='staff.anonymized' AND json_extract(payload_json,'$.staffId')=?1",id).all<{id:string;payload_json:string}>()).results;

it('rejects active staff, non-owner and unknown reason; drafts no longer block erasure (coordinator relay 3:21 PM, decision 10)',async()=>{
  const active=await member(true),inactive=await member(),draft=await createStaffPayroll(pctx(admin),payroll(inactive));
  const before=await Promise.all([state(active),state(inactive),financial(),rows('audit_log'),rows('events')]);
  await expect(erase(active)).rejects.toMatchObject({code:'conflict'});
  await expect(anonymizeStaff(ctx(admin),inactive,reason)).rejects.toMatchObject({code:'forbidden'});
  await expect(anonymizeStaff(ctx(owner),inactive,{reason:'Fake free text'})).rejects.toMatchObject({code:'validation'});
  for(const [role,id,status] of [['admin',inactive,403],['owner',active,409]] as const){
    const r=await call(rt,'POST','/api/billing/staff-members/'+id+'/anonymize',{role,body:reason});expect(r.status).toBe(status);
  }
  expect(await Promise.all([state(active),state(inactive),financial(),rows('audit_log'),rows('events')])).toEqual(before);
  // بند 10: الرصيد المفتوح بس هو اللي بيمنع — المسودة لأ. الإخفاء بينجح والمسودة بتفضل قابلة للإلغاء بس.
  await erase(inactive);
  expect(await state(inactive)).toMatchObject({anonymized_at:mar.toISOString()});
  expect(await stmt("SELECT status FROM staff_payroll_state WHERE staff_member_id=?1",inactive).first()).toEqual({status:'draft'});
  await expect(createStaffPayroll(pctx(admin),payroll(inactive))).rejects.toMatchObject({code:'conflict'});
  await expect(reviseStaffPayroll(pctx(admin),{payroll_id:draft.payroll_id,expected_version:1,payroll:{...payroll(inactive).payroll,amount:1100}})).rejects.toMatchObject({code:'conflict'});
  await cancelStaffPayroll(pctx(admin),{payroll_id:draft.payroll_id,expected_version:1,reason_code:'correction'});
  expect(await stmt("SELECT status FROM staff_payroll_state WHERE staff_member_id=?1",inactive).first()).toEqual({status:'cancelled'});
},120000);

it('clears unlinked label, masks linked user/teacher names, retains keys and financial facts, and redacts only staff audit',async()=>{
  const t=await teacher(),unlinked=await member(),linked=await member(false,'u_sales'),teacherLink=await member(false,null,t);
  const money=await financial(),userBefore=await stmt("SELECT * FROM users WHERE id='u_sales'").first(),teacherBefore=await stmt('SELECT * FROM teachers WHERE id=?1',t).first();
  await env.DB.batch([auditStatement(env.DB,{entity:'staff_members',entityId:unlinked,action:'legacy',actor:'user:u_owner',userId:'u_owner',requestId:null,at:mar.toISOString(),before:{display_label:label},after:{nested:{display_label:label},version:1}}),
    auditStatement(env.DB,{entity:'staff_members',entityId:linked,action:'legacy',actor:'user:u_owner',userId:'u_owner',requestId:null,at:mar.toISOString(),after:{display_label:'Fake linked historical label'}})]);
  for(const id of [unlinked,linked,teacherLink]){
    const before=await state(id),result=await erase(id);
    expect(result).toMatchObject({id,anonymized_at:mar.toISOString()});
    expect(await state(id)).toMatchObject({id,user_id:before!.user_id,teacher_id:before!.teacher_id,department_code:before!.department_code,active:0,version:2,display_label:id===unlinked?'[REDACTED]':null,anonymized_at:mar.toISOString()});
    const ev=await events(id);expect(ev).toHaveLength(1);expect(JSON.parse(ev[0]!.payload_json)).toEqual({staffId:id,reasonKey:'erasure_request'});
    expect(await dispatchEvent(env,rt,ev[0]!.id,mar)).toBe('done');
    const stable=await Promise.all([state(id),events(id),rows('audit_log')]);expect(await erase(id)).toEqual(result);expect(await Promise.all([state(id),events(id),rows('audit_log')])).toEqual(stable);
  }
  for(const [dept,id] of [['sales',unlinked],['sales',linked],['teachers',teacherLink]])expect((await listStaffMembers(ctx(owner),dept)).find(r=>r.id===id)).toMatchObject({display_label:null,anonymized_at:mar.toISOString()});
  const historical=await stmt("SELECT before_json,after_json,redacted_at FROM audit_log WHERE entity='staff_members' AND entity_id=?1 AND action='legacy'",unlinked).first();
  expect(JSON.parse(String(historical!.before_json))).toEqual({display_label:'[REDACTED]'});
  expect(JSON.parse(String(historical!.after_json))).toEqual({nested:{display_label:'[REDACTED]'},version:1});expect(historical!.redacted_at).not.toBeNull();
  expect(JSON.stringify(await stmt("SELECT after_json FROM audit_log WHERE entity='staff_members' AND entity_id=?1",linked).all())).not.toContain('Fake linked historical label');
  expect(await stmt("SELECT * FROM users WHERE id='u_sales'").first()).toEqual(userBefore);expect(await stmt('SELECT * FROM teachers WHERE id=?1',t).first()).toEqual(teacherBefore);expect(await financial()).toEqual(money);
  for(const sql of ["UPDATE staff_members SET display_label='Fake restored',version=version+1 WHERE id=?1","UPDATE staff_members SET active=1,version=version+1 WHERE id=?1","UPDATE staff_members SET anonymized_at=NULL,version=version+1 WHERE id=?1"])await expect(run(sql,unlinked)).rejects.toThrow();
},120000);

it('a payroll draft racing the erase commit no longer blocks it (decision 10); the draft survives cancellable-only',async()=>{
  const id=await member(),db=competingBatch(async()=>{await createStaffPayroll(pctx(admin),payroll(id));});
  await anonymizeStaff(ctx(owner,db),id,reason);
  expect(await state(id)).toMatchObject({anonymized_at:mar.toISOString()});
  expect(await stmt("SELECT status FROM staff_payroll_state WHERE staff_member_id=?1",id).first()).toEqual({status:'draft'});
},120000);
