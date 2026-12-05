// Ahmed 29 Nov 2026: Google Drive backup status and a manual run from the settings screen. No secret value ever leaves the worker.
import { REASON_TEXT } from '../../shared/reason-text';
import { ApiError } from '../../contracts/api';
import type { RouteHandler } from '../../contracts/module';
import { readConfigs } from '../../config/read';
import { driveLinkStatus } from './drive-link';
import { BACKUP_KEYS, backupKeyValid, queueDriveBackup, readBackupStatus } from './drive-backup';

const human = (c: Parameters<RouteHandler>[0]) => {
  const p = c.var.auth?.principal;
  if (!p || p.kind !== 'user' || (p.role !== 'owner' && p.role !== 'admin') || c.var.auth?.scope !== 'all') throw new ApiError('forbidden', 'owner or admin required');
};
export const backupStatusGet: RouteHandler = async (c) => {
  human(c);
  // QA-I39: قراءة إعدادات النسخ الاحتياطي للمالك بس — بتكشف أسماء مفاتيح البيئة وحالة الربط.
  if (c.var.auth?.principal.kind !== 'user' || c.var.auth.principal.role !== 'owner') throw new ApiError('forbidden', 'للمالك فقط');
  if (Object.keys(c.req.queries()).length) throw new ApiError('validation', 'invalid query parameters');
  const env = c.env, cfg = await readConfigs(env.DB, BACKUP_KEYS);
  const link = await driveLinkStatus(env), missing = [...(link.linked ? [] : ['google_drive_link']), ...(backupKeyValid(env) ? [] : ['BACKUP_ENC_KEY'])];
  const owner = c.var.auth?.principal.kind === 'user' && c.var.auth.principal.role === 'owner';
  return c.json({ enabled: cfg['general.backup_drive_enabled'] === 1, every_days: cfg['general.backup_every_days'], keep_count: cfg['general.backup_keep_count'], configured: missing.length === 0, missing, can_link: owner, link, last: await readBackupStatus(env.DB) });
};
export const backupRunNow: RouteHandler = async (c) => {
  human(c);
  // قاعدة المراجعة (س١): تشغيل النسخ الاحتياطي للمالك بس زي القراءة (QA-I39) — الإدارة ممنوعة.
  if (c.var.auth?.principal.kind !== 'user' || c.var.auth.principal.role !== 'owner') throw new ApiError('forbidden', 'للمالك فقط');
  const result = await queueDriveBackup({ env: c.env, tx: c.var.tx, now: new Date() }, true);
  if (result === 'not_configured') { await c.var.tx.commit(); throw new ApiError('conflict', REASON_TEXT.backup_state, 'backup_state'); }
  if (result === 'already_running') throw new ApiError('conflict', REASON_TEXT.backup_state, 'backup_state');
  await c.var.tx.commit();
  return c.json({ result });
};
