// الإرسال لشريحة: شرائح من فلاتر ثابتة ← معاينة بالعدد وأسباب الاستبعاد ← موافقة (إدارة/مالك) ← إرسال بدفعات.
import { useState, type FormEvent } from 'react';
import { DisabledReason, reasonAttrs } from '../../../web/disabled-reason';
import { api, type Me } from '../../../web/api';
import { can } from '../../../web/access';
import { useResource } from '../../../web/useResource';
import { DataTable, EmptyState, ErrorState, LoadingState, PageHeader, StatusBadge, ltrIsolate } from '../../../web/components';
import { formatInstant } from '../../../web/format';
import { loadLabels, type Label } from '../../../web/labels';
import { blockText, templateLabel, useAct, type Template, items } from './shared';
import './conversations.css';

interface Filter { key: string; label: string; params: string[] }
interface Segment { id: string; name: string; filter_key: string; filter_label: string; params: Record<string, unknown>; created_at: string }
interface Preview { total: number; sendable: number; skipped: Record<string, { count: number; label: string }>; truncated: boolean; max: number }
interface Broadcast { id: string; segment_name: string; template_step_key: string | null; template_category: string | null; body: string | null; status: string; recipients_count: number; sent_count: number; skipped_count: number; failed_count: number; created_at: string; updated_at: string }
interface Detail extends Broadcast { preview: Preview | null; breakdown: { status: string; skip_reason: string | null; n: number; label: string | null }[] }
const STATUS: Record<string, string> = { draft: 'مسودة', approved: 'اتوافق عليها', sending: 'بتتبعت', done: 'خلصت', cancelled: 'اتلغت' };
const R_STATUS: Record<string, string> = { queued: 'مستني', sent: 'اتبعت', skipped: 'اتستبعد', failed: 'فشلت' };

export function Broadcasts({ me }: { me: Me }) {
  const segs = useResource<{ filters: Filter[]; items: Segment[] }>('segments', s => api('GET', '/conversations/segments', undefined, s));
  const list = useResource<{ items: Broadcast[] }>('broadcasts', s => api('GET', '/conversations/broadcasts', undefined, s));
  const templates = useResource<{ items: Template[] }>('templates', s => api('GET', '/conversations/templates', undefined, s));
  const stages = useResource<Label[]>('labels:stages', s => loadLabels('stages', s));
  const reloadAll = () => { segs.reload(); list.reload(); };
  const { act, busy, Feedback } = useAct(reloadAll);
  const approver = can(me, 'broadcasts.approve');
  const [name, setName] = useState(''), [filter, setFilter] = useState(''), [days, setDays] = useState('14'), [stage, setStage] = useState('');
  const [segment, setSegment] = useState(''), [tpl, setTpl] = useState(''), [text, setText] = useState(''), [preview, setPreview] = useState<Preview | null>(null), [open, setOpen] = useState<string | null>(null);
  const filters = segs.resource.status === 'ready' ? segs.resource.data.filters ?? [] : [];
  const tplList = templates.resource.status === 'ready' ? items(templates.resource.data).filter(t => t.provider_name) : [];
  const f = filters.find(x => x.key === filter);
  const message = () => tpl ? { template_id: tpl } : { text: text.trim() };
  async function createSegment(e: FormEvent) {
    e.preventDefault(); if (!f) return;
    const params = f.params.includes('stage_key') ? { stage_key: stage } : { days: Number(days) };
    if (await act('POST', '/conversations/segments', { name: name.trim(), filter_key: filter, params }, 'اتعملت الشريحة.')) setName('');
  }
  async function doPreview() {
    setPreview(null);
    const r = await act<Preview>('POST', '/conversations/segments/' + encodeURIComponent(segment) + '/preview', message(), 'دي المعاينة.');
    if (r) setPreview(r);
  }
  async function createBroadcast() {
    if (await act('POST', '/conversations/broadcasts', { segment_id: segment, ...message() }, 'اتعملت مسودة إرسال. محتاجة موافقة الإدارة أو المالك.')) { setPreview(null); setText(''); setTpl(''); }
  }
  const msgReady = tpl !== '' || text.trim().length > 0;
  // B8-11: أول شرط ناقص بس، بسبب واحد وخطوة واحدة.
  const segmentReason = !name.trim() ? 'اكتب اسم الشريحة.' : !f ? 'اختار الفلتر.' : null;
  const sendReason = !segment ? 'اختار الشريحة.' : !msgReady ? 'اكتب الرسالة أو اختار قالب.' : null;
  // سبب «حفظ كمسودة» بعد ما الشريحة والرسالة يبقوا جاهزين: المعاينة لسه ناقصة. سطر ظاهر بـid مستقل.
  const draftReason = sendReason ?? (preview ? null : 'اعمل معاينة الأول، وبعدها احفظ كمسودة.');
  return <section className="conversations" dir="rtl">
    <PageHeader title="الإرسال لشريحة"><p className="hint">كل مستلم بيتفحص بنفس قواعد الإرسال: طلب عدم التواصل، نافذة الرد، ومنع القوالب التسويقية لأرقام أمريكا. الإرسال بيبدأ بعد الموافقة بس.</p></PageHeader>
    <section className="card"><h3>الشرائح</h3>
      {segs.resource.status === 'loading' && <LoadingState />}{segs.resource.status === 'error' && <ErrorState message={segs.resource.message} retry={segs.reload} />}
      {segs.resource.status === 'ready' && (items(segs.resource.data).length === 0 ? <EmptyState message="مفيش شرائح لسه." /> :
        <ul className="convo-list">{items(segs.resource.data).map(s => <li key={s.id}><b>{s.name}</b> · {s.filter_label}{typeof s.params.stage_key === 'string' && stages.resource.status === 'ready' && `: ${stages.resource.data.find(l => l.key === s.params.stage_key)?.label ?? s.params.stage_key}`}
          {approver && <button type="button" className="link" disabled={busy} onClick={() => { if (window.confirm('حذف الشريحة؟')) void act('DELETE', '/conversations/segments/' + encodeURIComponent(s.id), {}, 'اتحذفت الشريحة.'); }}>حذف</button>}</li>)}</ul>)}
      <form noValidate className="convo-send" onSubmit={createSegment}>
        <label>اسم الشريحة<input value={name} maxLength={80} required disabled={busy} onChange={e => setName(e.target.value)} /></label>
        <label>الفلتر<select value={filter} required disabled={busy} onChange={e => setFilter(e.target.value)}><option value="">اختار</option>{filters.map(x => <option key={x.key} value={x.key}>{x.label}</option>)}</select></label>
        {f?.params.includes('days') && <label>عدد الأيام{days.trim() ? ` (${days.trim()})` : ''}<input dir="ltr" type="number" min={1} max={365} value={days} required disabled={busy} onChange={e => setDays(e.target.value)} /></label>}
        {f?.params.includes('stage_key') && <label>المرحلة<select value={stage} required disabled={busy} onChange={e => setStage(e.target.value)}><option value="">اختار</option>{stages.resource.status === 'ready' && stages.resource.data.map(l => <option key={l.key} value={l.key}>{l.label}</option>)}</select></label>}
        {/* B8-11: أول شرط ناقص بس. */}
        {segmentReason && <DisabledReason id="segment-reason">{segmentReason}</DisabledReason>}
        <button type="submit" disabled={busy || !f || !name.trim()} {...reasonAttrs(segmentReason, 'segment-reason')}>حفظ الشريحة</button>
      </form>
    </section>

    <section className="card"><h3>إضافة إرسال</h3>
      <div className="convo-send">
        <label>الشريحة<select value={segment} disabled={busy} onChange={e => { setSegment(e.target.value); setPreview(null); }}><option value="">اختار</option>{segs.resource.status === 'ready' && items(segs.resource.data).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label>قالب<select value={tpl} disabled={busy} onChange={e => { setTpl(e.target.value); setPreview(null); }}><option value="">رسالة حرة (للي نافذة الرد بتاعتهم مفتوحة بس)</option>{tplList.map(t => <option key={t.id} value={t.id}>{templateLabel(t, stages.resource.status === 'ready' ? stages.resource.data : null)}</option>)}</select></label>
        {!tpl && <label>الرسالة<textarea rows={3} maxLength={1024} value={text} disabled={busy} onChange={e => { setText(e.target.value); setPreview(null); }} /></label>}
        {sendReason && <DisabledReason id="send-reason">{sendReason}</DisabledReason>}
        {draftReason && draftReason !== sendReason && <DisabledReason id="draft-reason">{draftReason}</DisabledReason>}
        <div className="screen-actions"><button type="button" disabled={busy || !segment || !msgReady} onClick={() => void doPreview()} {...reasonAttrs(sendReason, 'send-reason')}>معاينة</button>
          <button type="button" className="primary-action" disabled={busy || !segment || !msgReady || !preview} onClick={() => void createBroadcast()} {...reasonAttrs(draftReason, draftReason === sendReason ? 'send-reason' : 'draft-reason')}>حفظ كمسودة</button></div>
      </div>
      {preview && <PreviewBox p={preview} />}
    </section>

    <section className="card"><h3>الإرسالات</h3>
      {list.resource.status === 'loading' && <LoadingState />}{list.resource.status === 'error' && <ErrorState message={list.resource.message} retry={list.reload} />}
      {list.resource.status === 'ready' && (items(list.resource.data).length === 0 ? <EmptyState message="مفيش إرسالات لسه." /> :
        <DataTable label="الإرسالات" mobileCards><thead><tr><th>الشريحة</th><th>الرسالة</th><th>الحالة</th><th>اتبعت / اتستبعد / فشل</th><th>تاريخ الإنشاء</th><th></th></tr></thead>
          <tbody>{items(list.resource.data).map(b => <tr key={b.id}><td data-label="الشريحة">{b.segment_name}</td><td data-label="الرسالة">{b.template_step_key ? `قالب ${b.template_step_key}` : <bdi dir="auto">{(b.body ?? '').slice(0, 60)}</bdi>}</td>
            <td data-label="الحالة"><StatusBadge>{STATUS[b.status] ?? 'مش معروف'}</StatusBadge></td><td data-label="النتيجة">{ltrIsolate(`${b.sent_count} / ${b.skipped_count} / ${b.failed_count}`)} من {ltrIsolate(b.recipients_count)}</td><td data-label="تاريخ الإنشاء">{formatInstant(b.created_at)}</td>
            <td><button type="button" className="link" onClick={() => setOpen(open === b.id ? null : b.id)}>{open === b.id ? 'قفل' : 'تفاصيل'}</button></td></tr>)}</tbody></DataTable>)}
      {open && <BroadcastDetail key={open} id={open} approver={approver} act={act} busy={busy} />}
    </section>
    <Feedback />
  </section>;
}

function PreviewBox({ p }: { p: Preview }) {
  const skipped = Object.entries(p.skipped);
  return <div className="convo-preview" role="status"><p>{p.total===0?'الشريحة دي فاضية: مفيش حد يتبعتله.':p.sendable===0?`مفيش حد هيتبعتله من ${ltrIsolate(p.total)}.`:`${ltrIsolate(p.sendable)} هيتبعتلهم من ${ltrIsolate(p.total)}.`}{p.truncated && ` (الشريحة أكبر من ${ltrIsolate(p.max)}، هنعرض أول ${ltrIsolate(p.max)} بس)`}</p>
    {skipped.length > 0 && <ul>{skipped.map(([k, v]) => <li key={k}>{v.label || blockText(k)}: {v.count}</li>)}</ul>}</div>;
}

function BroadcastDetail({ id, approver, act, busy }: { id: string; approver: boolean; act: ReturnType<typeof useAct>['act']; busy: boolean }) {
  const { resource, reload } = useResource<Detail>('broadcast:' + id, s => api('GET', '/conversations/broadcasts/' + encodeURIComponent(id), undefined, s));
  if (resource.status === 'loading') return <LoadingState />;
  if (resource.status === 'error') return <ErrorState message={resource.message} retry={reload} />;
  if (resource.status !== 'ready') return null;
  const b = resource.data, url = '/conversations/broadcasts/' + encodeURIComponent(id);
  return <div className="convo-detail">
    {b.preview && <PreviewBox p={b.preview} />}
    {b.breakdown.length > 0 && <ul>{b.breakdown.map((r, i) => <li key={i}>{R_STATUS[r.status] ?? 'مش معروف'}{r.label && ` · ${r.label}`}: {r.n}</li>)}</ul>}
    {approver && <div className="screen-actions">
      {b.status === 'draft' && <button type="button" className="primary-action" disabled={busy} onClick={() => { if (window.confirm('الموافقة وبدء الإرسال؟')) void act('POST', url + '/approve', { expected_updated_at: b.updated_at }, 'اتوافق عليها. الإرسال بيمشي بدفعات.').then(reload); }}>موافقة وإرسال</button>}
      {(b.status === 'draft' || b.status === 'approved' || b.status === 'sending') && <button type="button" className="link" disabled={busy} onClick={() => void act('POST', url + '/cancel', {}, 'اتلغى الإرسال.').then(reload)}>إلغاء</button>}
      <button type="button" className="link" onClick={reload}>تحديث</button></div>}
  </div>;
}
