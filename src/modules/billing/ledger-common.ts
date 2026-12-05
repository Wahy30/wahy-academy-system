// Phase A pilot: service-only, unconfirmed, owner to confirm. Reviewed by ChatGPT only.
import { ApiError } from '../../contracts/api';
import { isIsoDate } from '../../shared/time';
import { invalid,conflict,isId } from './validation';
// عقد جسم الخطأ (4 Dec): message = نص القاموس الواحد، والسبب والحقل هما اللي بيسمّوا الخانة في الواجهة
// (reasonText(reason, field) في src/web/error-text.ts).
import { REASON_TEXT } from '../../shared/reason-text';
import { requireScope,type Ctx } from './service';

export const ledgerConflict=(e:unknown)=>e instanceof ApiError&&e.code==='conflict'||/ledger_(duplicate|immutable|mapping_conflict|post_conflict|line_conflict|finalize_conflict|unposted)|UNIQUE constraint failed: (journal_|ledger_|financial_|period_locks)/i.test(String(e));
export function fields(input:unknown,keys:readonly string[]):Record<string,unknown>{
  if(!input||typeof input!=='object'||Array.isArray(input))return invalid(REASON_TEXT.field_required,'field_required');
  const unknown=Object.keys(input).find(k=>!keys.includes(k));
  if(unknown)return invalid(REASON_TEXT.field_unknown,'field_unknown');
  const missing=keys.find(k=>!Object.prototype.hasOwnProperty.call(input,k));
  if(missing)return invalid(REASON_TEXT.field_required,'field_required',missing);
  return input as Record<string,unknown>;
}
export function code(v:unknown):string{if(typeof v!=='string'||!/^[a-z0-9_]{1,64}$/.test(v))return invalid(REASON_TEXT.field_invalid_format,'field_invalid_format','code');return v;}
export function ref(v:unknown):string{if(typeof v!=='string'||!(isId(v)||/^(la|fc|fv|fs)_[a-z0-9_]{1,100}$/.test(v)))return invalid(REASON_TEXT.field_invalid_format,'field_invalid_format','reference');return v;}
export function sourceId(v:unknown):string{if(!isId(v))return invalid(REASON_TEXT.field_invalid_format,'field_invalid_format','source_id');return v;}
// QA 5 ديسمبر (المحاسب): خانة «رقم الدفعة» في شاشة الخزينة بتتعرض فيها الرقم المقروء PAY/YYYY/NNNNN،
// ومسارين كانوا بيقبلوا الـULID الداخلي بس فبيرفضوا الرقم الظاهر بـ«invalid source reference».
// بقى الاتنين مقبولين، زي خانة عكس الدفعة في التصحيحات.
const PAY_REF=/^(PAY|RPAY)\/\d{4}\/\d{5}$/;
export async function paymentIdFrom(ctx:Ctx,v:unknown,field='payment_id'):Promise<string>{
  if(isId(v))return v;
  if(typeof v==='string'&&PAY_REF.test(v.trim())){
    const hit=await ctx.db.prepare('SELECT id FROM payments WHERE reference=?1 AND deleted_at IS NULL').bind(v.trim()).first<{id:string}>();
    if(hit)return hit.id;
    return invalid(REASON_TEXT.payment_not_found,'payment_not_found',field);
  }
  return invalid(REASON_TEXT.field_invalid_format,'field_invalid_format',field);
}
export function date(v:unknown):string{
  // الصيغة واليوم حاجة واحدة عند isIsoDate، بس الرسالة لازم تفرق: «صيغة غلط» ≠ «اليوم مش موجود» (QA 5 ديسمبر).
  if(!isIsoDate(v)){
    if(typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v))
      return invalid(REASON_TEXT.posting_date_invalid,'posting_date_invalid','posting_date');
    return invalid(REASON_TEXT.field_invalid_format,'field_invalid_format','posting_date');
  }
  return v;
}
export function label(v:unknown):string{if(typeof v!=='string'||v.trim()!==v||v.length<1||v.length>120||/[\x00-\x1f\x7f]/.test(v))return invalid(REASON_TEXT.field_invalid_format,'field_invalid_format','label');return v;}
export function flag(v:unknown):number{if(typeof v!=='boolean')return invalid(REASON_TEXT.field_required,'field_required','active');return v?1:0;}
// الدور الفعلي من role_key (المحاسب): القراءة على العمود القديم كانت بترفض المحاسب بـ403 not_permitted.
const ACTOR="SELECT 1 FROM users WHERE id=?1 AND COALESCE(role_key, role)=?2 AND active=1 AND deleted_at IS NULL";
export async function ledgerAuth(ctx:Ctx,ownerOnly=false,allowStaged=false,anyRole=false){
  requireScope(ctx.auth,'billing.recordPayment');
  const p=ctx.auth.principal;
  // QA المحاسب 5 ديسمبر: قراءة حالة الشهر والعدّادات مسموحة لأي دور عنده الصلاحيات (المحاسب)، والكتابة (إقفال/فتح) بتفضل بنفس الشروط القديمة.
  if(p.kind!=='user'||(anyRole?false:(p.role!=='owner'&&(ownerOnly||p.role!=='admin')))||ctx.tx.actor!=='user:'+p.userId)throw new ApiError('forbidden','ledger administration required','not_permitted');
  if(!allowStaged&&ctx.tx.pending!==0)return conflict('fresh ledger transaction required','invalid_state');
  const args=[p.userId,p.role];
  if(!await ctx.db.prepare(ACTOR).bind(...args).first())throw new ApiError('forbidden','ledger actor unavailable','not_permitted');
  return args;
}
// قرار 5 ديسمبر 2026، تصويت 4-0 (شات جي بي تي، جيميناي، كودكس، دوت): قراءة إدارة الدفتر (دليل الحسابات وأسعار الصرف) للمالك والمحاسب؛
// الكتابة والإعدادات بتفضل على Gate L (المالك بس). anyRole بيتخطى شرط اسم الدور، والبوابة اللي فوق هي اللي بتحدد الأدوار.
export async function ledgerReadAuth(ctx:Ctx,allowStaged=false){return ledgerAuth(ctx,false,allowStaged,true);}
export function guardActor(ctx:Ctx,args:string[]){ctx.tx.assert(ACTOR,args);}
// decided by Ahmed's delegation (1:13 AM) with ChatGPT/engineer agreement; owners have NOT seen it
const SOLE_OWNER="SELECT 1 FROM users WHERE id=?1 AND role='owner' AND active=1 AND deleted_at IS NULL AND (SELECT COUNT(*) FROM users WHERE role='owner' AND active=1 AND deleted_at IS NULL)=1";
// Ahmed has NOT confirmed the sole-owner self-approval exception as a rule; keep it OFF.
// The maker/checker database triggers (0107, 0109) have no exception path either - enabling this needs new migrations.
export const SOLE_OWNER_SELF_APPROVAL=false;
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// D8 extends the original creator-only comparison (base ledger-common.ts:31–32); sole-owner exception unchanged.
export type ConfirmerScope='payroll';
export async function guardDistinctConfirmer(ctx:Ctx,createdBy:string,lastEditor:string,scope?:ConfirmerScope):Promise<boolean>{
  if(createdBy!==ctx.tx.actor&&lastEditor!==ctx.tx.actor)return false;
  // كودكس (رِلي المنسق 3:59:22 م): الاستثناء يتقرأ جوه الدالة نفسها مش عند المتصلين.
  // قرار المنسق 4:17:01 م (بتفويض أحمد): استثناء المالك الوحيد شغال في نطاق المرتبات بس — المرتبة دورة شهرية متكررة وصاحب الأكاديمية لازم يقدر يقفلها لوحده. إشعارات الدائن فلوس بترجع لولي أمر ولازم maker-checker؛ المصروفات وعكس الدفعات عندهم الفحص عند المتصل وبتريجرات القاعدة. الفلاج العام يفضل false.
  if(scope!=='payroll'&&!SOLE_OWNER_SELF_APPROVAL)throw new ApiError('forbidden','المنشئ لا يعتمد بنفسه','maker_checker');
  const p=ctx.auth.principal;
  if(p.kind!=='user'||p.role!=='owner'||!await ctx.db.prepare(SOLE_OWNER).bind(p.userId).first())throw new ApiError('forbidden','المنشئ لا يعتمد بنفسه','maker_checker');
  ctx.tx.assert(SOLE_OWNER,[p.userId]);return true;
}
export async function commitCatalog(ctx:Ctx){
  try{await ctx.tx.commit();}catch(e){if(ledgerConflict(e))return conflict('ledger catalog conflict');throw e;}
}
