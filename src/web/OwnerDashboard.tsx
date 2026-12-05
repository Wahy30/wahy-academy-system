// لوحة المالك (شكل Stitch الكثيف — قرار أحمد 30 نوفمبر 2026). القاعدة: كل رقم هنا جاي من نفس دالة التحميل ونفس الفلاتر الافتراضية
// اللي بتستخدمها شاشة التفاصيل بتاعته، ومن غير أي حساب منفصل — فالرقم هنا = الرقم اللي هتلاقيه لما تفتح بطاقة الأسرة.
// أي حاجة السيستم مبيغذيهاش لسه بتظهر في «مؤشرات لسه مش متاحة» من غير أرقام.
import './ownerDashboard.css';
import type { ReactNode } from 'react';
import type { Me } from './api';
import { ROLE_LABELS } from './api';
import { canOpenPage, type Page } from './access';
import type { PageArgs } from './App';
import { useResource, type Resource } from './useResource';
import { formatDate, formatInstant, invoicesText, todayInCairo } from './format';
import { useDirectory } from './directory';
import { EmptyState, ErrorState, LoadingState } from './components';
import { canReadPeriodReports, canReadReports, canReadRevenueSeries, loadRevenueSeries, canReadSystemHealth, loadFunnel, loadHours, loadMonthly, loadSystemHealth, loadWeekly, previousMonth, type HealthStatus } from '../modules/reports/ui/client';
import { defaultRange, numberText, percentText } from '../modules/reports/ui/ReportComponents';
import { SMALL_SAMPLE_TEXT, isSmallRatio } from '../modules/reports/ui/PeriodReports';
import { FunnelChart, RevenueSeriesChart } from '../modules/reports/ui/OwnerCharts';
import { STAGE_DEFAULT_LABELS } from '../modules/reports/ui/FunnelReport';
import { canReadOverdue, loadOverdue, overdueSummary } from '../modules/billing/ui/overdue-client';
import { Money } from '../modules/billing/ui/parts';
import { listSubscriptions, readSubscriptions } from '../modules/subscriptions/ui/client';
import { defaultSubscriptions } from '../modules/subscriptions/ui/validation';
import { canReadTasks, listTasks, taskLabel } from '../modules/tasks/ui/client';
import type { StageKey } from '../contracts/types';

type Nav = (page: Page, args?: PageArgs) => void;

/** نفس الاستعلامات اللي بتفتح بيها كل شاشة تفاصيل (مصدّرة عشان اختبار المطابقة يستخدمها هو كمان). */
export const DASHBOARD_SOURCES = {
  hoursMonth: () => todayInCairo().slice(0, 7),                       // HoursReport: الشهر الحالي
  monthlyMonth: () => previousMonth(todayInCairo().slice(0, 7)),      // MonthlyReport: الشهر اللي فات
  funnelRange: () => defaultRange(),                                  // FunnelReport: آخر 30 يوم
  subscriptions: (status: 'active' | 'paused') => ({ ...defaultSubscriptions(), status }), // Subscriptions بفلتر الحالة
  tasks: { status: 'open' as const, scope: '' as const },             // Tasks: الافتراضي «مفتوحة»
};

export const canSeeOwnerDashboard = (me: Me) => me.user.role === 'owner' || me.user.role === 'admin';

/** الويدجتس اللي في تصميم Stitch والسيستم مش قادر يغذيها برقم حقيقي له شاشة تفاصيل. بتظهر من غير أرقام. */
export const DASHBOARD_GAPS: readonly { label: string; why: string }[] = [
  { label: 'مسار الإيرادات الشهرية مقابل الهدف', why: 'مفيش هدف شهري متسجل، ولا سلسلة إيراد شهرية من السيستم.' },
  { label: 'عملات تانية غير الدولار والجنيه: ريال، درهم، يورو', why: 'السيستم بيسجل USD وEGP بس، ومبيجمعش العملات في رقم واحد.' },
];

function useSource<T>(enabled: boolean, key: string, load: (s: AbortSignal) => Promise<T>) {
  return useResource<T>(enabled ? key : null, load);
}
function State<T>({ r, retry, children }: { r: Resource<T>; retry: () => void; children: (d: T) => ReactNode }) {
  if (r.status === 'ready') return <>{children(r.data)}</>;
  if (r.status === 'error') return <ErrorState message={r.message} retry={retry} />;
  return <LoadingState />;
}
function Kpi<T>({ id, label, sub, r, value, open, tone, why }: { id: string; label: string; sub: string; r: Resource<T>; value: (d: T) => ReactNode; open: () => void; tone?: string; why?: (d: T) => string | null }) {
  const reason = r.status === 'ready' && why ? why(r.data) : null;
  return <button type="button" className={'kpi dash-kpi ' + (tone ?? '')} data-kpi={id} onClick={open}>
    <span className="kpi-body"><span className="kpi-label">{label}</span>
      <span className="kpi-value">{r.status === 'ready' ? value(r.data) : r.status === 'error' ? <span className="dash-unavailable">معرفتش أحمّل. حدّث الصفحة وجرّب تاني.</span> : '…'}</span>
      <span className="kpi-sub">{reason ?? sub}</span></span>
  </button>;
}
function Panel({ title, hint, action, children, id }: { title: string; hint?: string; action?: ReactNode; children: ReactNode; id: string }) {
  return <section className="dash-panel" aria-labelledby={id}><header><div><h3 id={id}>{title}</h3>{hint && <p className="hint">{hint}</p>}</div>{action}</header>{children}</section>;
}
const HEALTH: Record<HealthStatus, string> = { ok: 'سليم', stale: 'متأخر', failed: 'فيه فشل', unknown: 'مش معروف' };

export function OwnerDashboard({ me, onNavigate }: { me: Me; onNavigate: Nav }) {
  const reports = canReadReports(me), period = canReadPeriodReports(me), overdue = canReadOverdue(me), subs = readSubscriptions(me) && canOpenPage(me, 'subscriptions'), tasks = canReadTasks(me), health = canReadSystemHealth(me);
  const hoursMonth = DASHBOARD_SOURCES.hoursMonth(), monthlyMonth = DASHBOARD_SOURCES.monthlyMonth(), range = DASHBOARD_SOURCES.funnelRange();
  const hours = useSource(reports, 'dash-hours:' + hoursMonth, s => loadHours(me, hoursMonth, s));
  const monthly = useSource(period, 'dash-monthly:' + monthlyMonth, s => loadMonthly(me, monthlyMonth, s));
  const weekly = useSource(period, 'dash-weekly', s => loadWeekly(me, s));
  const funnel = useSource(reports, 'dash-funnel-cohort:' + range.from + range.to, s => loadFunnel(me, range.from, range.to, s, 'first_conversation'));
  const revenueOk = canReadRevenueSeries(me);
  const revenue = useSource(revenueOk, 'dash-revenue-series', s => loadRevenueSeries(me, s));
  const usd = useSource(overdue, 'dash-overdue-usd', s => loadOverdue(me, 'USD', s));
  const egp = useSource(overdue, 'dash-overdue-egp', s => loadOverdue(me, 'EGP', s));
  const active = useSource(subs, 'dash-subs-active', s => listSubscriptions(me, DASHBOARD_SOURCES.subscriptions('active'), s));
  const paused = useSource(subs, 'dash-subs-paused', s => listSubscriptions(me, DASHBOARD_SOURCES.subscriptions('paused'), s));
  const openTasks = useSource(tasks, 'dash-tasks', s => listTasks(me, DASHBOARD_SOURCES.tasks, s));
  const sys = useSource(health, 'dash-health', s => loadSystemHealth(me, s));
  const pausedRows = paused.resource.status === 'ready' ? paused.resource.data.rows : [];
  const dir = useDirectory(me, pausedRows.map(r => r.family_id));
  const date = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date());

  return <div className="owner-dash">
    <section className="home-hero dash-hero">
      <div><h1>أهلًا {me.user.name}</h1><p>{ROLE_LABELS[me.user.role]} · ملخص كل أقسام الأكاديمية. كل بطاقة بتفتح شاشة تفاصيلها بنفس الرقم.</p></div>
      <div className="home-date"><strong>{date}</strong><span>بتوقيت القاهرة</span></div>
    </section>

    <section className="dash-kpis" aria-label="أرقام سريعة">
      {overdue && <Kpi id="overdue" label="المتأخرات" sub="فواتير عدّى ميعادها والمهلة" tone="warn" r={usd.resource} open={() => onNavigate('corrections')}
        value={d => { const u = overdueSummary(d); const e = egp.resource.status === 'ready' ? overdueSummary(egp.resource.data) : null;
          return <span className="dash-money"><span data-value={u.count}>{invoicesText(u.count)} · {u.balance === null ? 'مش متاح' : <Money amount={u.balance} currency="USD" />}</span>{e && e.count > 0 && <small>{e.count} بالجنيه · {e.balance === null ? 'مش متاح' : <Money amount={e.balance} currency="EGP" />}</small>}</span>; }} />}
      {reports && <Kpi id="hours-churn" label="معدل فقد الساعات" sub={'الشهر الحالي ' + hoursMonth + ' · من ساعات بداية الشهر بس (اشتراكات بدأت واتوقفت جواه خارج المعدل)'} tone="warn" r={hours.resource} why={d => d.metrics.hours_churn_percent === null ? 'مش متاح: مفيش ساعات افتتاحية في الشهر ده' : null} open={() => onNavigate('reports', { tab: 'hours' })}
        value={d => <span data-value={numberText(d.metrics.hours_churn_percent)}>{percentText(d.metrics.hours_churn_percent)}</span>} />}
      {period && <Kpi id="conversion" label="اتحوّلوا ÷ حضروا التجربة" sub={'الشهر اللي فات ' + monthlyMonth + '' + (monthly.resource.status === 'ready' && (monthly.resource.data.current.perAttended.percent ?? 0) > 100 ? ' · أكتر من 100%، فيه تسجيل بعد التجربة' : '')} r={monthly.resource} why={d => { const p = d.current.perAttended; return p.percent === null ? 'مش متاح: ملخص الشهر لسه ما اتحسبش، أو مفيش حاضرين يتقسم عليهم' : isSmallRatio(p) ? 'العينة صغيرة (' + numberText(p.numerator) + ' من ' + numberText(p.denominator) + ')، النسبة مش معروضة لحد ما العينة تكبر، زي شاشة التقارير بالظبط' + ((p.percent ?? 0) > 100 ? ' · أكتر من 100%، فيه تسجيل بعد التجربة' : '') : null; }} open={() => onNavigate('reports', { tab: 'monthly' })}
        value={d => { const p = d.current.perAttended; return isSmallRatio(p) ? <span data-value="small">{SMALL_SAMPLE_TEXT}</span> : <span data-value={numberText(p.percent)}>{percentText(p.percent)}</span>; }} />}
      {period && <Kpi id="trials-week" label="تجارب اتحجزت" sub="آخر 7 أيام كاملة" tone="gold" r={weekly.resource} why={d => typeof d.current.funnel.entered.trial_booked !== 'number' ? 'مش متاح: ملخص الأسبوع لسه ما اتحسبش، وبيتحسب من الشغل اليومي. التجارب المحجوزة نفسها شوفها في صفحة التجارب.' : null} open={() => onNavigate('reports', { tab: 'weekly' })}
        value={d => { const f = d.current.funnel.entered; return <span data-value={numberText(f.trial_booked)}>{numberText(f.trial_booked)}</span>; }} />}
      {subs && <Kpi id="active-subs" label="اشتراكات نشطة" sub="اشتراكات نشطة (بتشمل اللي بتبدأ قريب)" tone="info" r={active.resource} open={() => onNavigate('subscriptions', { status: 'active' })}
        value={d => { return <span data-value={d.rows.length}>{d.rows.length}{d.limitReached ? '+' : ''}</span>; }} />}
      {tasks && <Kpi id="open-tasks" label="مهام مفتوحة" sub="محتاجة حد يخلّصها" tone="warn" r={openTasks.resource} open={() => onNavigate('tasks')}
        value={d => { return <span data-value={typeof d.total === 'number' ? d.total : d.rows.length}>{typeof d.total === 'number' ? d.total : (d.next_cursor ? d.rows.length + '+' : d.rows.length)}</span>; }} />}
    </section>

    <div className="dash-grid">
      {revenueOk && <Panel id="dash-revenue-h" title="الإيراد الشهري" hint="صافي المقبوض (بعد المردود) بتاريخ الدفع · آخر 12 شهر بتوقيت القاهرة · كل عملة لوحدها. تقارير الحسابات بتعرض أرقام تانية: الميزان بالمقبوض قبل العكسيات، والأرباح والخسائر بتاريخ إصدار الفاتورة.">
        <State r={revenue.resource} retry={revenue.reload}>{d => <RevenueSeriesChart series={d} />}</State>
      </Panel>}

      {reports && <Panel id="dash-funnel-h" title="قمع التحويل" hint={`بأساس أول محادثة: أسر أول محادثة لها وقعت في الفترة، وكام وصلت لكل مرحلة${formatDate(range.from, '') && formatDate(range.to, '') ? ` · من ${formatDate(range.from)} لحد ${formatDate(range.to)} (مش شامل)` : ''}`} action={<button type="button" className="link" onClick={() => onNavigate('reports', { tab: 'funnel', basis: 'first_conversation' })}>التفاصيل</button>}>
        <State r={funnel.resource} retry={funnel.reload}>{f => !f.available ? <p className="reports-notice" role="status">ملخص الفترة دي لسه بيتحسب. الأرقام مش متاحة، مش صفر.</p>
          : <FunnelChart funnel={f} stageName={k => STAGE_DEFAULT_LABELS[k]} />}</State>
      </Panel>}

      {tasks && <Panel id="dash-tasks-h" title="مهام عاجلة" hint="أول المهام المفتوحة، بنفس ترتيب شاشة المهام" action={<button type="button" className="link" onClick={() => onNavigate('tasks')}>كل المهام</button>}>
        <State r={openTasks.resource} retry={openTasks.reload}>{d => d.rows.length === 0 ? <EmptyState message="مفيش مهام مفتوحة." /> :
          <><ul className="dash-list">{d.rows.slice(0, 6).map(t => <li key={t.id} className={Date.parse(t.due_at) < Date.now() ? 'late' : undefined}><strong>{taskLabel(t)}</strong><span>{Date.parse(t.due_at) < Date.now() ? 'متأخرة · ' : ''}{formatInstant(t.due_at)}</span></li>)}</ul>{d.rows.length > 6 && <p className="hint" data-showing>بيعرض أول 6 من {numberText(d.rows.length)}{d.next_cursor ? '+' : ''} مهمة.</p>}</>}</State>
      </Panel>}

      {subs && <Panel id="dash-paused-h" title="اشتراكات محتاجة متابعة" hint="الاشتراكات الموقوفة مؤقتًا: ميعاد الرجوع بتوقيت القاهرة، ومنطقة الجدول جنبه" action={<button type="button" className="link" onClick={() => onNavigate('subscriptions', { status: 'paused' })}>التفاصيل</button>}>
        <State r={paused.resource} retry={paused.reload}>{d => d.rows.length === 0 ? <EmptyState message="مفيش اشتراكات موقوفة مؤقتًا." /> :
          <div className="screen-table-scroll"><table aria-label="اشتراكات محتاجة متابعة"><thead><tr><th>الأسرة</th><th>الطفل</th><th>منطقة الجدول</th><th>الرجوع المتوقع</th><th>المتفق عليه</th></tr></thead>
            <tbody>{d.rows.slice(0, 8).map(r => <tr key={r.id}><td><bdi>{dir.family(r.family_id)?.parent_name ?? 'أسرة بدون اسم'}</bdi></td><td><bdi>{dir.child(r.family_id, r.child_id) ?? 'طفل بدون اسم'}</bdi></td><td dir="ltr">{r.schedule_tz || 'مش محدد'}</td><td>{formatDate(r.pause_return_date, 'مش محدد')}</td><td>{r.agreed_amount !== undefined && r.currency ? <Money amount={r.agreed_amount} currency={r.currency} /> : 'مش محدد'}</td></tr>)}</tbody></table>{d.rows.length > 8 && <p className="hint" data-showing>بيعرض أول 8 من {numberText(d.rows.length)}{d.limitReached ? '+' : ''} اشتراك.</p>}</div>}</State>
      </Panel>}

      {health && <Panel id="dash-health-h" title="تنبيهات السيستم" hint="المهام المجدولة والأحداث" action={<button type="button" className="link" onClick={() => onNavigate('systemHealth')}>صحة السيستم</button>}>
        <State r={sys.resource} retry={sys.reload}>{h => <ul className="dash-list dash-health">
          {([['المهام الدورية (كل 5 دقايق)', h.cron.every5m.status, HEALTH[h.cron.every5m.status]], ['المهام اليومية', h.cron.daily.status, HEALTH[h.cron.daily.status]], ['الأحداث', h.events.status, HEALTH[h.events.status]], ['المهام المجدولة', h.jobs.status, HEALTH[h.jobs.status]], ['الأرقام اليومية', h.dailyStats.status, HEALTH[h.dailyStats.status]], ['تنبيهات مفتوحة', h.alerts.status, h.alerts.status === 'ok' ? 'سليم' : 'محتاج متابعة']] as [string, HealthStatus, string][]).map(([l, s, label]) =>
            <li key={l} className={'h-' + s}><strong>{l}</strong><span>{label}</span></li>)}
          {h.events.failed !== null && h.events.failed > 0 && <li className="h-failed"><strong>أحداث فشلت نهائيًا</strong><span>{numberText(h.events.failed)}</span></li>}
        </ul>}</State>
      </Panel>}

      <Panel id="dash-gaps-h" title="مؤشرات لسه مش متاحة" hint="موجودة في التصميم، بس السيستم مبيطلعهاش برقم حقيقي لسه، فمش بنعرض أرقام ليها.">
        <ul className="dash-gaps">{DASHBOARD_GAPS.map(g => <li key={g.label}><strong>{g.label}</strong><span>{g.why}</span></li>)}</ul>
      </Panel>
    </div>
  </div>;
}
