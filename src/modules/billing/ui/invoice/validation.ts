import { isIsoDate } from '../../../../shared/time';
import { todayInCairo } from '../../../../web/format';
import { validId,validCurrency } from '../client';
import type { DraftInput,DraftView,Facts,Discount,Policy } from './types';
export const minor=(v:unknown,min=0):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&!Object.is(v,-0);
export const cap=(v:unknown):v is number=>minor(v)&&v<=10000;
export function decimalMinor(input:string):number|null{
  const s=input.trim().replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-0x660)).replace(/[۰-۹]/g,c=>String(c.charCodeAt(0)-0x6f0)).replace('٫','.');
  if(!/^\d{1,16}(?:\.\d{1,2})?$/.test(s))return null;
  const [whole='',fraction='']=s.split('.'),n=BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'));return n<=BigInt(Number.MAX_SAFE_INTEGER)?Number(n):null;
}
export function decimalText(n:number){const b=BigInt(n);return String(b/100n)+'.'+String(b%100n).padStart(2,'0');}
export const percent=(n:number)=>decimalText(n)+'%';
export function currentPeriod(now=new Date()){const start=todayInCairo(now).slice(0,7)+'-01',end=new Date(Date.UTC(Number(start.slice(0,4)),Number(start.slice(5,7)),1)).toISOString().slice(0,10);return {start,end};}
export const overlaps=(start:string,end:string|null,from:string,to:string)=>isIsoDate(from)&&isIsoDate(to)&&from<to&&start<to&&(end===null||end>from)&&(end===null||end>start);
export function dateProblem(from:string,to:string,due:string):string|null{
  if(!isIsoDate(due))return 'تاريخ الاستحقاق إجباري ولازم يكون تاريخ صحيح.';
  if(!isIsoDate(from)||!isIsoDate(to)||to<=from)return 'نهاية الفترة لازم تكون بعد البداية، والتاريخين صح.';
  if(due<from)return 'تاريخ الاستحقاق لا يسبق بداية الفترة.';
  return null;
}
export const CAP_EXCEEDED='إجمالي الخصم أكتر من الحد المسموح للحساب الحالي. راجع المسودة وسياسة الخصم.';
export function confirmationProblem(draft:DraftView,policy:Policy):string|null{
  if(!cap(policy.cap_bps)||!cap(policy.standard_cap_bps)||!minor(draft.subtotal,1)||!minor(draft.discount_total)||draft.discount_total>draft.subtotal)return 'بيانات الخصم مش متاحة للتحقق.';
  if(BigInt(draft.discount_total)*10000n>BigInt(draft.subtotal)*BigInt(policy.cap_bps))return CAP_EXCEEDED;
  if(policy.actor_role==='admin'&&draft.owner_override!==0)return draft.owner_override===1?'المسودة فيها خصم فوق حد المالك. الإدارة مش بتقدر تأكدها.':'تعذر التحقق من تجاوز حد المالك. الإدارة مش بتقدر تأكد المسودة.';
  return null;
}
type Preview={ok:true;facts:Facts}|{ok:false;message:string};
const fail=(message:string):Preview=>({ok:false,message});
const discountOk=(d:Discount)=>minor(d.value)&&(d.mode==='amount'||d.mode==='bps'&&d.value<=10000);
function discountAmount(d:Discount,base:number){return d.mode==='amount'?d.value:Number((BigInt(base)*BigInt(d.value)+5000n)/10000n);}
export function preview(input:DraftInput,policy:Policy):Preview{
  if(!cap(policy.cap_bps)||!cap(policy.standard_cap_bps))return fail('سياسة الخصم مش متاحة.');
  const dates=dateProblem(input.period_start,input.period_end,input.due_date);if(dates)return fail(dates);if(!validId(input.family_id))return fail('راجع الأسرة.');
  if(!validCurrency(input.currency)||input.lines.some(l=>l.currency!==input.currency))return fail('مينفعش تجمع اشتراكات بعملات مختلفة في فاتورة واحدة.');
  if(input.lines.length<1||input.lines.length>20||!discountOk(input.discount))return fail('اختار من اشتراك واحد لحد 20 اشتراك وراجع الخصم.');
  const seen=new Set<string>();let subtotal=0,lineTotal=0;
  const lines:Facts['lines']=[];
  for(const l of input.lines){if(!validId(l.subscription_id)||seen.has(l.subscription_id)||!minor(l.amount,1)||!discountOk(l.discount))return fail('راجع مبالغ البنود والخصومات.');
    seen.add(l.subscription_id);const d=discountAmount(l.discount,l.amount);if(d>l.amount)return fail('خصم البند أكبر من قيمته.');
    subtotal+=l.amount;lineTotal+=d;if(!minor(subtotal)||!minor(lineTotal))return fail('المبلغ أكبر من الرقم المسموح.');
    lines.push({subscription_id:l.subscription_id,currency:l.currency,amount:l.amount,discount_mode:l.discount.mode,discount_value:l.discount.value,line_discount:d,invoice_discount:0});
  }
  lines.sort((a,b)=>a.subscription_id<b.subscription_id?-1:a.subscription_id>b.subscription_id?1:0);
  const invoice_discount=discountAmount(input.discount,subtotal-lineTotal);if(invoice_discount>subtotal-lineTotal)return fail('خصم الفاتورة أكبر من صافي البنود.');
  const discount_total=lineTotal+invoice_discount,total=subtotal-discount_total;if(total<=0)return fail('لازم صافي الفاتورة يكون أكبر من صفر.');
  if(BigInt(discount_total)*10000n>BigInt(subtotal)*BigInt(policy.cap_bps))return fail('إجمالي الخصم أكتر من الحد المسموح من النظام.');
  // قاعدة توزيع خصم الفاتورة الحالية: بالترتيب (ترتيب البنود في الفاتورة)، كل بند بياخد لحد قيمته بعد خصم البند، والباقي بيروح للي بعده. مش بالنسبة؛ لو حد عايز توزيع نسبي ده قرار منتج.
  let left=invoice_discount;for(const l of lines){l.invoice_discount=Math.min(left,l.amount-l.line_discount);left-=l.invoice_discount;}
  return {ok:true,facts:{family_id:input.family_id,period_start:input.period_start,period_end:input.period_end,due_date:input.due_date,currency:input.currency,subtotal,discount_mode:input.discount.mode,discount_value:input.discount.value,invoice_discount,discount_total,total,cap_bps:policy.cap_bps,lines}};
}
// Compare normalized fields explicitly rather than depending on server property order.
export function sameFacts(a:Facts,b:Facts){return a.family_id===b.family_id&&a.period_start===b.period_start&&a.period_end===b.period_end&&a.due_date===b.due_date&&a.currency===b.currency&&a.subtotal===b.subtotal&&a.discount_mode===b.discount_mode&&a.discount_value===b.discount_value&&a.invoice_discount===b.invoice_discount&&a.discount_total===b.discount_total&&a.total===b.total&&a.cap_bps===b.cap_bps&&a.lines.length===b.lines.length&&a.lines.every((l,i)=>{const r=b.lines[i];return r&&l.subscription_id===r.subscription_id&&l.currency===r.currency&&l.amount===r.amount&&l.discount_mode===r.discount_mode&&l.discount_value===r.discount_value&&l.line_discount===r.line_discount&&l.invoice_discount===r.invoice_discount;});}
