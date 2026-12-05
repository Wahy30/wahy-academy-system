import { useEffect, useState } from 'react';
import type { Me } from '../../../web/api';
import { NameText, EmptyState, ErrorState, LoadingState, PageHeader, StatusBadge } from '../../../web/components';
import { useResource } from '../../../web/useResource';
import { useMutation } from '../../../web/useMutation';
import { labelFor, loadLabels, nextStepLabel } from '../../../web/labels';
import { formatInstant } from '../../../web/format';
import { readFamilies, seePhones, PRIORITY_LABELS } from '../../families/ui/client';
import { applyMove, cardsForStage, initialBoard, mergeBoardPage } from './board-state';
import { canMoveCard, getBoard, getHistory, moveCard, type Board, type BoardCard, type Column, type MoveBody } from './client';
import { MoveCardDialog } from './MoveCardDialog';
import type { StageKey } from '../../../contracts/types';

function HistoryPanel({me,card,columns,onClose}:{me:Me;card:BoardCard;columns:Column[];onClose:()=>void}){
  const {resource,reload}=useResource(readFamilies(me)?card.id:null,async s=>{
    const [history,lost,disqualified]=await Promise.all([getHistory(me,card.id,s),loadLabels('lost_reasons',s),loadLabels('disqualify_reasons',s)]);return {history,lost,disqualified};
  });
  const label=(k:StageKey)=>columns.find(c=>c.stage_key===k)?.label??'مش معروفة';
  return <section className="card"><div className="screen-heading"><h3>سجل المراحل</h3><button className="link" type="button" onClick={onClose}>قفل السجل</button></div>
    {resource.status==='loading'&&<LoadingState/>}{resource.status==='error'&&<ErrorState message={resource.message} retry={reload}/>}
    {resource.status==='ready'&&<><p>الحالية: {label(resource.data.history.current.stage_key)}</p>{resource.data.history.history.length===0?<EmptyState message="مفيش انتقالات."/>:<ol>{resource.data.history.history.map(h=><li key={h.id}>{label(h.from_stage_key)} ← {label(h.to_stage_key)} · {formatInstant(h.at)} (القاهرة){h.by_name&&<span className="hint"> · سجّلها {h.by_name}</span>}{h.reason_key&&<p>{labelFor(h.to_stage_key==='lost'?resource.data.lost:resource.data.disqualified,h.reason_key)}</p>}{seePhones(me)&&h.note&&<p>{h.note}</p>}{h.merged_from_family_id&&<span className="hint">انتقال من بطاقة مدموجة</span>}</li>)}</ol>}</>}
  </section>;
}
function BoardContent({me,board,onOpenFamily,onRefresh}:{me:Me;board:Board;onOpenFamily:(id:string)=>void;onRefresh:(notice?:string)=>void}){
  const [state,setState]=useState(()=>initialBoard(board)),[selected,setSelected]=useState<string|null>(null),[history,setHistory]=useState<string|null>(null),[page,setPage]=useState<{stage:StageKey;cursor:string}|null>(null);
  const mutation=useMutation(),phones=seePhones(me);
  const more=useResource(page?JSON.stringify(page):null,s=>getBoard(me,s,page??undefined));
  useEffect(()=>{if(more.resource.status==='ready'){const data=more.resource.data;setState(prev=>mergeBoardPage(prev,data));setPage(null);}},[more.resource]);
  const card=state.cards.find(c=>c.id===selected),historyCard=state.cards.find(c=>c.id===history);
  async function submit(body:MoveBody){
    if(!card||!canMoveCard(me,card)||mutation.uncertain)return;
    const result=await mutation.run(s=>moveCard(me,card,body,s));
    if(result.status==='success'){setState(prev=>applyMove(prev,result.data));setSelected(null);}
    if(result.status==='error'&&result.code==='conflict')onRefresh(result.message);
  }
  return <>
    <div className="screen-actions"><button type="button" className="link" disabled={mutation.pending||mutation.uncertain} onClick={()=>onRefresh()}>تحديث اللوحة</button></div>
    {mutation.message&&<ErrorState message={mutation.message}/>}
    {mutation.uncertain&&<button type="button" onClick={()=>onRefresh('راجع المرحلة الحالية قبل أي نقل جديد.')}>مراجعة اللوحة من السيستم</button>}
    {card&&canMoveCard(me,card)&&!mutation.uncertain&&<MoveCardDialog key={card.id+':'+card.expected_last_history_id} me={me} card={card} columns={state.columns} busy={mutation.pending} onCancel={()=>setSelected(null)} onMove={body=>void submit(body)}/>}
    {historyCard&&<HistoryPanel key={historyCard.id} me={me} card={historyCard} columns={state.columns} onClose={()=>setHistory(null)}/>}
    {more.resource.status==='error'&&<ErrorState message={more.resource.message} retry={more.reload}/>}
    <div className="sales-board" aria-label="لوحة مراحل المبيعات">{state.columns.map(column=>{const cards=cardsForStage(state,column.stage_key);return <section className="sales-column" key={column.stage_key} aria-label={column.label}><header><h3>{column.label}</h3><span className="screen-badge">ظاهر {cards.length} من {column.count} بطاقة موجودة دلوقتي</span></header>
      {cards.length===0&&<EmptyState message="مفيش بطاقات معروضة."/>}{cards.map(c=><article className="sales-kanban-card" key={c.id}><button className="link sales-card-title" type="button" onClick={()=>onOpenFamily(c.id)} disabled={mutation.pending||mutation.uncertain}><NameText>{c.parent_name??'أسرة بدون اسم'}</NameText></button><div>{c.priority&&<StatusBadge>{PRIORITY_LABELS[c.priority]??'مش محدد'}</StatusBadge>} {c.out_of_market&&<StatusBadge>خارج السوق</StatusBadge>} {c.contact_opt_out&&<StatusBadge>عدم التواصل</StatusBadge>}</div>{phones&&<p>{nextStepLabel(c.next_step)}</p>}{c.next_step_at?<p className="hint">متابعة: {formatInstant(c.next_step_at)} (القاهرة)</p>:<p className="hint">مفيش متابعة</p>}<p className="hint">من: {formatInstant(c.stage_since)}</p>{c.cache_pending&&<p className="hint">في انتظار تحديث البيانات</p>}
        <div className="screen-actions"><button className="link" type="button" disabled={mutation.pending||mutation.uncertain} onClick={()=>setHistory(c.id)}>السجل</button>{canMoveCard(me,c)&&<button className="primary-action" type="button" disabled={mutation.pending||mutation.uncertain||selected!==null} onClick={()=>{setHistory(null);setSelected(c.id);}}>نقل بطاقة الأسرة</button>}</div></article>)}
      {column.next_cursor&&<button type="button" className="link" disabled={page!==null||mutation.pending||mutation.uncertain} onClick={()=>{if(column.next_cursor)setPage({stage:column.stage_key,cursor:column.next_cursor});}}>عرض المزيد</button>}
    </section>;})}</div>{more.resource.status==='loading'&&<LoadingState/>}
  </>;
}
export function Pipeline({me,onOpenFamily}:{me:Me;onOpenFamily:(id:string)=>void}){
  const {resource,reload}=useResource(readFamilies(me)?'board':null,s=>getBoard(me,s)),[notice,setNotice]=useState<string|null>(null);
  const refresh=(message?:string)=>{setNotice(message??null);reload();};
  return <section><PageHeader title="مراحل المبيعات" action={resource.status!=='ready'?<button type="button" className="link" onClick={()=>refresh()}>تحديث اللوحة</button>:undefined}><p className="hint">المرحلة الفعلية من سجل الانتقالات. الأعداد المؤقتة ممكن تتأخر. التحويل النهائي هو الدفع، مش الاشتراك.</p></PageHeader>
    {notice&&<p className="note" role="status">{notice}</p>}
    {resource.status==='idle'&&<EmptyState message="الصفحة مش متاحة لحسابك."/>}{resource.status==='loading'&&<LoadingState/>}{resource.status==='error'&&<ErrorState message={resource.message} retry={reload}/>}
    {resource.status==='ready'&&<BoardContent me={me} board={resource.data} onOpenFamily={onOpenFamily} onRefresh={refresh}/>}
  </section>;
}
