// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
import { api, HttpError, RequestError, type Me } from '../../../web/api';
import { canOpenPage, permissionScope } from '../../../web/access';
import { isUlid } from '../../../shared/ulid';
import type { TaskScope, TaskTypeKey } from '../../../contracts/types';
import { TASK_TYPE_LABELS } from '../keys';

export type TaskStatus='open'|'done'|'cancelled';
export interface TaskView {
  id:string; scope:TaskScope; family_id:string|null; teacher_id:string|null; subscription_id:string|null;
  type_key:TaskTypeKey|null; due_at:string; assignee_id:string|null; assignee_name?:string|null; family_name?:string|null; status:TaskStatus; version:number;
}
export interface TaskPage {rows:TaskView[];next_cursor:string|null;total?:number}
export type TaskFilters={status:TaskStatus|'all';scope:TaskScope|'';cursor?:string};
export type TaskChange={kind:'complete'}|{kind:'assign';assignee_id:string}|{kind:'reschedule';due_at:string};
export interface TaskCreate {
  scope:TaskScope; type_key:'next_step'|'followup'; family_id:string|null; teacher_id:string|null;
  assignee_id:string; due_at:string;
}
export interface TaskAck {task_id:string}
export const scopeLabels:Record<TaskScope,string>={family:'أسرة',teacher:'مدرس',system:'النظام'};
export const statusLabels:Record<TaskStatus,string>={open:'مفتوحة',done:'مكتملة',cancelled:'ملغي'};
export const canReadTasks=(me:Me)=>canOpenPage(me,'tasks');
export const canWriteTasks=(me:Me)=>canReadTasks(me)&&['owner','admin'].includes(me.user.role)&&permissionScope(me,'tasks.write')==='all';
const denied=()=>new HttpError(403,'forbidden'),invalid=()=>new HttpError(400,'validation'),malformed=()=>new RequestError();
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const ref=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const nullableRef=(v:unknown):v is string|null=>v===null||ref(v);
const assigneeRef=(v:unknown):v is string|null=>nullableRef(v)||v==='role:admin'||v==='role:coordinator';
export const validAssignee=ref;
export const validInstant=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v&&v>='1001-01-01'&&v<='9998-12-31T23:59:59.999Z';
const knownType=(v:unknown):v is TaskTypeKey=>typeof v==='string'&&Object.hasOwn(TASK_TYPE_LABELS,v);
const knownScope=(v:unknown):v is TaskScope=>typeof v==='string'&&Object.hasOwn(scopeLabels,v);
const knownStatus=(v:unknown):v is TaskStatus=>typeof v==='string'&&Object.hasOwn(statusLabels,v);
const validVersion=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1;
const validKey=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);

function parseTask(v:unknown):TaskView{
  if(!record(v)||!isUlid(v.id)||!knownScope(v.scope)||!knownStatus(v.status)||!nullableRef(v.family_id)||!nullableRef(v.teacher_id)||!nullableRef(v.subscription_id)||!assigneeRef(v.assignee_id)||!validInstant(v.due_at)||!validVersion(v.version)||!(v.type_key===null||knownType(v.type_key)))throw malformed();
  if((v.scope==='family'&&!v.family_id)||(v.scope==='teacher'&&!v.teacher_id)||(v.scope==='system'&&(v.family_id!==null||v.teacher_id!==null||v.subscription_id!==null)))throw malformed();
  return {id:v.id,scope:v.scope,family_id:v.family_id,teacher_id:v.teacher_id,subscription_id:v.subscription_id,type_key:v.type_key,due_at:v.due_at,assignee_id:v.assignee_id,...(typeof v.assignee_name==='string'&&v.assignee_name?{assignee_name:v.assignee_name}:{}),...(typeof v.family_name==='string'&&v.family_name?{family_name:v.family_name}:{}),status:v.status,version:v.version};
}
function visible(me:Me,row:TaskView):boolean{
  if(!canReadTasks(me))return false;
  if(me.user.role==='sales')return row.scope==='family'&&row.assignee_id===me.user.id;
  if(me.user.role==='coordinator')return row.scope==='family'||row.scope==='teacher';
  return me.user.role==='owner'||me.user.role==='admin';
}
export const taskLabel=(row:TaskView)=>knownType(row.type_key)?TASK_TYPE_LABELS[row.type_key]:'مهمة مش مصنفة';
export function canChangeTask(me:Me,row:TaskView):boolean{
  return canWriteTasks(me)&&visible(me,row)&&row.status==='open'&&isUlid(row.id)&&validVersion(row.version)&&knownType(row.type_key);
}
export function validCreate(v:TaskCreate):boolean{
  return knownScope(v.scope)&&(v.type_key==='next_step'||(v.type_key==='followup'&&v.scope==='family'))&&
    (v.scope==='family'?isUlid(v.family_id):v.family_id===null)&&
    (v.scope==='teacher'?isUlid(v.teacher_id):v.teacher_id===null)&&validAssignee(v.assignee_id)&&validInstant(v.due_at);
}
export async function listTasks(me:Me,filters:TaskFilters,signal:AbortSignal):Promise<TaskPage>{
  if(!canReadTasks(me))throw denied();
  if(!(filters.status==='all'||knownStatus(filters.status))||(filters.scope!==''&&!knownScope(filters.scope)))throw invalid();
  const q=new URLSearchParams({status:filters.status,limit:'30'});
  if(filters.scope)q.set('scope',filters.scope);
  if(filters.cursor)q.set('cursor',filters.cursor);
  const data=await api<unknown>('GET','/tasks?'+q,undefined,signal);
  if(!record(data)||!Array.isArray(data.rows)||!(data.next_cursor===null||typeof data.next_cursor==='string'))throw malformed();
  if(data.next_cursor!==null){
    const [due,id,...rest]=data.next_cursor.split('|');
    if(rest.length||!validInstant(due)||!isUlid(id))throw malformed();
  }
  const rows=data.rows.map(parseTask);
  if(new Set(rows.map(r=>r.id)).size!==rows.length)throw malformed();
  return {rows:rows.filter(r=>visible(me,r)),next_cursor:data.next_cursor,total:Number.isSafeInteger(data.total)&&(data.total as number)>=rows.length?data.total as number:undefined};
}
export async function getTask(me:Me,id:string,signal:AbortSignal):Promise<TaskView>{
  if(!canReadTasks(me))throw denied();
  if(!isUlid(id))throw invalid();
  const data=await api<unknown>('GET','/tasks/'+encodeURIComponent(id),undefined,signal);
  if(!record(data))throw malformed();
  const row=parseTask(data.task);
  if(row.id!==id||!visible(me,row))throw new HttpError(404,'not_found');
  return row;
}
function parseAck(data:unknown,expected?:string):TaskAck{
  if(!record(data)||!isUlid(data.task_id)||(expected!==undefined&&data.task_id!==expected))throw malformed();
  return {task_id:data.task_id};
}
export async function createTask(me:Me,input:TaskCreate,key:string,signal:AbortSignal):Promise<TaskAck>{
  if(!canWriteTasks(me))throw denied();
  if(!validCreate(input)||!validKey(key))throw invalid();
  const {scope,type_key,family_id,teacher_id,assignee_id,due_at}=input;
  return parseAck(await api<unknown>('POST','/tasks',{idempotency_key:key,scope,type_key,family_id,teacher_id,assignee_id,due_at},signal));
}
export async function changeTask(me:Me,row:TaskView,change:TaskChange,key:string,signal:AbortSignal):Promise<TaskAck>{
  if(!canChangeTask(me,row))throw denied();
  if(!validKey(key))throw invalid();
  const base={idempotency_key:key,expected_version:row.version};
  let body:Record<string,unknown>=base;
  if(change.kind==='assign'){
    if(!validAssignee(change.assignee_id)||change.assignee_id===row.assignee_id)throw invalid();
    body={...base,assignee_id:change.assignee_id};
  }else if(change.kind==='reschedule'){
    if(!validInstant(change.due_at)||change.due_at===row.due_at)throw invalid();
    body={...base,due_at:change.due_at};
  }else if(change.kind!=='complete')throw invalid();
  return parseAck(await api<unknown>('POST','/tasks/'+encodeURIComponent(row.id)+'/'+change.kind,body,signal),row.id);
}
