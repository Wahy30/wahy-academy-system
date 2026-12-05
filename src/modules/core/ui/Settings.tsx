// شاشة الإعدادات مقسومة أقسام (تابات) بدل صفحة طويلة واحدة. كل قسم بيظهر بس للدور اللي يقدر يستخدمه،
// وكل قسم بيحفظ لوحده زي ما هو (مفيش «حفظ الكل» — كل إعداد ليه سبب وسجل في audit_log).
import { clearLabelCache } from '../../../web/labels';
import { useEffect, useState } from 'react';
import { api, errorText } from '../../../web/api';
import { useResource } from '../../../web/useResource';
import { EmptyState, ErrorState, LoadingState } from '../../../web/components';
import { MetaConnection } from '../../meta/ui/MetaConnection';
import { RespondioConnection } from '../../conversations/ui/RespondioConnection';
import { MetaCapi } from '../../meta/ui/MetaCapi';
import { Templates } from '../../conversations/ui/Templates';
import { OldChats } from '../../imports/ui/OldChats';
import type { Me } from '../../../web/api';
import { ConfigGroup } from '../../billing/ui/FinanceSettings';
import { canEditFinanceSettings } from '../../billing/ui/finance-settings-client';
import { BackupSettings, isDriveReturn } from './BackupSettings';
import { PayPalConnection } from '../../paylinks/ui/PayPalConnection';
import { GmailConnection, isGmailReturn } from '../../email/ui/GmailConnection';
import { EmailTemplates } from '../../email/ui/EmailTemplates';
import { IntegrationsOverview, type IntegrationKey } from './IntegrationsOverview';
import './settings.css';

interface Label {
  key: string;
  label: string;
  default_label: string;
  customized: boolean;
}

import { AcademySettings } from './AcademySettings';
export type SettingsTab = 'stages' | 'operations' | 'templates' | 'integrations' | 'backup' | 'oldChats' | 'academy';
const TAB_LABELS: Record<SettingsTab, string> = {
  stages: 'أسماء المراحل',
  operations: 'التشغيل والمتابعة',
  templates: 'قوالب الرسايل',
  integrations: 'الربط والتكاملات',
  backup: 'النسخ الاحتياطي',
  oldChats: 'استيراد المحادثات القديمة',
  academy: 'بيانات الأكاديمية',
};

/** التابات المتاحة للحساب ده بالترتيب. نفس شروط الظهور اللي كانت على كل جزء قبل التقسيم. */
export function settingsTabs(p: { admin: boolean; owner: boolean; oldChats: boolean }): SettingsTab[] {
  return [
    'stages',
    ...(p.owner ? (['academy'] as const) : []),
    ...(p.admin ? (['operations', 'templates'] as const) : []),
    ...(p.owner ? (['integrations'] as const) : []),
    ...(p.admin ? (['backup'] as const) : []),
    ...(p.oldChats ? (['oldChats'] as const) : []),
  ];
}

export function Settings({ canEdit, canManageMeta = false, canImportOldChats = false, onOpenFamily, onOpenUsers, me }: { canEdit: boolean; canManageMeta?: boolean; canImportOldChats?: boolean; onOpenFamily?: (id: string) => void; onOpenUsers?: () => void; me?: Me }) {
  const admin = !!me && canEditFinanceSettings(me);
  const tabs = settingsTabs({ admin, owner: canManageMeta, oldChats: canImportOldChats });
  // الرجوع من صفحة موافقة جوجل لازم يفتح الشاشة اللي هتكمّل الربط، وإلا الكود بيضيع.
  const [tab, setTab] = useState<SettingsTab>(() => (isDriveReturn() && tabs.includes('backup') ? 'backup' : isGmailReturn() && tabs.includes('integrations') ? 'integrations' : 'stages'));
  const [integration, setIntegration] = useState<IntegrationKey | null>(() => (isGmailReturn() && canManageMeta ? 'gmail' : null));
  const active = tabs.includes(tab) ? tab : 'stages';
  const pick = (k: IntegrationKey) => { if (k === 'drive') { setTab('backup'); return; } setIntegration(k); requestAnimationFrame?.(() => document.getElementById('integration-detail')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })); };

  return (
    <section className="settings-screen">
      <header className="screen-heading">
        <div>
          <h2>الإعدادات</h2>
          <p>كل قسم بيتحفظ لوحده، وكل تغيير بيتسجل باسمك وتاريخه.</p>
        </div>
        {onOpenUsers && <button type="button" className="billing-secondary" onClick={onOpenUsers}>المستخدمين والصلاحيات</button>}
      </header>
      {tabs.length > 1 && (
        <nav className="reports-tabs settings-tabs" aria-label="أقسام الإعدادات">
          {tabs.map((t) => <button type="button" key={t} aria-pressed={active === t} onClick={() => setTab(t)}>{TAB_LABELS[t]}</button>)}
        </nav>
      )}
      <div className="settings-body">
        {active === 'stages' && <StageLabels canEdit={canEdit} />}
        {active === 'academy' && <AcademySettings canEdit={canManageMeta} />}
        {active === 'operations' && me && <>
          <section className="billing-panel" aria-labelledby="sub-settings-h"><h3 id="sub-settings-h">الاشتراكات</h3><ConfigGroup me={me} group="subscription" /></section>
          <section className="billing-panel" aria-labelledby="p2-settings-h"><h3 id="p2-settings-h">المحادثات والمتابعة والمساعد الذكي</h3><ConfigGroup me={me} group="crm_sales" /><ConfigGroup me={me} group="academic" /><ConfigGroup me={me} group="integrations" /></section>
        </>}
        {active === 'templates' && <><Templates /><EmailTemplates /></>}
        {active === 'integrations' && canManageMeta && <>
          <IntegrationsOverview selected={integration} onSelect={pick} />
          {integration === null && <p className="hint settings-pick">اختار ربط من فوق عشان تظبطه أو تختبره.</p>}
          <div id="integration-detail" className="settings-body">
            {integration === 'respondio' && <RespondioConnection />}
            {integration === 'metaSpend' && <MetaConnection />}
            {integration === 'metaCapi' && <MetaCapi />}
            {integration === 'paypal' && <PayPalConnection />}
            {integration === 'gmail' && <GmailConnection />}
          </div>
        </>}
        {active === 'backup' && me && <BackupSettings me={me} />}
        {active === 'oldChats' && canImportOldChats && <OldChats onOpenFamily={onOpenFamily} />}
      </div>
    </section>
  );
}

/** الأسماء المعروضة للمراحل. المفتاح ثابت (بيظهر للعلم بس) — اللي بيتغير الاسم بس. */
function StageLabels({ canEdit }: { canEdit: boolean }) {
  const { resource, reload } = useResource<{ labels: Label[] }>('stage-labels', (s) => api('GET', '/settings/labels/stages', undefined, s));
  const data = resource.status === 'ready' ? resource.data : null;
  const labels = data && Array.isArray(data.labels) ? data.labels : [];
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  useEffect(() => { setDraft(Object.fromEntries((data && Array.isArray(data.labels) ? data.labels : []).map((l) => [l.key, l.label]))); }, [data]);

  const save = async (key: string) => {
    setMsg(null); setSaving(key);
    try {
      await api('PATCH', `/settings/labels/stages/${key}`, { label: draft[key] });
      clearLabelCache();
      setMsg({ ok: true, text: 'اتحفظ.' });
      reload();
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    } finally { setSaving(null); }
  };

  return (
    <section className="billing-panel" aria-labelledby="stage-labels-h">
      <h3 id="stage-labels-h">أسماء المراحل</h3>
      <p className="hint">تغيير الاسم المعروض مبيغيرش المفتاح ولا أي منطق. التقارير والربط الخارجي بالمفتاح.</p>
      {msg && <p role={msg.ok ? 'status' : 'alert'} className="note">{msg.text}</p>}
      {resource.status === 'loading' && <LoadingState />}
      {resource.status === 'error' && <ErrorState message={resource.message} retry={reload} />}
      {resource.status === 'ready' && labels.length === 0 && <EmptyState message="مفيش مراحل متسجلة لسه." />}
      {labels.length > 0 && <div className="screen-table-scroll"><table className="settings-labels-table" aria-label="أسماء المراحل">
        <thead>
          <tr>
            <th>المرحلة</th>
            <th>الاسم المعروض</th>
            <th>حفظ</th>
          </tr>
        </thead>
        <tbody>
          {labels.map((l) => (
            <tr key={l.key}>
              <td>{l.default_label}</td>
              <td>
                <input aria-label={`الاسم المعروض لـ ${l.default_label}`} value={draft[l.key] ?? ''} maxLength={60} disabled={!canEdit || saving !== null} onChange={(e) => setDraft({ ...draft, [l.key]: e.target.value })} />
              </td>
              <td>
                {l.customized && <span className="hint">معدَّل · الافتراضي: {l.default_label}</span>}{' '}
                {canEdit && draft[l.key] !== undefined && draft[l.key] !== l.label && (
                  <button type="button" disabled={saving !== null || !draft[l.key]?.trim()} onClick={() => void save(l.key)}>
                    {saving === l.key ? 'بيتحفظ…' : 'حفظ'}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table></div>}
    </section>
  );
}
