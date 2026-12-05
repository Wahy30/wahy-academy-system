// نظرة عامة على الربطات في شاشة الإعدادات (للمالك بس): كارت لكل ربط موجود فعلًا في السيستم بحالته الحالية،
// و«إدارة» بتفتح شاشة الربط نفسها. الحالة بتتقرا من نفس endpoints الحالة (قراءة بس، من غير أي قيمة سرية).
import { api } from '../../../web/api';
import { useResource, type Resource } from '../../../web/useResource';
import { formatDate, formatInstant } from '../../../web/format';

export type IntegrationKey = 'respondio' | 'metaSpend' | 'metaCapi' | 'paypal' | 'gmail' | 'drive';
export type Tone = 'ok' | 'warn' | 'off' | 'error';
export interface Health { tone: Tone; label: string; detail?: string }

const has = (v: unknown, k: string): v is Record<string, unknown> => typeof v === 'object' && v !== null && k in v;
const str = (v: unknown) => (typeof v === 'string' ? v : null);
const when = (v: unknown) => { const s = str(v); return s ? formatInstant(s) : null; };

/** حالة كل ربط من رد الـ endpoint بتاعه. أي رد ناقص أو غريب = «غير متاح» بدل ما الشاشة تقع. */
export const HEALTH: Record<IntegrationKey, (d: unknown) => Health> = {
  respondio: (d) => {
    if (!has(d, 'configured')) return unknown();
    if (d.key_available === false) return { tone: 'error', label: 'مفتاح التشفير مش متاح على السيستم' };
    if (!d.configured) return { tone: 'off', label: 'مش مربوط' };
    if (d.test_status === 'failed') return { tone: 'error', label: 'مش قادر أتصل', detail: when(d.tested_at) ?? undefined };
    if (d.test_status === 'testing') return { tone: 'warn', label: 'جاري الاختبار' };
    if (d.test_status !== 'connected') return { tone: 'warn', label: 'محفوظ، لسه ما اتختبرش' };
    const rejected = str(d.last_webhook_rejected_at), last = str(d.last_webhook_at);
    if (rejected && (!last || rejected > last)) return { tone: 'error', label: 'آخر إشعار تلقائي اترفض', detail: when(rejected) ?? undefined };
    return { tone: 'ok', label: d.sending_enabled ? 'شغال · الإرسال متفعل' : 'شغال · الإرسال مقفول', detail: last ? 'آخر رسالة داخلة ' + when(last) : 'لسه مفيش رسايل داخلة' };
  },
  metaSpend: (d) => {
    if (!has(d, 'connection_status')) return unknown();
    const s = d.connection_status;
    if (s === 'connected') return { tone: 'ok', label: 'الاتصال اتختبر', detail: d.pull_status === 'failed' ? 'آخر سحب للصرف فشل' : undefined };
    if (s === 'failed' || s === 'key_unavailable') return { tone: 'error', label: s === 'failed' ? 'مش قادر أتصل' : 'مفتاح التشفير مش متاح على السيستم' };
    if (s === 'not_configured') return { tone: 'off', label: 'مش مربوط' };
    return { tone: 'warn', label: s === 'testing' ? 'جاري الاختبار' : s === 'deployment_pending' ? 'مستني تفعيل السحب عند النشر' : 'محفوظ، لسه ما اتختبرش' };
  },
  metaCapi: (d) => {
    if (!has(d, 'configured')) return unknown();
    if (d.key_available === false) return { tone: 'error', label: 'مفتاح التشفير مش متاح على السيستم' };
    if (!d.configured) return { tone: 'off', label: 'مش مربوط' };
    if (d.test_status === 'failed') return { tone: 'error', label: 'مش قادر أتصل' };
    if (d.test_status !== 'connected') return { tone: 'warn', label: d.test_status === 'testing' ? 'جاري الاختبار' : 'محفوظ، لسه ما اتختبرش' };
    const ev = has(d, 'events') && typeof d.events === 'object' && d.events ? (d.events as Record<string, unknown>) : {};
    const failed = typeof ev.failed === 'number' ? ev.failed : 0;
    if (failed > 0) return { tone: 'error', label: `${failed} حدث فشل في الإرسال لميتا` };
    if (!d.capi_enabled) return { tone: 'warn', label: 'متصل · الإرسال مقفول' };
    return { tone: 'ok', label: 'شغال · بيبعت التحويلات', detail: when(ev.last_sent_at) ? 'آخر إرسال ' + when(ev.last_sent_at) : undefined };
  },
  paypal: (d) => {
    if (!has(d, 'configured')) return unknown();
    if (d.key_available === false) return { tone: 'error', label: 'مفتاح التشفير مش متاح على السيستم' };
    if (!d.configured) return { tone: 'off', label: 'مش مربوط' };
    const mode = d.mode === 'live' ? 'حقيقي (Live)' : 'تجربة (Sandbox)';
    if (d.test_status === 'failed') return { tone: 'error', label: 'مش قادر أتصل', detail: mode };
    if (d.test_status !== 'connected') return { tone: 'warn', label: 'محفوظ، لسه ما اتختبرش', detail: mode };
    return { tone: d.enabled ? 'ok' : 'warn', label: d.enabled ? 'شغال' : 'متصل ومش متفعل', detail: mode };
  },
  gmail: (d) => {
    if (!has(d, 'linked')) return unknown();
    if (d.key_available === false) return { tone: 'error', label: 'مفتاح التشفير مش متاح على السيستم' };
    if (str(d.error)) return { tone: 'error', label: 'الربط محتاج يتعمل تاني' };
    if (d.linking) return { tone: 'warn', label: 'بنكمل الربط…' };
    if (!d.linked) return { tone: 'off', label: d.client_saved ? 'مفتاح التطبيق محفوظ · لسه مش مربوط' : 'مش مربوط' };
    if (d.test_status === 'failed') return { tone: 'error', label: 'آخر اختبار إرسال فشل' };
    return { tone: 'ok', label: 'مربوط', detail: str(d.from_address) ? 'بيبعت من ' + d.from_address : undefined };
  },
  drive: (d) => {
    if (!has(d, 'link') || typeof d.link !== 'object' || !d.link) return unknown();
    const link = d.link as Record<string, unknown>, last = has(d, 'last') && d.last && typeof d.last === 'object' ? (d.last as Record<string, unknown>) : null;
    if (str(link.error)) return { tone: 'error', label: 'الربط محتاج يتعمل تاني' };
    if (link.linking) return { tone: 'warn', label: 'بنكمل الربط…' };
    if (!link.linked) return { tone: 'off', label: 'مش مربوط', detail: 'النسخ التلقائي عند Cloudflare شغال لوحده (آخر 30 يوم)' };
    if (last?.status === 'failed') return { tone: 'error', label: 'آخر نسخة فشلت', detail: when(last.finished_at) ?? undefined };
    if (!d.enabled) return { tone: 'warn', label: 'مربوط · النسخ التلقائي مقفول' };
    return { tone: 'ok', label: 'مربوط', detail: last && formatDate(str(last.date), '') ? 'آخر نسخة ' + formatDate(str(last.date)) : 'لسه مفيش نسخة' };
  },
};
function unknown(): Health { return { tone: 'warn', label: 'الحالة مش متاحة' }; }

export const INTEGRATIONS: { key: IntegrationKey; name: string; purpose: string; path: string }[] = [
  { key: 'respondio', name: 'respond.io', purpose: 'محرك المحادثات: الرسايل الداخلة بتعمل بطاقات للأسر، والإرسال من خلاله.', path: '/conversations/connection' },
  { key: 'metaSpend', name: 'صرف إعلانات ميتا', purpose: 'سحب صرف الحساب الدولاري يوميًا (قراءة بس).', path: '/meta/connection' },
  { key: 'metaCapi', name: 'ربط التحويلات مع ميتا والجماهير', purpose: 'بيبعت لميتا مين اتأهل وحضر ودفع فعلًا، مشفّر ومن غير بيانات الطفل.', path: '/meta/capi' },
  { key: 'paypal', name: 'PayPal', purpose: 'روابط دفع لفواتير الدولار. مفيش بيانات بطاقة دفع بتعدي على السيستم.', path: '/paylinks/connection' },
  { key: 'gmail', name: 'Gmail', purpose: 'إرسال الإيميلات من حساب الأكاديمية (صلاحية إرسال بس).', path: '/email/connection' },
  { key: 'drive', name: 'Google Drive', purpose: 'نسخة احتياطية مشفرة فوق نسخ Cloudflare التلقائي.', path: '/settings/backup' },
];

const TONE_LABEL: Record<Tone, string> = { ok: 'شغال', warn: 'محتاج متابعة', off: 'مش مربوط', error: 'فيه مشكلة' };

function IntegrationCard({ item, selected, onManage }: { item: (typeof INTEGRATIONS)[number]; selected: boolean; onManage: () => void }) {
  const { resource, reload } = useResource<unknown>('integration-health:' + item.key, (s) => api('GET', item.path, undefined, s));
  const health = cardHealth(item.key, resource);
  return <article className={`integration-card tone-${health?.tone ?? 'loading'}`} aria-labelledby={`int-${item.key}`} data-selected={selected || undefined}>
    <header><h4 id={`int-${item.key}`}><bdi dir="auto">{item.name}</bdi></h4>
      {health ? <span className="integration-chip" title={TONE_LABEL[health.tone]}><span aria-hidden="true" className="dot" />{health.label}</span> : <span className="integration-chip" role="status">جاري التحميل…</span>}
    </header>
    <p className="hint">{item.purpose}</p>
    {resource.status === 'error' && <p className="integration-detail" role="alert">{resource.message} <button type="button" className="link" onClick={reload}>حاول تاني</button></p>}
    {health?.detail && <p className="integration-detail">{health.detail}</p>}
    <button type="button" className={selected ? 'billing-secondary' : undefined} aria-pressed={selected} aria-label={`إدارة ربط ${item.name}`} onClick={onManage}>{selected ? 'مفتوح تحت' : 'إدارة'}</button>
  </article>;
}
function cardHealth(key: IntegrationKey, r: Resource<unknown>): Health | null {
  if (r.status === 'ready') return HEALTH[key](r.data);
  if (r.status === 'error') return { tone: 'error', label: 'معرفتش أقرا الحالة' };
  return null;
}

export function IntegrationsOverview({ selected, onSelect }: { selected: IntegrationKey | null; onSelect: (k: IntegrationKey) => void }) {
  return <section className="integrations-overview" aria-labelledby="integrations-h">
    <header><h3 id="integrations-h">الربط مع الخدمات الخارجية</h3>
      <p className="hint">كل بيانات الربط بتتحفظ مشفرة ومبترجعش للشاشة تاني. «اختبار الاتصال» بيشتغل في الخلفية، فممكن تاخد دقيقة.</p></header>
    <div className="integrations-grid">{INTEGRATIONS.map((it) => <IntegrationCard key={it.key} item={it} selected={selected === it.key} onManage={() => onSelect(it.key)} />)}</div>
  </section>;
}
