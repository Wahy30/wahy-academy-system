import { useState, type FormEvent } from 'react';
import { META_SPEND_MAX_DAYS, validMetaSpendPeriod, type MetaConnectionStatus, type MetaSpendPeriod } from '../../../contracts/meta-connection';
import { api } from '../../../web/api';
import { ErrorState, LoadingState, ltrIsolate } from '../../../web/components';
import { formatDate } from '../../../web/format';
import { useMutation } from '../../../web/useMutation';
import { useResource } from '../../../web/useResource';
import { Money } from './parts';

type SyncStatus = MetaConnectionStatus & {days: {date: string; spend: number}[]};
type Snapshot = {date: string; requested_at: string; spend: number | null};

function MetaPeriodReport({connected}: {connected: boolean}) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [filters, setFilters] = useState<{from: string; to: string} | null>(null);
  const query = filters ? new URLSearchParams(filters).toString() : null;
  const report = useResource(connected ? query : null, signal =>
    api<MetaSpendPeriod>('GET', '/meta/spend/period?' + query, undefined, signal));
  const data = report.resource.status === 'ready' ? report.resource.data : null;
  const busy = report.resource.status === 'loading';
  const invalid = !!from && !!to && !validMetaSpendPeriod(from, to);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!connected || busy || !validMetaSpendPeriod(from, to)) return;
    if (filters?.from === from && filters.to === to) report.reload();
    else setFilters({from, to});
  }

  return <section aria-label="تقرير صرف Meta">
    <h4>صرف Meta خلال فترة</h4>
    <form noValidate onSubmit={submit} className="billing-fields">
      <label>من تاريخ<input type="date" dir="ltr" required value={from}
        onChange={event => setFrom(event.target.value)}/></label>
      <label>إلى تاريخ<input type="date" dir="ltr" required value={to} min={from || undefined}
        onChange={event => setTo(event.target.value)}/></label>
      <p className="hint">التاريخين محسوبين ضمن الفترة بتوقيت الحساب الإعلاني. الحد الأقصى {META_SPEND_MAX_DAYS} يوم.</p>
      <button type="submit" className="primary-action" disabled={!connected || busy || invalid || !from || !to}>
        {busy ? 'جاري جلب التقرير…' : 'عرض تقرير Meta'}
      </button>
    </form>
    {invalid && <p role="alert">اختار فترة صحيحة بحد أقصى {META_SPEND_MAX_DAYS} يوم.</p>}
    {report.resource.status === 'error' && (report.resource.code === 'validation'
      ? <p role="alert">راجع التواريخ. نهاية الفترة لازم تكون في يوم الحساب الحالي أو قبله.</p>
      : <ErrorState message="تعذر جلب تقرير الفترة من Meta." retry={report.reload}/>)}
    {data && <>
      <div className="expense-total" role="status">
        <span>{formatDate(data.from, '') && formatDate(data.to, '') ? <>الإنفاق المتاح من {ltrIsolate(formatDate(data.from))} إلى {ltrIsolate(formatDate(data.to))}</> : 'الإنفاق المتاح'}</span>
        {data.total_minor === null ? <span>Meta ما رجّعتش أرقام صرف للفترة دي.</span> :
          <Money amount={data.total_minor} currency="USD"/>}
      </div>
      {data.requested_to && data.requested_to > data.to && <p className="note" role="status">
        اخترت {formatDate(data.requested_to)}. حساب Meta لسه في يوم {formatDate(data.to)}، فالتقرير لحد اليوم ده.
      </p>}
      {data.to === data.account_today && <p className="hint">الفترة تشمل اليوم الجاري. رقمه تقديري وقابل للتحديث.</p>}
      {data.days.some(day => day.spend === null) && <p className="hint">الأيام اللي Meta ما رجّعتش لها بيانات تظهر «غير متاح».</p>}
      <dl className="expense-values">{data.days.map(day =>
        <div key={day.date}><dt>{formatDate(day.date)}</dt><dd>{day.spend === null ? 'غير متاح' :
          <Money amount={day.spend} currency="USD"/>}</dd></div>
      )}</dl>
    </>}
  </section>;
}

export function MetaSpend() {
  const [request, setRequest] = useState(0);
  const sync = useResource('meta-spend-sync', async signal => {
    const status = await api<SyncStatus>('GET', '/meta/spend/sync', undefined, signal);
    if (!Array.isArray(status?.days)) throw new Error('Invalid Meta spend status');
    return status;
  });
  const snapshot = useResource(request ? String(request) : null, signal =>
    api<Snapshot>('POST', '/meta/spend/snapshot', {}, signal));
  const data = sync.resource.status === 'ready' ? sync.resource.data : null;
  const enabled = data?.connection_status === 'connected' &&
    !['deployment pending', 'blocked: accounting cutover'].includes(data.pull_status);

  return <section className="billing-panel">
    <header className="billing-panel-heading">
      <h3>الصرف المسحوب من Meta</h3>
      <p>الحساب الدولاري. السحب اليومي يحفظ الصرف عن اليوم المكتمل بتوقيت الحساب الإعلاني.</p>
    </header>
    {sync.resource.status === 'loading' && <LoadingState/>}
    {sync.resource.status === 'error' && <ErrorState message={sync.resource.message} retry={sync.reload}/>}
    {data && <>
      {!enabled && <p>السحب غير متاح حاليًا. راجع حالة ربط Meta في الإعدادات.</p>}
      <div className="screen-actions">
        <button type="button" className="primary-action" disabled={!enabled || snapshot.resource.status === 'loading'}
          onClick={() => setRequest(value => value + 1)}>
          {snapshot.resource.status === 'loading' ? 'جاري السحب…' : 'اسحب الآن'}
        </button>
        <button type="button" className="billing-secondary" onClick={sync.reload}>تحديث السجل اليومي</button>
      </div>
      <p className="hint">صرف اليوم الجاري تقديري حسب أحدث أرقام متاحة من Meta وقد يتأخر تحديثه. يظهر هنا لحين إغلاق اليوم.</p>
      {snapshot.resource.status === 'error' && <ErrorState message="تعذر جلب صرف اليوم الجاري من Meta." retry={snapshot.reload}/>}
      {snapshot.resource.status === 'ready' && <div role="status" className="expense-total">
        <span>صرف اليوم الجاري · {formatDate(snapshot.resource.data.date)}</span>
        {snapshot.resource.data.spend === null ? <span>لا توجد بيانات متاحة لهذا اليوم بعد.</span> :
          <Money amount={snapshot.resource.data.spend} currency="USD"/>}
        <span>وقت الطلب {new Date(snapshot.resource.data.requested_at).toLocaleTimeString('ar-EG', {
          timeZone: 'Africa/Cairo', hour: 'numeric', minute: '2-digit',
        })} بتوقيت القاهرة</span>
      </div>}
      <MetaPeriodReport connected={data.connection_status === 'connected'}/>
      <h4>الأيام المكتملة</h4>
      {data.days.length ? <dl className="expense-values">{data.days.map(day =>
        <div key={day.date}><dt>{formatDate(day.date)}</dt><dd><Money amount={day.spend} currency="USD"/></dd></div>
      )}</dl> : <p>لسه مفيش صرف محفوظ من السحب اليومي.</p>}
    </>}
  </section>;
}

export function AddManualAdAccount({onAdded, reload}: {
  onAdded: (id: string) => void;
  reload: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [id, setId] = useState('');
  const mutation = useMutation();
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const accountId = id.trim().replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x660));
    if (!/^(act_)?[0-9]{8,32}$/.test(accountId)) return;
    const result = await mutation.run(signal => api<{account_id: string}>(
      'POST', '/billing/ad-spend/accounts', {account_id: accountId}, signal,
    ));
    if (result.status === 'success') {
      onAdded(result.data.account_id);
      setOpen(false);
      setId('');
    }
    if (result.status === 'uncertain' || result.status === 'error' && result.code === 'conflict') reload();
  }
  return <div>
    <button type="button" className="billing-secondary" aria-expanded={open} disabled={mutation.pending}
      onClick={() => setOpen(value => !value)}>إضافة حساب إعلاني</button>
    {open && <form noValidate onSubmit={save} className="billing-fields">
      <label>معرّف حساب Meta المصري
        <input dir="ltr" inputMode="numeric" maxLength={36} required value={id}
          pattern="(act_)?[0-9٠-٩]{8,32}" onChange={event => setId(event.target.value)} disabled={mutation.pending}/>
      </label>
      <p>العملة جنيه مصري (EGP). تقدر تسجّل الصرف يدويًا بعد حفظ الحساب.</p>
      <button type="submit" className="primary-action" disabled={mutation.pending || mutation.uncertain}>
        {mutation.pending ? 'جاري الحفظ…' : 'حفظ الحساب'}
      </button>
      {mutation.message && <p role="alert">{mutation.message}</p>}
      {mutation.uncertain && <button type="button" className="billing-secondary" onClick={mutation.resetAfterReview}>
        راجعت قائمة الحسابات
      </button>}
    </form>}
  </div>;
}
