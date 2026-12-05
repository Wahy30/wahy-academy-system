import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { advanceApiSession, api, HttpError, onSessionExpired, ROLE_LABELS, type Me } from './api';
import { clearLogoutPending, hasLogoutPending, markLogoutPending } from './logout-pending';
import { accessKey, can, canOpenPage, type Page } from './access';
import { parseHash, toHash, type PageArgs, type RouteState } from './hash-route';
import { dropAllLocalDrafts } from './local-drafts';
import { pageLabel } from './Navigation';
import { ShellBar } from './shell/ShellBar';
import { PanelHost } from './shell/ControlPanel';
import AppLauncher, { DEFAULT_SECTIONS, type LauncherSection } from './AppLauncher';
import { SECTIONS, visibleItems, wipOwner, type SectionKey } from './shell/sections';
import { WipScreen } from './shell/WipScreen';
import { rememberPage, resolveSectionTarget } from './shell/last-page';
// الرئيسية (App Launcher): ست أيقونات بترتيب أحمد من DEFAULT_SECTIONS، مفلترة بالصلاحية، والداشبورد آخر واحدة.
// اختيار قسم بيفتح آخر صفحة صالحة للمستخدم فيه (بند 4 من مواصفة 5 ديسمبر)، مش صفحة ثابتة.
const LAUNCHER_SECTION: Record<string, SectionKey> = { sales: 'sales', accounting: 'accounts', education: 'education', reports: 'reports', settings: 'settings', dashboard: 'dashboard' };
const sectionByKey = (key: SectionKey) => SECTIONS.find(s => s.key === key) ?? SECTIONS[0]!;
function launcherSections(me: Me): LauncherSection[] {
  return DEFAULT_SECTIONS.filter(s => {
    const key = LAUNCHER_SECTION[s.id];
    if (!key || s.id === 'dashboard') return true;
    const sec = sectionByKey(key);
    return canOpenPage(me, sec.home) || visibleItems(me, sec).length > 0;
  });
}
import { Home } from './Home';
import { Login, takeResetLink, type ResetLink } from '../modules/core/ui/Login';
import { Users } from '../modules/core/ui/Users';
import { Settings } from '../modules/core/ui/Settings';
import { isDriveReturn } from '../modules/core/ui/BackupSettings';
import { isGmailReturn } from '../modules/email/ui/GmailConnection';
import { Account } from '../modules/core/ui/Account';
import { Families } from '../modules/families/ui/Families';
import { Pipeline } from '../modules/pipeline/ui/Pipeline';
import { Teachers } from '../modules/teachers/ui/Teachers';
import { Trials } from '../modules/trials/ui/Trials';
import { Subscriptions } from '../modules/subscriptions/ui/Subscriptions';
import { Lessons } from '../modules/subscriptions/ui/Lessons';
import { WeeklySummary } from '../modules/assistant/ui/WeeklySummary';
import { AssistantChat } from '../modules/assistant/ui/AssistantChat';
import { IssueInvoice } from '../modules/billing/ui/invoice/IssueInvoice';
import { FinanceSettings } from '../modules/billing/ui/FinanceSettings';
import { FxRateSettings } from '../modules/billing/ui/FxRateSettings';
import { Corrections } from '../modules/billing/ui/Corrections';
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
import { Tasks } from '../modules/tasks/ui/Tasks';
const Imports = lazy(() => import('../modules/imports/ui/Imports').then(m => ({ default: m.Imports }))); // أداء: الشاشات الثقيلة بتتحمل عند فتحها بس
const ProgressReports = lazy(() => import('../modules/subscriptions/ui/ProgressReports').then(m => ({ default: m.ProgressReports }))); // أداء: الشاشات الثقيلة بتتحمل عند فتحها بس
const Conversations = lazy(() => import('../modules/conversations/ui/Conversations').then(m => ({ default: m.Conversations }))); // أداء: الشاشات الثقيلة بتتحمل عند فتحها بس
const Broadcasts = lazy(() => import('../modules/conversations/ui/Broadcasts').then(m => ({ default: m.Broadcasts }))); // أداء: الشاشات الثقيلة بتتحمل عند فتحها بس
const DecisionMetrics = lazy(() => import('../modules/reports/ui/DecisionMetrics').then(m => ({ default: m.DecisionMetrics }))); // أداء: الشاشات الثقيلة بتتحمل عند فتحها بس
const Billing = lazy(() => import('../modules/billing/ui/Billing').then(m => ({ default: m.Billing }))); // أداء: الشاشات الثقيلة بتتحمل عند فتحها بس
const Expenses = lazy(() => import('../modules/billing/ui/Expenses').then(m => ({ default: m.Expenses }))); // أداء: الشاشات الثقيلة بتتحمل عند فتحها بس
const Payroll = lazy(() => import('../modules/billing/ui/Payroll').then(m => ({ default: m.Payroll }))); // أداء: الشاشات الثقيلة بتتحمل عند فتحها بس
const Prices = lazy(() => import('../modules/billing/ui/Prices').then(m => ({ default: m.Prices }))); // أداء: الشاشات الثقيلة بتتحمل عند فتحها بس
const LedgerReports = lazy(() => import('../modules/billing/ui/LedgerReports').then(m => ({ default: m.LedgerReports }))); // أداء: الشاشات الثقيلة بتتحمل عند فتحها بس
const ExchangeRates = lazy(() => import('../modules/billing/ui/ExchangeRates').then(m => ({ default: m.ExchangeRates }))); // أداء: الشاشات الثقيلة بتتحمل عند فتحها بس
const LedgerAccounts = lazy(() => import('../modules/billing/ui/LedgerAccounts').then(m => ({ default: m.LedgerAccounts }))); // أداء: الشاشات الثقيلة بتتحمل عند فتحها بس
const LedgerTreasury = lazy(() => import('../modules/billing/ui/LedgerTreasury').then(m => ({ default: m.LedgerTreasury }))); // أداء: الشاشات الثقيلة بتتحمل عند فتحها بس
const LedgerAudit = lazy(() => import('../modules/billing/ui/LedgerAudit').then(m => ({ default: m.LedgerAudit }))); // أداء: الشاشات الثقيلة بتتحمل عند فتحها بس
const Reports = lazy(() => import('../modules/reports/ui/Reports').then(m => ({ default: m.Reports }))); // أداء: الشاشات الثقيلة بتتحمل عند فتحها بس
const SystemHealth = lazy(() => import('../modules/reports/ui/SystemHealth').then(m => ({ default: m.SystemHealth }))); // أداء: الشاشات الثقيلة بتتحمل عند فتحها بس

/** فتح شاشة على قسم أو فلتر معين (من كروت لوحة المالك). */
export type { PageArgs } from './hash-route';
function PageContent({ page, me, refresh, familyId, openFamily, openDraftEditor, openInvoice, navigate, args = {} }: { page: Page; me: Me; refresh: () => void; familyId?: string; openFamily: (id: string) => void; openDraftEditor: (familyId: string, draftId?: string) => void; openInvoice: (id: string) => void; navigate: (page: Page, args?: PageArgs) => void; args?: PageArgs }) {
  switch (page) {
    case 'launcher': return <AppLauncher sections={launcherSections(me)} onNavigate={(section) => { const key = LAUNCHER_SECTION[section.id]; if (key) { const t = resolveSectionTarget(me, me.user.id, sectionByKey(key)); navigate(t.page, t.args); } }} />;
    case 'home': return <Home me={me} onNavigate={navigate} />;
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    case 'decisionMetrics': return <><DecisionMetrics /><WeeklySummary /></>;
    case 'reports': return <Reports me={me} initialTab={args.tab} initialBasis={args.basis} />;
    case 'systemHealth': return <SystemHealth me={me} />;
    case 'families': return <Families me={me} initialId={familyId} onOpenInvoice={openInvoice} />;
    case 'pipeline': return <Pipeline me={me} onOpenFamily={openFamily} />;
    case 'teachers': return <Teachers me={me} />;
    case 'trials': return <Trials me={me} />;
    case 'subscriptions': return <Subscriptions me={me} initialStatus={args.status} />;
    case 'lessons': return <Lessons me={me} />;
    case 'progressReports': return <ProgressReports me={me} />;
    case 'conversations': return <Conversations me={me} onOpenFamily={openFamily} />;
    case 'broadcasts': return <Broadcasts me={me} />;
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    case 'billing': return <Billing me={me} initialInvoiceId={familyId} initialTab={args.tab} onOpenDraftEditor={openDraftEditor} onOpenInvoice={openInvoice} />;
    case 'prices': return <Prices me={me} />;
    case 'financeSettings': return <FinanceSettings me={me} />;
    case 'ledgerReports': return <LedgerReports me={me} />;
    case 'exchangeRates': return <ExchangeRates me={me} />;
    case 'ledgerAccounts': return <LedgerAccounts me={me} />;
    case 'ledgerTreasury': return <LedgerTreasury me={me} />;
    case 'fxSettings': return <FxRateSettings me={me} />;
    case 'ledgerAudit': return <LedgerAudit me={me} />;
    case 'corrections': return <Corrections me={me} />;
    // R1 (QA 5 ديسمبر): بعد الإصدار نروح لصفحة الفاتورة الجديدة — الرابط والهيدر يبقوا للفاتورة الصادرة، مش للمسودة القديمة.
    case 'issueInvoice': return <IssueInvoice me={me} initialFamilyId={familyId} initialDraftId={args.draft} onIssued={openInvoice} />;
    case 'expenses': return <Expenses me={me} />;
    case 'payroll': return <Payroll me={me} />;
    case 'payrollRead': return <Payroll me={me} mode="read" />;
    case 'payrollOwn': return <Payroll me={me} mode="own" />;
    case 'tasks': return <Tasks me={me} onOpenFamily={openFamily} />;
    case 'users': return <Users meId={me.user.id} />;
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    case 'settings': return <Settings canEdit={can(me, 'settings.manage')} canManageMeta={me.user.role==='owner'&&can(me,'settings.manage')} canImportOldChats={me.user.role==='owner'&&can(me,'imports.oldChats.manage')&&can(me,'settings.manage')} onOpenFamily={openFamily} onOpenUsers={canOpenPage(me, 'users') ? () => navigate('users') : undefined} me={me} />;
    case 'account': return <Account me={me} onChanged={refresh} />;
    case 'imports': return <Imports userId={me.user.id} />;
    case 'wip': return <WipScreen label={wipOwner(familyId)?.item.label ?? pageLabel('wip')} />;
  }
}
function SessionShell({ me, refresh, logout }: { me: Me; refresh: () => void; logout: () => void }) {
  // H1 + قرار أحمد 4 Dec 2026: صفحة ممنوعة على الدور مابتترميش للرئيسية بصمت — بنسيب المسار زي ما هو
  // والريندر بيطلّع رسالة ثابتة تقول إيه اللي حصل ومين صاحب القرار. الرابط بيفضل زي ما المستخدم فتحه.
  // بند 3 (مواصفة 5 ديسمبر): الهاش مصدر الحقيقة — رابط مش معروف ← الانشر برسالة واضحة، مش رجوع صامت.
  const [unknownLink, setUnknownLink] = useState(false);
  const guarded = (r: RouteState | null): RouteState => {
    if (r && r.page === 'wip' && !wipOwner(r.familyId)) r = null; // بند «قيد التنفيذ» اتشال أو اتسمّى ← زي الرابط المجهول
    if (r) return r;
    const raw = window.location.hash.replace(/^#\/?/, '');
    if (raw) setUnknownLink(true); // هاش مش فاضي ولا معروف
    return { page: 'launcher', args: {} };
  };
  const [route, setRoute] = useState<RouteState>(() => {
    if ((isDriveReturn() || isGmailReturn()) && canOpenPage(me, 'settings')) return { page: 'settings', args: {} }; // رجوع OAuth له أولوية
    return guarded(parseHash(window.location.hash)); // الريفرش بيرجع لنفس الشاشة
  });
  const { page, familyId, args } = route;
  // C1: علّم المدخل الحالي بصاحبه عند الإقلاع/الدخول. لازم الرابط الحالي نفسه — السلسلة الفاضية بتشيل الهاش وترجّع الرئيسية.
  useEffect(() => { window.history.replaceState({ who: me.user.id }, '', window.location.href); }, [me.user.id]); // C1: علّم المدخل الحالي بصاحبه عند الإقلاع/الدخول (من غير تغيير الرابط) — مفيش مدخل من غير صاحب
  const push = (r: RouteState) => { setUnknownLink(false); setRoute(r); const h = toHash(r); if (window.location.hash !== h) window.history.pushState({ who: me.user.id }, '', h); }; // M4: كل مدخل متعلّم بصاحبه
  // آخر صفحة لكل قسم لكل مستخدم (بند 4): بتتسجّل على كل تنقّل — بما فيه الرابط المباشر وBack/Forward.
  const routeKey = page + ':' + (familyId ?? '') + ':' + JSON.stringify(args);
  useEffect(() => { rememberPage(me.user.id, route); }, [me.user.id, routeKey]);
  const navigate = (next: Page, nextArgs: PageArgs = {}) => push({ page: next, args: nextArgs });
  const openFamily = (id: string) => { if (canOpenPage(me, 'families')) push({ page: 'families', familyId: id, args: {} }); };
  // R1: صفحة الفاتورة الصادرة بتيجي من الرابط (#/billing/<id>) — نفس مسار فتح الفاتورة من القايمة.
  const openInvoice = (id: string) => { if (canOpenPage(me, 'billing')) push({ page: 'billing', familyId: id, args: {} }); };
  const openDraftEditor = (id: string, draftId?: string) => { if (canOpenPage(me, 'issueInvoice')) push({ page: 'issueInvoice', familyId: id, args: draftId ? { draft: draftId } : {} }); }; // «تعديل المسودة» من قائمة الفواتير (طلب أحمد 2:20 ص) — بمُعرّف المسودة نفسه (Gemini 121)
  const openWip = (slug: string) => push({ page: 'wip', familyId: slug, args: {} }); // بند «قيد التنفيذ»: #/wip/<slug>
  useEffect(() => { // Back/Forward ولينك اتلزق في نفس التاب: المتصفح بيغير الهاش والشل بيتبعه — مفيش خروج ولا شاشة دخول في النص
    const follow = () => setRoute(guarded(parseHash(window.location.hash)));
    const onPop = () => {
      const st = window.history.state as { who?: unknown } | null;
      // D-ADD-01: تنقّل الهاش في نفس المستند بيعمل مدخل جديد بـ state فاضي — ده تنقّل المستخدم نفسه، مش مدخل حد تاني.
      if (st && st.who !== undefined && st.who !== me.user.id) { // M4/C1: رجوع لمدخل مستخدم سابق ← الرئيسية، ممنوع يوصل لشاشة المستخدم السابق
        window.history.replaceState({ who: me.user.id }, '', '#/launcher');
        setRoute({ page: 'launcher', args: {} });
        return;
      }
      window.history.replaceState({ who: me.user.id }, '', window.location.href);
      follow();
    };
    // لينك مباشر اتفتح في تاب شغّال (مفيش history state ومفيش popstate) بيوصل كـ hashchange بس — من غيره الشاشة بتفضل الرئيسية (QA على 22ff327)
    const onHash = () => { window.history.replaceState({ who: me.user.id }, '', window.location.href); follow(); };
    window.addEventListener('popstate', onPop);
    window.addEventListener('hashchange', onHash);
    return () => { window.removeEventListener('popstate', onPop); window.removeEventListener('hashchange', onHash); };
  }, [me]);
  const go = (next: Page, nextArgs?: PageArgs) => { navigate(next, nextArgs); window.scrollTo?.({ top: 0 }); };
  // صفحة الأقسام: الشل بيبقى .launcher-shell والمحتوى .launcher-outlet (ستايل أحمد)
  return <div className={page === 'launcher' ? 'shell app-shell launcher-shell' : 'shell app-shell'}>
    <ShellBar me={me} page={page} args={args} familyId={familyId} onNavigate={go} onOpenWip={openWip} onLogout={logout} />
    <div className={page === 'launcher' ? 'content launcher-outlet' : 'content'}>
      {page === 'launcher' && unknownLink && <p role="alert" className="shell-route-notice">الرابط اللي اتفتح مش معروف. اتنقلت لصفحة الأقسام — اختار القسم من تحت.</p>}
      <PanelHost page={page} args={args} familyId={familyId} onNavigate={go} me={me}>
        <main>{(page === 'wip' ? !!wipOwner(familyId) && canOpenPage(me, wipOwner(familyId)!.section.home) : canOpenPage(me, page)) ? <Suspense fallback={<p role="status">جاري التحميل…</p>}><PageContent key={accessKey(me) + ':' + page + ':' + (familyId ?? '') + ':' + JSON.stringify(args)} page={page} args={args} me={me} refresh={refresh} familyId={familyId} openFamily={openFamily} openDraftEditor={openDraftEditor} openInvoice={openInvoice} navigate={go} /></Suspense> : <p role="alert">الصفحة مش متاحة لحسابك. لو محتاجها كلّم المالك أو المحاسب المسؤول.</p>}</main>
      </PanelHost>
    </div>
    <AssistantChat page={pageLabel(page)} />
  </div>;
}
export function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined), [loggingOut, setLoggingOut] = useState(false), [logoutFailed, setLogoutFailed] = useState(false), [bootError, setBootError] = useState(false);
  const [resetLink, setResetLink] = useState<ResetLink | null>(() => takeResetLink()); // QA-I47/I50: لينك الاستعادة بيتقري قبل أي فحص جلسة ومبيتمسحش بتغيير المستخدم
  const current = useRef<Me | null | undefined>(undefined), epoch = useRef(0), logoutPending = useRef(false);
  const commitSession = useCallback((next: Me | null) => {
    const old = current.current;
    if (old?.user.id !== next?.user.id || (old && next && accessKey(old) !== accessKey(next))) advanceApiSession();
    if (old && old.user.id !== next?.user.id) window.history.replaceState(next ? { who: next.user.id } : null, '', '/'); // تغيير المستخدم/الخروج بيرجع للرئيسية: مفيش بيانات شاشة المستخدم السابق (الريفرش لنفس المستخدم بيحافظ على الشاشة)
    if (!next) dropAllLocalDrafts(); // M3 (الافتراضي الأأمن لحد قرار المالك): أي خروج — صريح أو انتهاء جلسة، حتى لو اتكشف عند الإقلاع — يمسح المسودات المحلية؛ المسودة فيها أسر ومبالغ ومتسيبهاش على جهاز مشترك
    current.current = next; setMe(next);
  }, []);
  // القاعدة (أحمد/Gemini C5+C15): بس الـ 401 المؤكد على فحص الجلسة هو اللي بيخرج. أي خطأ تاني (500/شبكة/timeout) ميسيبش أثر على الجلسة.
  const refresh = useCallback(() => {
    if (logoutPending.current) return;
    const seq = ++epoch.current;
    void api<Me>('GET', '/auth/me').then(
      next => { if (seq === epoch.current) { setBootError(false); commitSession(next); } },
      (e: unknown) => {
        if (seq !== epoch.current) return;
        if (e instanceof HttpError && e.status === 401) commitSession(null);
        else if (!current.current) setBootError(true); // أول تحميل وفشل غير 401 ← إعادة محاولة، مش شاشة دخول
      });
  }, [commitSession]);
  useEffect(() => { // لينك استعادة اتفتح في تاب مفتوح أصلًا: تغيير الهاش بس من غير reload (QA-I47/I50)
    const onHash = () => { const l = takeResetLink(); if (l) setResetLink(l); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => {
    const off = onSessionExpired(() => { refresh(); }); // 401 من نداء بيانات ← إعادة فحص الجلسة، مش خروج فوري (C15)
    const focus = () => { if (current.current) refresh(); };
    window.addEventListener('focus', focus);
    if (hasLogoutPending('staff')) void logout(); else refresh(); // خروج معلّق من محاولة فاشلة ← يتعاد قبل عرض أي بيانات
    return () => { epoch.current++; off(); window.removeEventListener('focus', focus); };
  }, [refresh, commitSession]);
  const logout = async () => {
    if (logoutPending.current) return;
    logoutPending.current = true; epoch.current++; advanceApiSession(); setLoggingOut(true); setLogoutFailed(false);
    markLogoutPending('staff');
    try {
      await api('POST', '/auth/logout');
      clearLogoutPending('staff'); commitSession(null);
    } catch (e) {
      if (e instanceof HttpError && e.status === 401) { clearLogoutPending('staff'); commitSession(null); } // الجلسة أصلًا منتهية (خروج صريح برضه)
      else setLogoutFailed(true); // الطلب فشل ← الجلسة لسه شغالة: منعرضش «اتسجل خروجك» أبدًا
    }
    logoutPending.current = false; setLoggingOut(false);
  };
  if (resetLink) return <Login key={'reset:' + resetLink.u + ':' + resetLink.c} onDone={refresh} resetLink={resetLink} onLeave={() => setResetLink(null)} />;
  if (loggingOut) return <main role="status">جاري تسجيل الخروج…</main>;
  if (logoutFailed) return <main><p role="alert">تعذر تسجيل الخروج. تحقق من الاتصال وحاول مرة أخرى.</p>
    <button type="button" onClick={() => void logout()}>إعادة المحاولة</button>
    <button type="button" onClick={() => { clearLogoutPending('staff'); setLogoutFailed(false); refresh(); }}>البقاء مسجلًا</button></main>;
  if (bootError) return <main><p role="alert">تعذر التحقق من الجلسة. تحقق من الاتصال وحاول مرة أخرى.</p><button type="button" onClick={() => { setBootError(false); refresh(); }}>إعادة المحاولة</button></main>;
  if (me === undefined) return <main role="status">جاري التحميل…</main>;
  if (me === null) return <Login onDone={refresh} />;
  return <SessionShell key={me.user.id} me={me} refresh={refresh} logout={() => void logout()} />;
}
