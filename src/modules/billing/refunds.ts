// Service-only refund recording. Policy unconfirmed, owner to confirm. Money logic reviewed by ChatGPT only.
import { REFUND_CREDIT_BLOCK } from './credit-block';
import { ApiError } from '../../contracts/api';
import { CURRENCIES,type Currency } from '../../contracts/types';
import { ulid } from '../../shared/ulid';
import { invalid,conflict,isId,sha256 } from './validation';
import { requireScope,type Ctx } from './service';
import { creditLot,stageCreditEntry,stageCorrection,correctionConflict,openDay } from './correction-common';
import { stageJournal } from './ledger-posting';
import { sourceEnabled,stageNewRefundLedger } from './ledger-legacy';

export const REFUND_ENABLE_KEY='finance.refunds_enabled'; // Pilot gate only, NOT a registered config or exposed write API.
export const REFUND_REASON_CODES=['duplicate_payment','service_cancelled','other'] as const;
type Reason=(typeof REFUND_REASON_CODES)[number];
interface Allocation{allocation_id:string;amount:number}
interface ApprovalFacts{payment_id:string;amount:number;currency:Currency;reason_code:Reason;allocations_json:string;idempotency_key_hash:string;requester_actor:string;credit_lot_id:string|null}
interface Approval extends ApprovalFacts{id:string;created_by:string;created_at:string}
interface RefundRow{id:string;approval_id:string;payment_id:string;amount:number;currency:Currency;reason_code:Reason;allocations_json:string;idempotency_key_hash:string;created_by:string;credit_lot_id:string|null}
interface Payment{id:string;family_id:string;currency:Currency;amount:number;account_id:string|null}
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const GATE="SELECT 1 FROM settings WHERE key=?1 AND deleted_at IS NULL AND value_json='true'";
const ACTOR="SELECT 1 FROM users WHERE 'user:'||id=?1 AND active=1 AND deleted_at IS NULL AND role IN ('owner','admin')";
const EXACT_ACTOR=ACTOR+" AND role=?2";
const PAYMENT="SELECT p.id,p.family_id,p.currency,p.amount,p.account_id FROM payments p JOIN families f ON f.id=p.family_id WHERE p.id=?1 AND p.kind='payment' AND p.deleted_at IS NULL AND f.deleted_at IS NULL AND f.merged_into_id IS NULL AND f.anonymized_at IS NULL";
const PAYMENT_GUARD=PAYMENT+" AND p.family_id=?2 AND p.currency=?3 AND p.amount=?4 AND p.account_id IS ?5";
const knownConflict=(e:unknown)=>e instanceof ApiError&&e.code==='conflict'||correctionConflict(e)||/billing_refund_conflict|UNIQUE constraint failed: (refunds|refund_approvals)\./i.test(String(e));
function obj(input:unknown,keys:readonly string[]):Record<string,unknown>{
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!keys.includes(k))||keys.some(k=>!Object.prototype.hasOwnProperty.call(input,k)))return invalid('invalid refund fields','field_unknown');
  return input as Record<string,unknown>;
}
function id(v:unknown):string{if(!isId(v))return invalid('invalid refund reference','field_invalid_format');return v;}
function amount(v:unknown):number{if(typeof v!=='number'||!Number.isSafeInteger(v)||v<=0)return invalid('positive integer minor units required','field_invalid_format','amount');return v;}
async function keyHash(v:unknown):Promise<string>{if(typeof v!=='string'||!UUID.test(v))return invalid('UUID v4 required','field_invalid_format','idempotency_key');return sha256('refund:key:'+v.toLowerCase());}
async function normalizeApproval(input:unknown):Promise<ApprovalFacts>{
  const keys=['payment_id','amount','currency','reason_code','allocations','idempotency_key','requester_user_id'];
  if(input&&typeof input==='object'&&Object.prototype.hasOwnProperty.call(input,'credit_lot_id'))keys.push('credit_lot_id');
  const v=obj(input,keys),credit_lot_id=v.credit_lot_id===undefined||v.credit_lot_id===null?null:id(v.credit_lot_id);
  const payment_id=id(v.payment_id),total=amount(v.amount);
  // QA 5 ديسمبر: كان الفحصين في سطر واحد والرسالة بتقول currency دايمًا، فطلب بعملة سليمة وسبب غير مسموح
  // كان بيبلّغ عن العملة. كل سبب ليه حقله دلوقتي.
  if(!CURRENCIES.includes(v.currency as Currency))return invalid('explicit supported currency required','field_invalid_format','currency');
  if(!REFUND_REASON_CODES.includes(v.reason_code as Reason))return invalid('refund reason not allowed','field_invalid_format','reason_code');
  // User IDs are opaque internal references, not free text. The active-user lookup is mandatory.
  if(typeof v.requester_user_id!=='string'||!v.requester_user_id||v.requester_user_id.length>128)return invalid('requester user required','field_required','requester_user_id');
  if(!Array.isArray(v.allocations)||v.allocations.length<1||v.allocations.length>50)return invalid('expected 1–50 refund allocations','field_invalid_format','allocations');
  const seen=new Set<string>();let remaining=total;
  const allocations=Array.from(v.allocations,(raw:unknown):Allocation=>{
    const a=obj(raw,['allocation_id','amount']),allocation_id=id(a.allocation_id),n=amount(a.amount);
    if(seen.has(allocation_id)||n>remaining)return invalid('refund allocations must equal amount','field_invalid_format','allocations');
    seen.add(allocation_id);remaining-=n;return {allocation_id,amount:n};
  }).sort((a,b)=>a.allocation_id.localeCompare(b.allocation_id));
  if(remaining!==0)return invalid('refund allocations must equal amount','field_invalid_format','allocations');
  return {payment_id,amount:total,currency:v.currency as Currency,reason_code:v.reason_code as Reason,allocations_json:JSON.stringify(allocations),idempotency_key_hash:await keyHash(v.idempotency_key),requester_actor:'user:'+v.requester_user_id,credit_lot_id};
}
async function authorizeRefund(ctx:Ctx){
  requireScope(ctx.auth,'billing.recordPayment');
  const p=ctx.auth.principal;
  if(p.kind!=='user'||(p.role!=='owner'&&p.role!=='admin')||ctx.tx.actor!=='user:'+p.userId)throw new ApiError('forbidden','refund requires human administration','not_permitted');
  if(ctx.tx.pending!==0)return conflict('refund requires a fresh transaction','invalid_state');
  if(!await ctx.db.prepare(EXACT_ACTOR).bind(ctx.tx.actor,p.role).first())throw new ApiError('forbidden','refund actor unavailable','not_permitted');
  if(!await ctx.db.prepare(GATE).bind(REFUND_ENABLE_KEY).first())throw new ApiError('forbidden','refunds disabled','refund_feature_disabled');
  return p.role;
}
async function livePayment(ctx:Ctx,paymentId:string,currency:Currency):Promise<Payment>{
  const p=await ctx.db.prepare(PAYMENT).bind(paymentId).first<Payment>();
  if(!p||p.currency!==currency)return conflict('refund payment unavailable or currency mismatch','invalid_state');
  return p;
}
async function actorName(db:D1Database,actor:string){const id=actor.startsWith('user:')?actor.slice(5):actor;
  const r=await db.prepare('SELECT name FROM users WHERE id=?1').bind(id).first<{name:string|null}>();return r?.name??'موظف تاني';}
const approvalByKey=(db:D1Database,key:string)=>db.prepare('SELECT * FROM refund_approvals WHERE idempotency_key_hash=?1').bind(key).first<Approval>();
const approvalById=(db:D1Database,id:string)=>db.prepare('SELECT * FROM refund_approvals WHERE id=?1').bind(id).first<Approval>();
const refundByKey=(db:D1Database,key:string)=>db.prepare('SELECT * FROM refunds WHERE idempotency_key_hash=?1').bind(key).first<RefundRow>();
function sameApproval(a:Approval,v:ApprovalFacts,actor:string){
  if(a.created_by!==actor||a.requester_actor!==v.requester_actor||a.payment_id!==v.payment_id||a.amount!==v.amount||a.currency!==v.currency||a.reason_code!==v.reason_code||a.allocations_json!==v.allocations_json||a.credit_lot_id!==v.credit_lot_id)return conflict('refund approval conflicts with existing records','record_changed');
  return {approval_id:a.id};
}
function guard(ctx:Ctx,role:string,p:Payment,otherActor:string){
  ctx.tx.assert(GATE,[REFUND_ENABLE_KEY]);ctx.tx.assert(EXACT_ACTOR,[ctx.tx.actor,role]);ctx.tx.assert(ACTOR,[otherActor]);
  ctx.tx.assert(PAYMENT_GUARD,[p.id,p.family_id,p.currency,p.amount,p.account_id]);
}
async function requireOther(ctx:Ctx,actor:string){
  if(actor===ctx.tx.actor||!await ctx.db.prepare(ACTOR).bind(actor).first())throw new ApiError('forbidden','distinct active owner/admin required','maker_checker');
}
function auditFacts(v:ApprovalFacts){return {payment_id:v.payment_id,amount:v.amount,currency:v.currency,reason_code:v.reason_code,allocations:JSON.parse(v.allocations_json) as Allocation[],...(v.credit_lot_id===null?{}:{credit_lot_id:v.credit_lot_id})};}
// QA-I32: approvals still pending (unused, uncancelled) reserve their lot, excluding the approval being executed.
const PENDING_LOT="SELECT COALESCE(SUM(a.amount),0) AS s FROM refund_approvals a WHERE a.credit_lot_id=?1 AND a.id<>?2 AND NOT EXISTS(SELECT 1 FROM refunds r WHERE r.approval_id=a.id) AND NOT EXISTS(SELECT 1 FROM refund_approval_cancellations c WHERE c.approval_id=a.id)";
async function checkCreditRefund(ctx:Ctx,v:ApprovalFacts,p:Payment,excludeApprovalId=''){
  if(v.credit_lot_id===null)return;
  const l=await creditLot(ctx.db,v.credit_lot_id),a=JSON.parse(v.allocations_json) as Allocation[];
  const reserved=(await ctx.db.prepare(PENDING_LOT).bind(v.credit_lot_id,excludeApprovalId).first<{s:number}>())?.s??0;
  // خمس حالات مختلفة في شرط واحد: كل واحدة ليها سببها عشان الموظف ميعملش تصرف غلط.
  if(!l||l.family_id!==p.family_id)return conflict('refund credit unavailable','refund_credit_unavailable');
  if(l.currency!==p.currency)return conflict('refund credit currency mismatch','field_invalid_format');
  if(l.source_type!=='credit_note'&&l.source_type!=='payment_reversal')return conflict('refund credit type unavailable','refund_credit_unavailable');
  if(a.length!==1)return conflict('refund credit needs exactly one allocation','field_invalid_format');
  // ملاحظة باحث أودو: رصيد تالف (مش رقم صحيح) كان بيقرأ للموظف «الرصيد مش كافي» — السببين اتفصلوا
  if(!Number.isSafeInteger(l.balance))return conflict('refund credit unavailable','refund_credit_unavailable');
  if(l.balance-reserved<v.amount)return conflict('refund credit unavailable','insufficient_balance');
  if(l.source_type==='payment_reversal'){
    // credit left by a to_credit reversal of this same payment (voided paid invoice): the allocation must be one that reversal released
    const rq="SELECT 1 FROM payment_reversals r JOIN payment_reversal_receipts s ON s.id=r.id JOIN payment_allocation_reversals x ON x.reversal_id=r.id WHERE r.id=?1 AND r.payment_id=?2 AND r.mode='to_credit' AND x.allocation_id=?3";
    if(!await ctx.db.prepare(rq).bind(l.source_id,p.id,a[0]!.allocation_id).first())return conflict('refund credit does not match allocation','refund_credit_unavailable');
    ctx.tx.assert(rq,[l.source_id,p.id,a[0]!.allocation_id]);
  }else{
    const q="SELECT 1 FROM credit_notes n JOIN payment_allocations a ON a.invoice_id=n.invoice_id WHERE n.id=?1 AND a.id=?2 AND a.payment_id=?3 AND a.deleted_at IS NULL";
    if(!await ctx.db.prepare(q).bind(l.source_id,a[0]!.allocation_id,p.id).first())return conflict('refund credit does not match allocation','refund_credit_unavailable');
    ctx.tx.assert(q,[l.source_id,a[0]!.allocation_id,p.id]);
  }
  ctx.tx.assert("SELECT 1 FROM credit_balance_lots l WHERE l.id=?1 AND l.family_id=?2 AND l.currency=?3 AND l.balance-COALESCE((SELECT SUM(a.amount) FROM refund_approvals a WHERE a.credit_lot_id=l.id AND a.id<>?5 AND NOT EXISTS(SELECT 1 FROM refunds r WHERE r.approval_id=a.id) AND NOT EXISTS(SELECT 1 FROM refund_approval_cancellations c WHERE c.approval_id=a.id)),0)>=?4",[l.id,p.family_id,p.currency,v.amount,excludeApprovalId]);
}
// QA-I15: the 0029/0037/0038 insert guards reject these cases with one opaque trigger error; name the cause before writing.
const BLOCKERS:[string,string][]=[
  ["SELECT 1 FROM payment_reversals WHERE payment_id=?1",'refund blocked: payment already reversed'],
  ["SELECT 1 FROM payments p WHERE p.id=?1 AND p.amount<>COALESCE((SELECT SUM(a.amount) FROM payment_allocations a WHERE a.payment_id=p.id AND a.deleted_at IS NULL),0)",'refund blocked: payment not fully allocated'],
  ["SELECT 1 FROM payments p JOIN payments l ON l.kind='refund' AND l.family_id=p.family_id WHERE p.id=?1",'refund blocked: family has a legacy refund record'],
];
const CREDIT_ALLOC="SELECT 1 FROM json_each(?1) j JOIN payment_allocations a ON a.id=json_extract(j.value,'$.allocation_id') WHERE a.deleted_at IS NULL AND (EXISTS(SELECT 1 FROM credit_notes n JOIN credit_note_history h ON h.note_id=n.id WHERE n.invoice_id=a.invoice_id AND h.status='confirmed') OR EXISTS(SELECT 1 FROM credit_applications c WHERE c.invoice_id=a.invoice_id))";
const MANAGED="SELECT 1 FROM json_each(?1) j JOIN payment_allocations a ON a.id=json_extract(j.value,'$.allocation_id') JOIN invoice_draft_history h ON h.invoice_id=a.invoice_id AND h.status='confirmed'";
// دوت round62 بند 1 (رِلي المنسق 4:34:10 م): الغطاء على مستوى التخصيص — المسجل منه (غير الملغي) + المعلّق في موافقات تانية. الحارسان billing_refund_approval_guard/billing_refund_insert_guard (0135) هما القفل، وده تسمية السبب قبل الخطأ العام (نمط QA-I15) + assert وقت الاعتماد.
const ALLOCATION_COVER="SELECT 1 FROM json_each(?1) j JOIN payment_allocations a ON a.id=json_extract(j.value,'$.allocation_id') WHERE a.payment_id=?2 AND a.deleted_at IS NULL AND json_extract(j.value,'$.amount')>a.amount-COALESCE((SELECT SUM(json_extract(x.value,'$.amount')) FROM refunds r,json_each(r.allocations_json) x WHERE r.payment_id=?2 AND json_extract(x.value,'$.allocation_id')=a.id AND (NOT EXISTS(SELECT 1 FROM refund_cancellation_receipts rc WHERE rc.refund_id=r.id) OR (r.credit_lot_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM credit_lot_restores rz WHERE rz.refund_id=r.id)))),0)-COALESCE((SELECT SUM(json_extract(x.value,'$.amount')) FROM refund_approvals pa,json_each(pa.allocations_json) x WHERE pa.payment_id=?2 AND json_extract(x.value,'$.allocation_id')=a.id AND NOT EXISTS(SELECT 1 FROM refunds rr WHERE rr.approval_id=pa.id) AND NOT EXISTS(SELECT 1 FROM refund_approval_cancellations pc WHERE pc.approval_id=pa.id)),0)";
async function checkAllocationCover(ctx:Ctx,v:ApprovalFacts){
  if(await ctx.db.prepare(ALLOCATION_COVER).bind(v.allocations_json,v.payment_id).first())return conflict('refund allocation already reserved','duplicate_record');
  ctx.tx.assert('SELECT 1 WHERE NOT EXISTS('+ALLOCATION_COVER+')',[v.allocations_json,v.payment_id]);
}
async function refundBlocker(ctx:Ctx,v:ApprovalFacts){
  const reversalLot=v.credit_lot_id!==null&&!!await ctx.db.prepare("SELECT 1 FROM credit_ledger WHERE id=?1 AND source_type='payment_reversal'").bind(v.credit_lot_id).first();
  for(const [sql,message] of BLOCKERS)if(!(reversalLot&&message==='refund blocked: payment already reversed')&&await ctx.db.prepare(sql).bind(v.payment_id).first())return conflict(message,message==='refund blocked: payment not fully allocated'?'payment_already_allocated':'invalid_state');
  // Policy (ACCOUNTING-RUNBOOK credit note line): a confirmed (ledger-managed) invoice is refunded only from its credit-note credit lot.
  // الردّ من رصيد الإشعار الدائن نفسه هو المسار المعتمد (الحسابات بتقفل الإشعار بالرصيد)، فالحارس على الردّ النقدي بس.
  if(v.credit_lot_id===null&&await ctx.db.prepare(CREDIT_ALLOC).bind(v.allocations_json).first())return conflict(REFUND_CREDIT_BLOCK,'refund_needs_credit_note');
  if(v.credit_lot_id===null&&await ctx.db.prepare(MANAGED).bind(v.allocations_json).first())return conflict('refund blocked: confirmed invoice needs a credit note first','refund_needs_credit_note');
}
/** Approver authorizes exact refund facts for a distinct, mandatory requester. Approval never reserves a balance.
 * Only that requester can execute using the same UUID; consumed approvals stay immutable.
 */
export async function createRefundApproval(ctx:Ctx,input:unknown):Promise<{approval_id:string}>{
  const role=await authorizeRefund(ctx),v=await normalizeApproval(input);await requireOther(ctx,v.requester_actor);
  const p=await livePayment(ctx,v.payment_id,v.currency),existing=await approvalByKey(ctx.db,v.idempotency_key_hash);
  if(existing)return sameApproval(existing,v,ctx.tx.actor);
  await refundBlocker(ctx,v);await checkCreditRefund(ctx,v,p);await checkAllocationCover(ctx,v);guard(ctx,role,p,v.requester_actor);
  const approvalId=ulid(),at=ctx.now.toISOString();
  ctx.tx.run('INSERT INTO refund_approvals(id,payment_id,amount,currency,reason_code,allocations_json,idempotency_key_hash,created_at,created_by,requester_actor,credit_lot_id) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)',
    [approvalId,v.payment_id,v.amount,v.currency,v.reason_code,v.allocations_json,v.idempotency_key_hash,at,ctx.tx.actor,v.requester_actor,v.credit_lot_id],{entity:'refund_approvals',entityId:approvalId,action:'create',after:{...auditFacts(v),requester_actor:v.requester_actor}});
  try{await ctx.tx.commit();}catch(e){
    if(!knownConflict(e))throw e;
    const winner=await approvalByKey(ctx.db,v.idempotency_key_hash);
    if(winner){await authorizeRefund(ctx);await requireOther(ctx,v.requester_actor);await livePayment(ctx,v.payment_id,v.currency);return sameApproval(winner,v,ctx.tx.actor);}
    return conflict('refund approval conflicts with existing records','record_changed');
  }
  return {approval_id:approvalId};
}
function replay(r:RefundRow,a:Approval,actor:string){
  if(r.approval_id!==a.id||r.created_by!==actor||r.payment_id!==a.payment_id||r.amount!==a.amount||r.currency!==a.currency||r.reason_code!==a.reason_code||r.allocations_json!==a.allocations_json||r.credit_lot_id!==a.credit_lot_id)return conflict('refund replay conflicts with existing records','record_changed');
  return {refund_id:r.id};
}
/** M28: cancel an approval no refund has used yet (wrong recorder named, or no longer needed). The approver, the named recorder or an owner may cancel; a reason is required. */
export async function cancelRefundApproval(ctx:Ctx,input:unknown):Promise<{approval_id:string;cancelled:true}>{
  const role=await authorizeRefund(ctx),v=obj(input,['approval_id','reason']),approvalId=id(v.approval_id);
  const reason=typeof v.reason==='string'?v.reason.trim():'';
  if(reason.length<3||reason.length>200)return invalid('cancellation reason required (3 to 200 characters)','field_required','reason');
  const a=await approvalById(ctx.db,approvalId);
  if(!a)return conflict('refund approval unavailable','invalid_state');
  if(role!=='owner'&&a.created_by!==ctx.tx.actor&&a.requester_actor!==ctx.tx.actor)throw new ApiError('forbidden','only the approver, the named recorder or an owner can cancel','not_permitted');
  if(await ctx.db.prepare('SELECT 1 FROM refund_approval_cancellations WHERE approval_id=?1').bind(approvalId).first())return {approval_id:approvalId,cancelled:true};
  if(await ctx.db.prepare('SELECT 1 FROM refunds WHERE approval_id=?1').bind(approvalId).first())return conflict('refund approval already used','duplicate_record');
  ctx.tx.assert('SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM refunds WHERE approval_id=?1)',[approvalId]);
  ctx.tx.run('INSERT INTO refund_approval_cancellations(approval_id,reason,cancelled_by,cancelled_at) VALUES(?1,?2,?3,?4)',[approvalId,reason,ctx.tx.actor,ctx.now.toISOString()],{entity:'refund_approval_cancellations',entityId:approvalId,action:'create',after:{approval_id:approvalId,reason}});
  try{await ctx.tx.commit();}catch(e){if(!knownConflict(e))throw e;return conflict('refund approval already used','duplicate_record');}
  return {approval_id:approvalId,cancelled:true};
}
/** Records an externally completed fictional refund; never transfers funds or changes original financial rows. */
export async function recordRefund(ctx:Ctx,input:unknown):Promise<{refund_id:string}>{
  const role=await authorizeRefund(ctx),v=obj(input,['approval_id','idempotency_key']),approvalId=id(v.approval_id),key=await keyHash(v.idempotency_key);
  const a=await approvalById(ctx.db,approvalId);
  if(!a)return conflict('refund approval unavailable','refund_approval_unavailable');
  // نفس الرسالة المفصّلة بالاسم: الموظف محتاج يعرف مين اعتمد قبل ما يدوّر بنفسه (QA 5 ديسمبر)
  if(a.idempotency_key_hash!==key){const who=await actorName(ctx.db,a.requester_actor);
    return conflict(`الموافقة دي مسجلة باسم «${who}»، والمفتاح اللي بتبعته مش هو مفتاحها. نفّذ المرتجع من نفس شاشة الموافقة اللي ظهرت لـ${who}، أو اطلب منه يعتمد موافقة جديدة بنفس البيانات.`,'refund_approval_unavailable');}
  // QA 5 Dec: الموظف لازم يشوف اسم اللي المفروض ينفّذ — ده اللي بيوقفه فعليًا.
  if(a.requester_actor!==ctx.tx.actor){const who=await actorName(ctx.db,a.requester_actor);
    return conflict(`الموافقة دي مسجلة باسم «${who}». لازم تدخل بحساب ${who} وتنفّذ المرتجع بنفس مفتاح الموافقة. لو ${who} مش متاح، اطلب من اللي اعتمد الموافقة يلغيها ويعتمد واحدة باسم موظف تاني.`,'refund_approval_unavailable');}
  if(await ctx.db.prepare('SELECT 1 FROM refund_approval_cancellations WHERE approval_id=?1').bind(approvalId).first())return conflict('refund approval was cancelled','invalid_state');
  await requireOther(ctx,a.created_by);
  const p=await livePayment(ctx,a.payment_id,a.currency),existing=await refundByKey(ctx.db,key);
  if(existing)return replay(existing,a,ctx.tx.actor);
  await checkCreditRefund(ctx,a,p,a.id);guard(ctx,role,p,a.created_by);
  const refundId=ulid(),at=ctx.now.toISOString(),active=await sourceEnabled(ctx.db,'refund');
  ctx.tx.assert("SELECT 1 FROM financial_source_types WHERE code='refund' AND active=?1",[active?1:0]);
  if(a.credit_lot_id!==null){await stageCorrection(ctx,'refund',refundId,'refund',a.currency,[{role:'family_credit',debit:a.amount,credit:0},{role:'cash',debit:0,credit:a.amount,...(p.account_id?{account_id:p.account_id}:{})}]);stageCreditEntry(ctx,'refund',refundId,a.credit_lot_id,a.currency,-a.amount);}
  else if(active)await stageNewRefundLedger(ctx,refundId,a);
  ctx.tx.run('INSERT INTO refunds(id,approval_id,payment_id,amount,currency,reason_code,allocations_json,idempotency_key_hash,created_at,created_by,credit_lot_id) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)',
    [refundId,a.id,a.payment_id,a.amount,a.currency,a.reason_code,a.allocations_json,key,at,ctx.tx.actor,a.credit_lot_id],{entity:'refunds',entityId:refundId,action:'create',after:{approval_id:a.id,...auditFacts(a)}});
  ctx.tx.emit('payment.refunded',{paymentId:p.id,familyId:p.family_id,amountMinor:a.amount,currency:a.currency});
  try{await ctx.tx.commit();}catch(e){
    if(!knownConflict(e))throw e;
    const winner=await refundByKey(ctx.db,key);
    if(winner){await authorizeRefund(ctx);await requireOther(ctx,a.created_by);await livePayment(ctx,a.payment_id,a.currency);return replay(winner,a,ctx.tx.actor);}
    return conflict('refund conflicts with existing records','record_changed');
  }
  return {refund_id:refundId};
}

/** QA-I18 (رِلي المنسق 3:51:27 م، خطة متقبولة 4:14:31 م): إلغاء مرتجع مسجل — للمالك فقط زي إبطال الفاتورة. قيد عكسي مش مسح، والمرتجع الرصيدي بيرجّع الرصيد المستهلك. إعادة النداء بترجع نفس النتيجة. */
export async function cancelRefund(ctx:Ctx,input:unknown):Promise<{refund_id:string;cancelled:true}>{
  const role=await authorizeRefund(ctx);
  if(role!=='owner')throw new ApiError('forbidden','refund cancellation is owner only','not_permitted');
  const v=obj(input,['refund_id','reason']),refundId=id(v.refund_id);
  const reason=v.reason;if(typeof reason!=='string'||reason.trim().length<3||reason.trim().length>200)return invalid('cancellation reason required (3 to 200 characters)','field_required','reason');
  const r=await ctx.db.prepare('SELECT * FROM refunds WHERE id=?1').bind(refundId).first<RefundRow>();
  if(!r)return conflict('refund unavailable','invalid_state');
  // الإلغاء بيكتمل بإيصال بيربط المالك والقيد العكسي والاسترجاع (حكم دوت رِلي 4:49:33 م): replay نجاح بس مع إيصال، وصف نية لوحده حالة مكسورة مينفعش تتبلع.
  const doneSql="SELECT 1 FROM refund_cancellation_receipts x WHERE x.refund_id=?1 AND (?2 IS NULL OR EXISTS(SELECT 1 FROM credit_lot_restores z WHERE z.refund_id=x.refund_id))";
  if(await ctx.db.prepare(doneSql).bind(refundId,r.credit_lot_id).first())return {refund_id:refundId,cancelled:true};
  if(await ctx.db.prepare('SELECT 1 FROM refund_cancellations WHERE refund_id=?1').bind(refundId).first())return conflict('refund cancellation incomplete','invalid_state');
  // الكاش والرصيدي مع بعض لازم قيد أصلي منشور — ممنوع إلغاء بلا عكس (حالة دوت 4).
  const j=await ctx.db.prepare("SELECT id,currency FROM journal_entries WHERE source_type='refund' AND source_id=?1 AND status='posted' AND reversal_of IS NULL").bind(refundId).first<{id:string;currency:Currency}>();
  if(!j)return conflict('refund journal unavailable','invalid_state');
  const at=ctx.now.toISOString();
  // النية الأول: حارس 0038:221 (بعد استثناء 0133) بيسمح بعكس قيد المرتجع الرصيدي بس أثناء إلغاء معلّق وبنفس فاعل الإلغاء.
  ctx.tx.run('INSERT INTO refund_cancellations(refund_id,reason,cancelled_by,cancelled_at,created_at) VALUES(?1,?2,?3,?4,?4)',
    [refundId,reason.trim(),ctx.tx.actor,at],
    {entity:'refund_cancellations',entityId:refundId,action:'create',after:{refund_id:refundId,reason:reason.trim()}});
  // نفس نمط إبطال المصروف (expense-ledger.ts:106): قيد عكسي بنفس الترانزاكشن، سطوره بتشاور على الأصلية.
  const originals=(await ctx.db.prepare('SELECT id,account_id,category_version_id,currency,debit,credit FROM journal_lines WHERE entry_id=?1 ORDER BY id').bind(j.id).all<{id:string;account_id:string;category_version_id:string|null;currency:Currency;debit:number;credit:number}>()).results;
  const rev=await stageJournal(ctx,{source_type:'journal_reversal',source_id:j.id,posting_kind:'reverse',posting_date:await openDay(ctx),currency:j.currency,reversal_of:j.id,lines:originals.map(l=>({account_id:l.account_id,category_version_id:l.category_version_id,currency:l.currency,debit:l.credit,credit:l.debit,reverses_line_id:l.id}))});
  // الإيصال الأول، وبعده الاسترجاع — حارس الاسترجاع يشترط نية+إيصال بنفس الفاعل فمفيش استرجاع بلا إتمام (دوت round67 رِلي 5:07:38 م).
  ctx.tx.run('INSERT INTO refund_cancellation_receipts(refund_id,journal_id,completed_by,completed_at,created_at,created_by) VALUES(?1,?2,?3,?4,?4,?3)',
    [refundId,rev.journal_id,ctx.tx.actor,at],
    {entity:'refund_cancellation_receipts',entityId:refundId,action:'create',after:{refund_id:refundId,journal_id:rev.journal_id}});
  if(r.credit_lot_id!==null){
    // الاسترجاع صف مستقل في credit_lot_restores (مسار إضافي — credit_ledger ما يتلمسش) والأرصدة والحمايات بتقراه مرتبطًا بالإيصال.
    const restoreId=ulid();
    ctx.tx.run('INSERT INTO credit_lot_restores(id,refund_id,lot_id,amount,currency,created_at,created_by) VALUES(?1,?2,?3,?4,?5,?6,?7)',
      [restoreId,r.id,r.credit_lot_id,r.amount,r.currency,at,ctx.tx.actor],
      {entity:'credit_lot_restores',entityId:restoreId,action:'create',after:{refund_id:r.id,lot_id:r.credit_lot_id,amount:r.amount}});
  }
  try{await ctx.tx.commit();}catch(e){
    if(!(knownConflict(e)||/billing_refund_append_only|refund_cancellation/i.test(String(e))))throw e;
    if(await ctx.db.prepare(doneSql).bind(refundId,r.credit_lot_id).first())return {refund_id:refundId,cancelled:true};
    return conflict('refund cancellation conflicts with existing records','record_changed');
  }
  return {refund_id:refundId,cancelled:true};
}
