// زرار المساعد العائم: شات بيقرا من بيانات السيستم بأدوات قراءة بصلاحية المستخدم.
// الرد بيتكتب في الخلفية (job) والواجهة بتتابعه؛ مفيش اتصال بالموديل جوه الطلب.
import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api, errorText } from '../../../web/api';
import './assistantChat.css';

interface Msg { id: string; question: string; answer: string | null; status: 'pending' | 'ready' | 'failed'; created_at: string; updated_at?: string }
const ERR: Record<string, string> = { assistant_disabled: 'المساعد مقفول. المالك أو الإدارة يفعّلوه من الإعدادات.', assistant_daily_limit: 'الحد اليومي للمساعد خلص. يرجع بكرة.', assistant_busy: 'استنى الرد اللي قبله يخلص.' };
const SUGGESTIONS = ['كام بطاقة في كل مرحلة؟', 'كام تجربة الأسبوع اللي فات؟', 'مهامي المفتوحة إيه؟', 'إزاي أضيف أسرة جديدة؟'];
const TZ = 'Africa/Cairo';
const dayKey = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(iso));
const timeText = (iso: string) => new Intl.DateTimeFormat('ar-EG', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
function dayLabel(iso: string) {
  const k = dayKey(iso), today = dayKey(new Date().toISOString()), y = dayKey(new Date(Date.now() - 86_400_000).toISOString());
  if (k === today) return 'النهارده';
  if (k === y) return 'امبارح';
  return new Intl.DateTimeFormat('ar-EG', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(iso));
}

/** تنسيق بسيط وآمن للرد: **عريض** وقوائم بنقط أو أرقام (عناصر React، مفيش HTML خام). */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) => part.startsWith('**') && part.endsWith('**') && part.length > 4 ? <strong key={i}>{part.slice(2, -2)}</strong> : <Fragment key={i}>{part}</Fragment>);
}
function Rich({ text }: { text: string }) {
  const blocks: ReactNode[] = []; let list: { ordered: boolean; items: string[] } | null = null;
  const flush = () => { if (list) { const L = list.ordered ? 'ol' : 'ul'; blocks.push(<L key={blocks.length}>{list.items.map((t, i) => <li key={i}>{inline(t)}</li>)}</L>); list = null; } };
  for (const raw of text.split('\n')) {
    const line = raw.trim(), b = line.match(/^[-*•]\s+(.*)$/), o = line.match(/^(?:\d+|[٠-٩]+)[.)]\s+(.*)$/);
    if (b || o) { const ordered = !!o; if (!list || list.ordered !== ordered) { flush(); list = { ordered, items: [] }; } list.items.push((b ?? o)![1]!); continue; }
    flush();
    if (line) blocks.push(<p key={blocks.length}>{inline(line.replace(/^#+\s*/, ''))}</p>);
  }
  flush();
  return <>{blocks}</>;
}

const Sparkle = () => <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M12 2l1.9 5.6L19.5 9.5l-5.6 1.9L12 17l-1.9-5.6L4.5 9.5l5.6-1.9L12 2zm7 11l.95 2.55L22.5 16.5l-2.55.95L19 20l-.95-2.55L15.5 16.5l2.55-.95L19 13z" /></svg>;
const SendIcon = () => <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M3.4 20.4L21 12 3.4 3.6 3.39 10.2 15 12 3.39 13.8z" transform="scale(-1,1) translate(-24,0)" /></svg>;
const TrashIcon = () => <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M9 3h6l1 2h4v2H4V5h4l1-2zm-3 6h12l-1 12H7L6 9z" /></svg>;
const CloseIcon = () => <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M18.3 5.7L12 12l6.3 6.3-1.4 1.4L10.6 13.4 4.3 19.7 2.9 18.3 9.2 12 2.9 5.7 4.3 4.3l6.3 6.3 6.3-6.3z" /></svg>;

export function AssistantChat({ page }: { page: string }) {
  const [open, setOpen] = useState(false), [items, setItems] = useState<Msg[]>([]), [text, setText] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null), polls = useRef(0);
  const load = async () => { try { const r = await api<{ items: Msg[] }>('GET', '/assistant/chat'); setItems(r.items ?? []); } catch (e) { setError(errorText(e)); } };
  useEffect(() => { if (open) { setError(null); void load(); setTimeout(() => input.current?.focus(), 50); } }, [open]);
  const pending = items.some(m => m.status === 'pending');
  useEffect(() => {
    if (!open || !pending) { polls.current = 0; return; }
    if (polls.current > 80) return;
    const t = setTimeout(() => { polls.current++; void load(); }, polls.current < 20 ? 1200 : 3000);
    return () => clearTimeout(t);
  }, [open, pending, items]);
  useEffect(() => { const el = list.current; if (el) el.scrollTop = el.scrollHeight; }, [items, open]);
  useEffect(() => { const el = input.current; if (el) { el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 120) + 'px'; } }, [text]);
  async function ask(q: string) {
    q = q.trim(); if (!q || busy || pending) return;
    setBusy(true); setError(null);
    const temp: Msg = { id: 'tmp', question: q, answer: null, status: 'pending', created_at: new Date().toISOString() };
    setItems(xs => [...xs, temp]); setText('');
    try { await api('POST', '/assistant/chat', { question: q, page }, undefined, ERR); await load(); }
    catch (err) { setItems(xs => xs.filter(x => x.id !== 'tmp')); setText(q); setError(errorText(err)); }
    finally { setBusy(false); }
  }
  const send = (e: FormEvent) => { e.preventDefault(); void ask(text); };
  async function clear() {
    if (!window.confirm('حذف المحادثة مع المساعد؟')) return;
    try { await api('POST', '/assistant/chat/clear', {}); setItems([]); } catch (err) { setError(errorText(err)); }
  }
  let lastDay = '';
  return <div className={open ? 'assistant-chat is-open' : 'assistant-chat'} dir="rtl">
    {open && <section className="assistant-panel" role="dialog" aria-label="مساعد وحي">
      <header className="assistant-head">
        <span className="assistant-avatar"><Sparkle /></span>
        <div className="assistant-title"><strong>مساعد وحي</strong><span><i className="assistant-dot" />{pending ? 'بيكتب…' : 'بيقرا من بيانات السيستم حسب صلاحيتك'}</span></div>
        <button type="button" className="assistant-icon" aria-label="حذف المحادثة" title="حذف المحادثة" onClick={() => void clear()} disabled={items.length === 0}><TrashIcon /></button>
        <button type="button" className="assistant-icon" aria-label="قفل" title="قفل" onClick={() => setOpen(false)}><CloseIcon /></button>
      </header>
      <div className="assistant-list" ref={list} aria-live="polite">
        {items.length === 0 && <div className="assistant-welcome">
          <span className="assistant-avatar big"><Sparkle /></span>
          <h4>أهلًا! أنا مساعد وحي</h4>
          <p>اسألني عن أي حاجة في السيستم: أسرة معينة، أرقام المراحل والتجارب، الإيراد، مهامك، أو إزاي تعمل حاجة.</p>
          <div className="assistant-chips">{SUGGESTIONS.map(s => <button key={s} type="button" onClick={() => void ask(s)}>{s}</button>)}</div>
        </div>}
        {items.map(m => {
          const d = dayKey(m.created_at), sep = d !== lastDay; lastDay = d;
          return <Fragment key={m.id}>
            {sep && <div className="assistant-day"><span>{dayLabel(m.created_at)}</span></div>}
            <div className="assistant-row me"><div className="assistant-bubble me"><bdi dir="auto">{m.question}</bdi><time dateTime={m.created_at}>{timeText(m.created_at)}</time></div></div>
            <div className="assistant-row bot">
              {m.status === 'pending' ? <div className="assistant-bubble bot typing" aria-label="المساعد بيكتب"><span /><span /><span /></div>
                : <div className={m.status === 'failed' ? 'assistant-bubble bot failed' : 'assistant-bubble bot'}>
                  {m.status === 'failed' ? <p>معرفتش أرد دلوقتي. جرّب تاني بعد شوية.</p> : <div dir="auto" className="assistant-rich"><Rich text={m.answer ?? ''} /></div>}
                  <time dateTime={m.updated_at ?? m.created_at}>{timeText(m.updated_at ?? m.created_at)}</time></div>}
            </div>
          </Fragment>;
        })}
      </div>
      {error && <p role="alert" className="assistant-error">{error}</p>}
      <form noValidate className="assistant-input" onSubmit={send}>
        <textarea ref={input} rows={1} maxLength={1000} value={text} placeholder={pending ? 'استنى الرد…' : 'اكتب رسالتك…'} disabled={busy} onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void ask(text); } }} aria-label="رسالتك للمساعد" />
        <button type="submit" className="assistant-send" aria-label="إرسال" disabled={busy || pending || !text.trim()}><SendIcon /></button>
      </form>
    </section>}
    <button type="button" className="assistant-fab" aria-label={open ? 'قفل مساعد وحي' : 'مساعد وحي'} aria-expanded={open} onClick={() => setOpen(o => !o)}>{open ? <CloseIcon /> : <Sparkle />}</button>
  </div>;
}
