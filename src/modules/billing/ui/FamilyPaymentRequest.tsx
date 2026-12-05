import './billing.css';
import { useState } from 'react';
import type { Me } from '../../../web/api';
import { useResource } from '../../../web/useResource';
import { EmptyState } from '../../../web/components';
import { formatDate } from '../../../web/format';
import type { Family } from '../../families/ui/client';
import { inFamilyScope } from '../../families/ui/client';
import { canRequest, requests } from './client';
import { PaymentForm } from './PaymentForm';
import { Badge, Money, Pager, Result, Table } from './parts';
export function FamilyPaymentRequest({me,family}:{me:Me;family:Family}){
  if(me.user.role!=='sales'||!canRequest(me)||!inFamilyScope(me,family)||family.anonymized_at||family.merged_into_id||family.deleted_at)return null;
  return <SalesRequest key={me.user.id+':'+family.id} me={me} family={family}/>;
}
function SalesRequest({me,family}:{me:Me;family:Family}){
  const [open,setOpen]=useState(false),[history,setHistory]=useState(false),[cursors,setCursors]=useState<string[]>([]);
  const list=useResource(history?JSON.stringify(cursors):null,s=>requests(me,s,cursors.at(-1),undefined,family.id,true));
  return <section className="billing-screen billing-panel"><h3>طلب تسجيل دفعة</h3><p className="hint">سجل مبلغ وصل من الأسرة للمراجعة. مفيش وصول للفواتير أو الإيرادات من حساب المبيعات.</p>{open?<PaymentForm me={me} mode="request" fixedFamily={family} onClose={()=>setOpen(false)} onSaved={list.reload}/>:<button type="button" className="primary-action" onClick={()=>setOpen(true)}>طلب تسجيل دفعة</button>}<button type="button" className="link" aria-expanded={history} onClick={()=>setHistory(v=>!v)}>طلباتي لهذه الأسرة</button>{history&&<Result resource={list.resource} reload={list.reload}>{p=><>{p.rows.length?<Table label="طلباتي لهذه الأسرة"><thead><tr><th scope="col">تاريخ الطلب</th><th scope="col">المبلغ المرسل</th><th scope="col">الحالة</th></tr></thead><tbody>{p.rows.map(r=><tr key={r.id}><td>{formatDate(r.paid_at)}</td><td><Money amount={r.amount} currency={r.currency}/></td><td><Badge status={r.status}/></td></tr>)}</tbody></Table>:<EmptyState message="مفيش طلبات سجلتها للأسرة دي."/>}<Pager count={cursors.length} next={p.next_cursor} onBack={()=>setCursors(c=>c.slice(0,-1))} onNext={c=>setCursors(old=>[...old,c])}/></>}</Result>}</section>;
}
