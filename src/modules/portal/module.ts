// المرحلة ٤ — بوابة ولي الأمر. مقفولة افتراضيًا لحد المراجعة القانونية (Q44). قراءة بس + جلسات خاصة بيها.
import type { ModuleDef, ModuleImpl } from '../../contracts/module';
import { PUBLIC, PUBLIC_GUARDED } from '../../contracts/permissions';
import { PORTAL_SEND_JOB, branding, me, logout, previewAsFamily, previewFamilies, onFamilyAnonymized, onFamilyMerged, onFamilyUpdated, portalCleanup, portalSessionGuard, portalVerifyGuard, requestLogin, runSendLogin, verifyLogin } from './service';

export const def: ModuleDef = {
  name: 'portal',
  routes: [
    { method: 'POST', path: '/portal/login', handler: 'requestLogin', permission: PUBLIC_GUARDED, guard: 'login_rate_limit', bodyMedia: 'application/json' },
    { method: 'POST', path: '/portal/verify', handler: 'verifyLogin', permission: PUBLIC_GUARDED, guard: 'portal_verify', bodyMedia: 'application/json' },
    { method: 'GET', path: '/portal/me', handler: 'me', permission: PUBLIC_GUARDED, guard: 'portal_session' },
    { method: 'GET', path: '/portal/branding', handler: 'branding', permission: PUBLIC },
    { method: 'GET', path: '/portal/preview-families', handler: 'previewFamilies', permission: 'users.manage' },
    { method: 'POST', path: '/portal/preview', handler: 'previewAsFamily', permission: 'users.manage' },
    { method: 'POST', path: '/portal/logout', handler: 'logout', permission: PUBLIC_GUARDED, guard: 'portal_session', bodyMedia: 'application/json' },
  ],
  tables: ['portal_logins', 'portal_sessions'],
  emits: [],
  handles: { 'family.merged': 'onFamilyMerged', 'family.anonymized': 'onFamilyAnonymized', 'family.updated': 'onFamilyUpdated' },
};

export const module: ModuleImpl = {
  def,
  api: { requestLogin, verifyLogin, me, logout, previewAsFamily, previewFamilies, branding },
  handlers: { onFamilyMerged, onFamilyAnonymized, onFamilyUpdated },
  jobs: { [PORTAL_SEND_JOB]: runSendLogin },
  every5m: { portalCleanup },
  guards: { portal_session: portalSessionGuard, portal_verify: portalVerifyGuard },
};
