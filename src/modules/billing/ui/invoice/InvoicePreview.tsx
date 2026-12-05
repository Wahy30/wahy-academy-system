import { moneyText } from '../money';
import { formatDate } from '../../../../web/format';
import { NameText } from '../../../../web/components';
import type { Facts,FamilyData,LineEdit } from './types';
export function Money({amount,currency}:{amount:number;currency:Facts['currency']}){return <bdi dir="ltr" className="invoice-money">{moneyText(amount,currency)}</bdi>;}
export function InvoicePreview({facts,data,edits}:{facts:Facts;data:FamilyData;edits:Record<string,LineEdit>}){
  const m=(n:number)=><Money amount={n} currency={facts.currency}/>;
  return <div className="invoice-summary"><h4><NameText>{data.family.name??'غير متاح'}</NameText></h4><dl><div><dt>العملة</dt><dd dir="ltr">{facts.currency}</dd></div><div><dt>الفترة (النهاية غير شاملة)</dt><dd>{formatDate(facts.period_start)} إلى {formatDate(facts.period_end)}</dd></div><div><dt>تاريخ الاستحقاق</dt><dd>{formatDate(facts.due_date,'غير محدد')}</dd></div></dl>
    <div className="invoice-cards">{facts.lines.map(l=>{const s=data.subscriptions.find(x=>x.id===l.subscription_id);return <article className="invoice-line" key={l.subscription_id}><strong><NameText>{s?.childName??'طفل بدون اسم'}</NameText></strong><span className="invoice-note">{s?.packageName??'غير متاح'} · {edits[l.subscription_id]?.source==='subscription'?'من الاشتراك':'مُدخل يدويًا'}</span><dl><div><dt>قيمة البند</dt><dd>{m(l.amount)}</dd></div>{l.line_discount>0&&<div><dt>خصم البند</dt><dd>{m(l.line_discount)}</dd></div>}{l.invoice_discount>0&&<div><dt>نصيبه من خصم الفاتورة</dt><dd>{m(l.invoice_discount)}</dd></div>}<div><dt>صافي البند</dt><dd>{m(l.amount-l.line_discount-l.invoice_discount)}</dd></div></dl></article>;})}</div>
    <dl><div><dt>الإجمالي قبل الخصم</dt><dd>{m(facts.subtotal)}</dd></div>{facts.discount_total>0&&<div><dt>إجمالي الخصم</dt><dd>{m(facts.discount_total)}</dd></div>}<div className="invoice-total"><dt>صافي المستحق</dt><dd>{m(facts.total)}</dd></div></dl></div>;
}
