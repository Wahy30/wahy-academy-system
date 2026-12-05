// M25 (master plan): owner-only read of the existing audit log for ledger source switches, month lock/reopen and account catalog changes.
import { ApiError } from '../../contracts/api';
import { scopeFor } from '../../contracts/permissions';
import type { Ctx } from './service';
import { fields,ledgerAuth } from './ledger-common';
import { invalid } from './validation';
// أحداث الفاتورة (رِلي المنسق 7:13 م): void/return_to_draft/reissue — بتتبع رؤية الفاتورة نفسها مش بوابة المالك (قرار المنسق، أحمد يقدر يعكسه).
// invoice_drafts اتشالت من السجل خالص (رِلي المنسق 7:23 م): سطر reissue بيقول إن المسودة البديلة اتعملت وبأي مرجع، وسطر إنشاء المسودة مكرر. وأحداث update/merge على الفواتير محاسبة داخلية بتتخفى من الشاشة دي (مش بتمسح من الجدول).
// P10 (QA 5 ديسمبر): أحداث المسودات (حفظ/إلغاء/استبدال) بقت جزء من السجل، مش مخفية.
// P10-تكملة (QA المرحلة 2، 5 ديسمبر): الدفعات وتخصيصها وتطبيق الرصيد كانت مش ظاهرة في السجل خالص — الكيانات بقت مسموحة.
const ENTITIES=['financial_source_types','period_lock_actions','ledger_accounts','invoices','invoice_notes','invoice_drafts','invoice_draft_history','payments','payment_allocations','credit_applications','credit_notes','credit_note_history'] as const;
const ENTITY_SET=new Set<string>(ENTITIES);
interface Row{id:string;at:string;actor:string;actor_name:string|null;entity:string;action:string;source_code:string|null;account_code:string|null;invoice_ref:string|null;before_json:string|null;after_json:string|null;reason:string|null}
const parse=(t:string|null)=>{if(t===null)return null;try{const v=JSON.parse(t);return v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null;}catch{return null;}};
/** Newest first. The cursor is the last row's "<at>|<id>"; rows are never changed or hidden — one fold: a replacement draft's create row is told by the reissue line itself (رِلي المنسق 7:22 م), so it is not repeated. */
export async function readLedgerAudit(ctx:Ctx,input:unknown){
  await ledgerAuth(ctx,true);const v=fields(input,['limit','after','entity','entity_id']),limit=v.limit,after=v.after,entity=v.entity,entityId=v.entity_id;
  // فلتر الكيان (قرار أحمد 1:40 ص): نفس المسار بيرجع أحداث فاتورة واحدة لشاتر صفحة الفاتورة، مفيش مسار جديد.
  let filter:Filter|null=null;
  if(entity!==null||entityId!==null){
    if(typeof entity!=='string'||typeof entityId!=='string'||!ENTITY_SET.has(entity)||entityId.length>64||!/^[A-Za-z0-9_\-]+$/.test(entityId))return invalid('invalid audit entity filter');
    filter={entity,entityId};
  }
  return auditPage(ctx,limit,after,filter,false);
}
/** أحداث فاتورة واحدة لشاتر صفحة الفاتورة: صلاحية قراءة القيد المستقلة (billing.readLedger) — المالك أو أدمن مستوفي بوابة الحسابات. */
export async function readInvoiceActivity(ctx:Ctx,invoiceId:string,limit=30){
  const p=ctx.auth.principal;
  // قرار 5 ديسمبر 2026 (فحص QA للمحاسب): البوابة على الصلاحية مش على اسم الدور — المحاسب عنده billing.readLedger بس كان بياخد 403 على سجل الفاتورة.
  if(p.kind!=='user'||scopeFor(p.role,'billing.readLedger')!=='all')throw new ApiError('forbidden','ledger read requires billing.readLedger');
  return invoiceActivityPage(ctx,limit,invoiceId);
}
/** سجل الفاتورة الشامل (QA المرحلة 2، 5 ديسمبر): أحداث الفاتورة نفسها + الدفعات وتخصيصاتها وتطبيقات الرصيد والإشعارات الدائن المرتبطة بيها. */
async function invoiceActivityPage(ctx:Ctx,limit:number,invoiceId:string){
  // أداء (QA 5 ديسمبر): الاستعلام القديم كان بيعمل json_extract جوه subquery على كل صف. بنجيب معرّفات الدفعات
  // في استعلام صغير على كيان التخصيصات بس، وبعدها استعلام واحد نهائي بمعرّفات جاهزة.
  const payIds=(await ctx.db.prepare("SELECT DISTINCT json_extract(after_json,'$.payment_id') AS pid FROM audit_log WHERE entity='payment_allocations' AND json_extract(after_json,'$.invoice_id')=?1").bind(invoiceId).all<{pid:string|null}>()).results.map(r=>r.pid).filter((v):v is string=>!!v);
  const r=await ctx.db.prepare(`SELECT a.id,a.at,a.actor,u.name AS actor_name,a.entity,a.action,s.code AS source_code,l.code AS account_code,i.reference AS invoice_ref,a.before_json,a.after_json,a.reason
   FROM audit_log a LEFT JOIN users u ON a.actor LIKE 'user:%' AND u.id=substr(a.actor,6)
   LEFT JOIN financial_source_types s ON a.entity='financial_source_types' AND s.id=a.entity_id LEFT JOIN ledger_accounts l ON a.entity='ledger_accounts' AND l.id=a.entity_id
   LEFT JOIN invoices i ON a.entity='invoices' AND i.id=a.entity_id
   WHERE (
     (a.entity='invoices' AND a.entity_id=?1 AND a.action NOT IN ('update','merge'))
     OR (a.entity='payment_allocations' AND json_extract(a.after_json,'$.invoice_id')=?1)
     OR (a.entity='payments' AND a.entity_id IN (SELECT value FROM json_each(?3)))
     OR (a.entity='credit_applications' AND json_extract(a.after_json,'$.invoice_id')=?1)
     OR (a.entity='credit_notes' AND json_extract(a.after_json,'$.invoice_id')=?1 AND a.action<>'update')
     OR (a.entity='credit_note_history' AND a.action<>'draft' AND a.entity_id IN (SELECT h.id FROM credit_note_history h JOIN credit_notes n ON n.id=h.note_id WHERE n.invoice_id=?1))
   ) ORDER BY a.at DESC,a.id DESC LIMIT ?2`).bind(invoiceId,limit,JSON.stringify(payIds)).all<Row>();
  return {events:r.results.map(x=>({id:x.id,at:x.at,actor:x.actor,actor_name:x.actor_name,entity:x.entity,action:x.action,source_code:x.source_code,account_code:x.account_code,reference:x.invoice_ref,before:safeValues(parse(x.before_json)),after:safeValues(parse(x.after_json)),reason:x.reason})),next_cursor:null};
}
interface Filter{entity:string;entityId:string}
async function auditPage(ctx:Ctx,limit:unknown,after:unknown,filter:Filter|null,restrict:boolean){
  if(typeof limit!=='number'||!Number.isSafeInteger(limit)||limit<1||limit>100)return invalid('invalid audit limit');
  let at:string|null=null,id:string|null=null;
  if(after!==null){if(typeof after!=='string'||after.length>80||!/^[0-9TZ:.\-]+\|[A-Za-z0-9_\-]+$/.test(after))return invalid('invalid audit cursor');[at,id]=after.split('|') as [string,string];}
  const binds:unknown[]=[at,id,limit+1,...ENTITIES];
  let extra='';
  if(filter){binds.push(filter.entity,filter.entityId);extra=` AND a.entity=?${binds.length-1} AND a.entity_id=?${binds.length}`;}
  const r=await ctx.db.prepare(`SELECT a.id,a.at,a.actor,u.name AS actor_name,a.entity,a.action,s.code AS source_code,l.code AS account_code,i.reference AS invoice_ref,a.before_json,a.after_json,a.reason
   FROM audit_log a LEFT JOIN users u ON a.actor LIKE 'user:%' AND u.id=substr(a.actor,6)
   LEFT JOIN financial_source_types s ON a.entity='financial_source_types' AND s.id=a.entity_id LEFT JOIN ledger_accounts l ON a.entity='ledger_accounts' AND l.id=a.entity_id
   LEFT JOIN invoices i ON a.entity='invoices' AND i.id=a.entity_id
   WHERE a.entity IN (${ENTITIES.map((_,i)=>'?'+(i+4)).join(',')}) AND (?1 IS NULL OR a.at<?1 OR (a.at=?1 AND a.id<?2))${extra}
   AND NOT (a.entity='invoices' AND a.action IN ('update','merge'))
   AND NOT (a.entity='invoice_draft_history' AND a.action='draft')
   AND NOT (a.entity='credit_notes' AND a.action='update')
   AND NOT (a.entity='credit_note_history' AND a.action='draft')
   ORDER BY a.at DESC,a.id DESC LIMIT ?3`).bind(...binds).all<Row>();
  return {events:r.results.slice(0,limit).map(x=>({id:x.id,at:x.at,actor:x.actor,actor_name:x.actor_name,entity:x.entity,action:x.action,source_code:x.source_code,account_code:x.account_code,reference:x.invoice_ref,before:(restrict?safeValues(parse(x.before_json)):parse(x.before_json)),after:(restrict?safeValues(parse(x.after_json)):parse(x.after_json)),reason:x.reason})),next_cursor:r.results.length>limit?r.results[limit-1]!.at+'|'+r.results[limit-1]!.id:null};
}
// الحقول شديدة الحساسية: بتتشال بالكامل من الرد لغير المخوّل (مفيش قيمة حديثة ولا قديمة)، والقيم المسموحة بس هي اللي بتخرج.
// QA 5 ديسمبر: السبب المكتوب بيد الموظف وقت الإرجاع لمسودة (reason_text) لازم يوصل للسجل — من غيره السطر كان بيقول «سبب تاني» بدل السبب الحقيقي.
const SAFE_KEYS=new Set(['status','reference','total','amount','currency','reason_code','reason_text','returned_as_credit','debt_reduction','credit_amount']);
function safeValues(v:Record<string,unknown>|null){if(v===null)return null;const out:Record<string,unknown>={};for(const [k,x] of Object.entries(v))if(SAFE_KEYS.has(k))out[k]=x;return out;}
