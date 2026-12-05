import { useState, type FormEvent } from 'react';
import { labelFor, type Label } from '../../../web/labels';
import { LabelSelect, ltrIsolate } from '../../../web/components';
import { formatInstant } from '../../../web/format';
import { versioned, type Answer, type Objection, type Change, type FamilyLabels } from './client';
export function answerChange(key:string,answer:string,options:readonly Label[],current?:Answer):Change|null {
  if(!options.some(l=>l.key===key)||!answer.trim()||answer.trim().length>500)return null;
  const body={question_key:key,answer:answer.trim()};
  return {method:'POST',suffix:'/qualification',body:current?versioned(current.updated_at,body):body};
}
function Question({label,current,privateFields,writable,busy,onChange}:{label:Label;current?:Answer;privateFields:boolean;writable:boolean;busy:boolean;onChange:(c:Change)=>void}) {
  const [answer,setAnswer]=useState(current?.answer??'');
  function submit(e:FormEvent){e.preventDefault();const c=answerChange(label.key,answer,[label],current);if(writable&&!busy&&c)onChange(c);}
  return <div className="sales-row"><div><b>{label.label}</b>{!writable&&<p>{current?privateFields?current.answer:'تمت الإجابة':'لم تتم الإجابة'}</p>}</div>{writable&&<form noValidate className="sales-inline" onSubmit={submit} autoComplete="off"><input aria-label={label.label} value={answer} required maxLength={500} disabled={busy} onChange={e=>setAnswer(e.target.value)}/><button type="submit" disabled={busy||!answer.trim()} className="primary-action">حفظ الإجابة</button></form>}</div>;
}
export function FamilyQualification({answers,objections,labels,privateFields,writable,busy,onChange}:{answers:Answer[];objections:Objection[];labels:FamilyLabels;privateFields:boolean;writable:boolean;busy:boolean;onChange:(c:Change)=>void}){
  const [key,setKey]=useState(''),[note,setNote]=useState('');
  const valid=labels.objections.some(l=>l.key===key);
  return <><section className="card"><h3>التأهيل</h3><p className="hint">تم تسجيل {ltrIsolate(answers.length)} من {ltrIsolate(labels.qualification_questions.length)} إجابات. تسجيل الإجابة لا ينقل المرحلة تلقائيًا. التأهيل: داخل السوق المستهدف، أجاب على الأسئلة الأساسية ومهتم بخدمة بنقدمها.</p>{labels.qualification_questions.map(l=><Question key={l.key} label={l} current={answers.find(a=>a.question_key===l.key)} privateFields={privateFields} writable={writable} busy={busy} onChange={onChange}/>)}</section>
  <section className="card"><h3>الاعتراضات</h3>{objections.length===0&&<p className="hint">لا توجد اعتراضات مسجلة.</p>}{objections.map(o=><div className="sales-row" key={o.id}><div><b>{labelFor(labels.objections,o.objection_key)}</b>{privateFields&&o.note&&<p>{o.note}</p>}<p className="hint">{formatInstant(o.at)} — القاهرة</p></div></div>)}
  {writable&&<form noValidate className="sales-form" autoComplete="off" onSubmit={e=>{e.preventDefault();if(valid&&!busy)onChange({method:'POST',suffix:'/objections',body:{objection_key:key,note:note.trim()||null}});}}><fieldset disabled={busy}><div className="sales-fields"><LabelSelect label="نوع الاعتراض" required options={labels.objections} value={key} onChange={setKey}/><label>ملاحظة<textarea maxLength={500} value={note} onChange={e=>setNote(e.target.value)}/></label></div></fieldset><button className="primary-action" type="submit" disabled={busy||!valid}>تسجيل الاعتراض</button></form>}</section></>;
}
