import { useState, type ReactNode, type FormEvent } from 'react';
import { EmptyState, ErrorState, FilterBar, LoadingState, StatusBadge, ltrIsolate } from '../../../web/components';
import { formatDate, todayInCairo } from '../../../web/format';
import { addDays } from '../../../shared/time';
import type { Resource } from '../../../web/useResource';
import { validMonth, validRange, type Measure, type Sample } from './client';
const nf=new Intl.NumberFormat('ar-EG-u-nu-latn',{maximumFractionDigits:2});
export function numberText(n:Measure|undefined,signed=false){if(typeof n!=='number'||!Number.isFinite(n))return 'غير متاح';const rounded=Math.abs(n)<.005?0:n;return (signed&&rounded>0?'+':'')+nf.format(rounded);}
/** Percent text: the sign is added only when there is a value; unavailable stays plain «غير متاح». */
export const percentText=(n:Measure|undefined)=>typeof n==='number'&&Number.isFinite(n)?numberText(n)+'%':'غير متاح';
export function NumberValue({value,unit,signed=false}:{value:Measure|undefined;unit?:string;signed?:boolean}){return typeof value!=="number"||!Number.isFinite(value)?<span className="reports-unavailable">غير متاح</span>:<span className="reports-number">{unit==='%'?<bdi>{numberText(value,signed)+'%'}</bdi>:<><bdi>{numberText(value,signed)}</bdi>{unit&&<small>{unit}</small>}</>}</span>;}
export function SampleView({sample}:{sample:Sample|null|undefined}){return sample?<span className="reports-sample"><span>العينة: <NumberValue value={sample.count}/></span>{sample.small_sample&&<span className="reports-small"><StatusBadge>عينة صغيرة</StatusBadge></span>}</span>:<span className="reports-sample">حجم العينة: <span className="reports-unavailable">غير متاح</span></span>;}
export function Metric({label,value,unit,sample,tone='neutral'}:{label:string;value:Measure;unit?:string;sample?:Sample|null;tone?:'neutral'|'positive'|'warning'}){return <article className={'reports-metric reports-tone-'+tone}><h4>{label}</h4><div className="reports-metric-value"><NumberValue value={value} unit={unit}/></div>{sample!==undefined&&<SampleView sample={sample}/>}</article>;}
export function GapPanel({items}:{items:readonly {label:string;value:null;why:string}[]}){return <section className="reports-gaps"><h3>مؤشرات لسه غير متاحة</h3><div className="reports-gap-grid">{items.map(item=><div key={item.label}><strong>{item.label}</strong><NumberValue value={item.value}/><p>{item.why}</p></div>)}</div></section>;}
export function ReportResult<T>({resource,reload,children}:{resource:Resource<T>;reload:()=>void;children:(data:T)=>ReactNode}){
  if(resource.status==='error')return <div className="reports-state reports-state-error"><h3>تعذر تحميل التقرير</h3><ErrorState message={resource.message} retry={reload}/></div>;
  if(resource.status==='ready')return <>{children(resource.data)}</>;
  return <div className="reports-state"><LoadingState/><div className="reports-skeleton" aria-hidden="true"><span/><span/><span/></div></div>;
}
export function ReportEmpty({message}:{message:string}){return <div className="reports-state"><strong>لا توجد بيانات للفترة</strong><EmptyState message={message}/></div>;}
export function MonthFilter({month,onApply,onRefresh}:{month:string;onApply:(month:string)=>void;onRefresh:()=>void}){
  const [draft,setDraft]=useState(month),[error,setError]=useState(false);
  function apply(e:FormEvent){e.preventDefault();if(!validMonth(draft)){setError(true);return;}setError(false);if(draft===month)onRefresh();else onApply(draft);}
  return <form noValidate onSubmit={apply}><FilterBar><label>الشهر (القاهرة)<input type="month" min="1001-01" max="9998-12" value={draft} required onChange={e=>{setDraft(e.target.value);setError(false);}}/></label><button className="primary-action" type="submit">عرض التقرير</button></FilterBar>{error&&<ErrorState message="اختار شهر صحيح."/>}</form>;
}
export function defaultRange(){const today=todayInCairo();return {from:addDays(today,-29),to:addDays(today,1)};}
export function RangeFilter({range,onApply,onRefresh}:{range:{from:string;to:string};onApply:(range:{from:string;to:string})=>void;onRefresh:()=>void}){
  const [from,setFrom]=useState(range.from),[to,setTo]=useState(range.to),[error,setError]=useState(false);
  function apply(e:FormEvent){e.preventDefault();if(!validRange(from,to)){setError(true);return;}setError(false);if(from===range.from&&to===range.to)onRefresh();else onApply({from,to});}
  return <form noValidate onSubmit={apply}><FilterBar><label>من يوم<input type="date" required value={from} onChange={e=>{setFrom(e.target.value);setError(false);}}/></label><label>إلى يوم (غير شامل)<input type="date" required value={to} onChange={e=>{setTo(e.target.value);setError(false);}}/></label><button type="submit" className="primary-action">عرض التقرير</button></FilterBar><p className="reports-note">بالتوقيت المحلي للقاهرة · الحد الأقصى 31 يوم · يوم النهاية غير محسوب.</p>{error&&<ErrorState message="الفترة لازم تكون موجبة وبحد أقصى 31 يوم."/>}</form>;
}
export function Period({from,to,month}:{from?:string;to?:string;month?:string}){return <p className="reports-period">{month?<>الشهر: <bdi>{month}</bdi></>:<>{formatDate(from, '') && formatDate(to, '') ? <>الفترة: {ltrIsolate(formatDate(from))} إلى {ltrIsolate(formatDate(to))} (غير شامل)</> : null}</>} <span>· توقيت القاهرة</span></p>;}
export function Bars({items,label,onSelect}:{items:readonly {label:string;value:Measure;tone?:string;sample?:Sample|null;note?:ReactNode}[];label:string;onSelect?:(index:number)=>void}){
  const max=Math.max(0,...items.map(i=>i.value??0));
  return <section className="reports-bars" aria-label={label}>{items.map(item=><div className="reports-bar-row" key={item.label}><div className="reports-bar-header"><span>{item.label}</span>{onSelect?<button type="button" className="link" aria-label={'فتح قايمة أسر ' + item.label} onClick={()=>onSelect(items.indexOf(item))}><NumberValue value={item.value}/></button>:<NumberValue value={item.value}/>}</div>{item.value!==null&&<div className="reports-bar-track" aria-hidden="true"><span className={item.tone??''} style={{width:(max>0?Math.min(100,Math.max(0,item.value/max*100)):0)+'%'}}/></div>}{item.sample!==undefined&&<SampleView sample={item.sample}/>}{item.note&&<p className="reports-bar-note">{item.note}</p>}</div>)}</section>;
}
