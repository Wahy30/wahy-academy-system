// المحادثات: «مستني رد» + المحادثة + الإرسال الفردي (بنفس حارس السيرفر) + مسودات المساعد واقتراح الأولوية.
import { useState, type FormEvent } from 'react';
import { api, type Me } from '../../../web/api';
import { can } from '../../../web/access';
import { useResource } from '../../../web/useResource';
import { DataTable, EmptyState, ErrorState, LoadingState, NameText, PageHeader, StatusBadge } from '../../../web/components';
import { formatInstant } from '../../../web/format';
import { loadLabels, type Label } from '../../../web/labels';
import { blockText, CATEGORY_LABELS, MESSAGE_STATUS, templateLabel, useAct, type Template, items } from './shared';
import './conversations.css';

interface InboxItem { family_id: string; parent_name: string | null; awaiting_since: string | null; escalated_at: string | null; window_24h_until: string | null; last_client_msg_at: string | null; last_body: string | null; last_direction: string | null; waiting_work_minutes: number | null }
interface Inbox { sla_minutes: number; items: InboxItem[] }
interface Message { id: string; direction: 'in' | 'out'; body: string | null; category: string | null; status: string; error_code: string | null; at: string; broadcast_id: string | null; template_id: string | null }
interface Thread {
  family: { id: string; updated_at: string; parent_name: string | null; contact_opt_out: boolean; priority: string | null; priority_suggested: string | null; priority_suggested_reason: string | null };
  phone: string | null; window: { window_24h_until: string | null; window_72h_until: string | null; awaiting_since: string | null } | null;
  window_open: boolean; sending_enabled: boolean; text_block: string | null; us_number: boolean; messages: Message[];
}
interface Draft { id: string; kind: string; body: string | null; status: 'pending' | 'ready' | 'failed' }
interface AssistantStatus { enabled: boolean; available: boolean; neurons_today: number; daily_limit: number }
const PRIORITY: Record<string, string> = { hot: 'ساخن', warm: 'متوسط', cold: 'بارد' };

export function Conversations({ me, onOpenFamily }: { me: Me; onOpenFamily?: (id: string) => void }) {
  const [view, setView] = useState<'awaiting' | 'all'>('awaiting'), [open, setOpen] = useState<string | null>(null);
  const { resource, reload } = useResource<Inbox>('inbox:' + view, s => api('GET', '/conversations?view=' + view, undefined, s));
  return <section className="conversations" dir="rtl">
    <PageHeader title="المحادثات"><p className="hint">الرسايل الجاية من respond.io. «مستني رد» محسوب بساعات الشغل بتوقيت القاهرة.</p></PageHeader>
    <div className="screen-actions">
      <button type="button" className={view === 'awaiting' ? 'primary-action' : 'link'} onClick={() => setView('awaiting')}>مستني رد</button>
      <button type="button" className={view === 'all' ? 'primary-action' : 'link'} onClick={() => setView('all')}>كل المحادثات</button>
      <button type="button" className="link" onClick={reload}>تحديث</button>
    </div>
    {resource.status === 'loading' && <LoadingState />}
    {resource.status === 'error' && <ErrorState message={resource.message} retry={reload} />}
    {resource.status === 'ready' && (items(resource.data).length === 0 ? <EmptyState message={view === 'awaiting' ? 'مفيش حد مستني رد.' : 'مفيش محادثات لسه.'} /> :
      <DataTable label="المحادثات" mobileCards><thead><tr><th>ولي الأمر</th><th>آخر رسالة</th><th>مستني من</th><th>نافذة الرد</th><th></th></tr></thead>
        <tbody>{items(resource.data).map(i => {
          const late = i.waiting_work_minutes !== null && i.waiting_work_minutes >= resource.data.sla_minutes;
          return <tr key={i.family_id} className={late ? 'convo-late' : undefined}>
            <td data-label="ولي الأمر"><NameText>{i.parent_name}</NameText>{i.escalated_at && <> <StatusBadge>اتصعّد</StatusBadge></>}</td>
            <td data-label="آخر رسالة"><bdi dir="auto">{i.last_body ?? 'رسالة ميديا'}</bdi></td>
            <td data-label="مستني من">{i.waiting_work_minutes == null ? 'مش متاح' : `${i.waiting_work_minutes} دقيقة شغل`}{late && <> <StatusBadge>متأخر</StatusBadge></>}</td>
            <td data-label="نافذة الرد">{i.window_24h_until ? formatInstant(i.window_24h_until) : 'مقفول'}</td>
            <td><button type="button" className="link" onClick={() => setOpen(i.family_id)}>فتح</button></td>
          </tr>;
        })}</tbody></DataTable>)}
    {open && <ThreadView key={open} me={me} familyId={open} onClose={() => { setOpen(null); reload(); }} onOpenFamily={onOpenFamily} />}
  </section>;
}

export function ThreadView({ me, familyId, onClose, onOpenFamily }: { me: Me; familyId: string; onClose: () => void; onOpenFamily?: (id: string) => void }) {
  const { resource, reload } = useResource<Thread>('thread:' + familyId, s => api('GET', '/conversations/' + encodeURIComponent(familyId), undefined, s));
  const templates = useResource<{ items: Template[] }>('templates', s => api('GET', '/conversations/templates', undefined, s));
  const stageLabels = useResource<Label[]>('labels:stages', s => loadLabels('stages', s));
  const drafts = useResource<{ items: Draft[] }>('drafts:' + familyId, s => api('GET', '/assistant/families/' + encodeURIComponent(familyId) + '/drafts', undefined, s));
  const ai = useResource<AssistantStatus>('assistant-status', s => api('GET', '/assistant/status', undefined, s));
  const refresh = () => { reload(); drafts.reload(); };
  const { act, busy, Feedback } = useAct(refresh);
  const [text, setText] = useState(''), [tpl, setTpl] = useState(''), [usedDraft, setUsedDraft] = useState<string | null>(null);
  const writable = can(me, 'families.write');
  if (resource.status === 'loading') return <section className="card"><LoadingState /></section>;
  if (resource.status === 'error') return <section className="card"><ErrorState message={resource.message} retry={reload} /></section>;
  if (resource.status !== 'ready') return null;
  const t = resource.data, base = '/conversations/' + encodeURIComponent(familyId);
  const tplList = templates.resource.status === 'ready' ? items(templates.resource.data) : [];
  const chosen = tplList.find(x => x.id === tpl);
  const usBlocked = !!chosen && chosen.category === 'marketing' && t.us_number && !t.window_open;
  const canSendText = t.sending_enabled && !t.text_block && text.trim().length > 0;
  async function send(e: FormEvent) {
    e.preventDefault(); if (busy) return;
    const body = tpl ? { template_id: tpl } : { text: text.trim() };
    const r = await act('POST', base + '/messages', body, 'الرسالة في طابور الإرسال.');
    if (r) { setText(''); setTpl(''); if (usedDraft) { void api('POST', '/assistant/drafts/' + encodeURIComponent(usedDraft) + '/close', { status: 'used' }).catch(() => null); setUsedDraft(null); drafts.reload(); } }
  }
  const aiOn = ai.resource.status === 'ready' && ai.resource.data.enabled;
  const draftList = drafts.resource.status === 'ready' ? items(drafts.resource.data) : [];
  return <section className="card convo-thread" aria-labelledby="thread-h">
    <div className="screen-heading"><div><h3 id="thread-h"><NameText>{t.family.parent_name}</NameText></h3>
      {t.phone && <bdi dir="ltr" className="hint">{t.phone}</bdi>} {t.family.contact_opt_out && <StatusBadge>عدم التواصل</StatusBadge>}
      <p className="hint">{t.window_open ? `نافذة الرد مفتوحة لحد ${formatInstant(t.window?.window_72h_until && t.window.window_72h_until > (t.window.window_24h_until ?? '') ? t.window.window_72h_until : t.window?.window_24h_until)}` : 'نافذة الرد مقفولة: قوالب بس.'}{t.us_number && ' · رقم أمريكي: ممنوع القوالب التسويقية برّا نافذة الرد.'}</p></div>
      <div className="screen-actions">{onOpenFamily && <button type="button" className="link" onClick={() => onOpenFamily(familyId)}>فتح بطاقة الأسرة</button>}<button type="button" className="link" onClick={refresh}>تحديث</button><button type="button" className="link" onClick={onClose}>قفل</button></div></div>

    {(t.family.priority_suggested || (writable && aiOn)) && <div className="convo-priority">
      {t.family.priority&&<span>الأولوية الحالية: {PRIORITY[t.family.priority] ?? t.family.priority}</span>}
      {t.family.priority_suggested && <><span> · المساعد بيقترح: <b>{PRIORITY[t.family.priority_suggested] ?? t.family.priority_suggested}</b>{t.family.priority_suggested_reason && ` (${t.family.priority_suggested_reason})`}</span>
        {writable && <><button type="button" className="link" disabled={busy} onClick={() => void act('POST', '/families/' + encodeURIComponent(familyId) + '/priority-suggestion', { decision: 'accept', expected_updated_at: t.family.updated_at }, 'اتغيرت الأولوية.')}>اعتماد</button>
          <button type="button" className="link" disabled={busy} onClick={() => void act('POST', '/families/' + encodeURIComponent(familyId) + '/priority-suggestion', { decision: 'dismiss', expected_updated_at: t.family.updated_at }, 'اتجاهل الاقتراح.')}>تجاهل</button></>}</>}
      {writable && aiOn && <button type="button" className="link" disabled={busy} onClick={() => void act('POST', '/assistant/families/' + encodeURIComponent(familyId) + '/priority', {}, 'اتطلب اقتراح أولوية. حدّث بعد شوية.')}>اطلب اقتراح أولوية</button>}
    </div>}

    <ol className="convo-messages">{(t.messages ?? []).length === 0 && <li className="hint">مفيش رسايل.</li>}
      {(t.messages ?? []).map(m => <li key={m.id} className={m.direction === 'in' ? 'in' : 'out'}>
        <bdi dir="auto">{m.body ?? 'مرفق بدون نص'}</bdi>
        <small>{formatInstant(m.at)}{m.direction === 'out' && ` · ${MESSAGE_STATUS[m.status] ?? 'مش معروف'}`}{m.category && ` · ${CATEGORY_LABELS[m.category] ?? m.category}`}{m.broadcast_id && ' · إرسال لشريحة'}{m.error_code && ` · ${blockText(m.error_code)}`}</small>
      </li>)}</ol>

    {writable && <>
      {!t.sending_enabled && <p className="hint">الإرسال مقفول لحد ما المالك يربط respond.io ويفعّل الإرسال من الإعدادات.</p>}
      <form noValidate className="convo-send" onSubmit={send}>
        <label>قالب<select value={tpl} disabled={busy} onChange={e => setTpl(e.target.value)}><option value="">رسالة حرة</option>{tplList.map(x => <option key={x.id} value={x.id} disabled={!x.provider_name}>{templateLabel(x, stageLabels.resource.status === 'ready' ? stageLabels.resource.data : null)}{!x.provider_name ? ' (مش مربوط)' : ''}</option>)}</select></label>
        {tpl ? <p className="hint"><bdi dir="auto">{chosen?.body}</bdi></p> : <label>الرسالة<textarea value={text} maxLength={4000} rows={3} disabled={busy} onChange={e => setText(e.target.value)} /></label>}
        {!tpl && t.text_block && <p className="hint" role="note">ممنوع رسالة حرة: {blockText(t.text_block)}</p>}
        {usBlocked && <p className="hint" role="note">{blockText('us_marketing_block')}</p>}
        <button type="submit" disabled={busy || !t.sending_enabled || (tpl ? usBlocked || t.family.contact_opt_out : !canSendText)}>إرسال</button>
      </form>
      {aiOn && <div className="convo-drafts"><h4>مسودات المساعد</h4><p className="hint">المساعد بيكتب مسودة بس. مفيش حاجة بتتبعت إلا لما تراجعها وتضغط إرسال.</p>
        <button type="button" className="link" disabled={busy} onClick={() => void act('POST', '/assistant/families/' + encodeURIComponent(familyId) + '/drafts', {}, 'اتطلبت مسودة. حدّث بعد شوية.')}>اكتبلي مسودة متابعة</button>
        {draftList.map(d => <div key={d.id} className="sales-row"><div>{d.status === 'pending' ? <span className="hint">بتتكتب…</span> : d.status === 'failed' ? <span className="hint">المساعد معرفش يكتب مسودة.</span> : <bdi dir="auto">{d.body}</bdi>}</div>
          <div className="screen-actions">{d.status === 'ready' && d.body && <button type="button" className="link" disabled={busy} onClick={() => { setTpl(''); setText(d.body ?? ''); setUsedDraft(d.id); }}>استخدمها</button>}
            {d.status !== 'pending' && <button type="button" className="link" disabled={busy} onClick={() => void act('POST', '/assistant/drafts/' + encodeURIComponent(d.id) + '/close', { status: 'dismissed' }, 'اتشالت المسودة.')}>شيلها</button>}</div></div>)}
      </div>}
    </>}
    <Feedback />
  </section>;
}
