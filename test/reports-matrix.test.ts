// Partial Task 10 — UNREVIEWED. Existing generic registry tests remain unchanged.
import { describe, expect, it } from 'vitest';
import { scopeFor } from '../src/contracts/permissions';
import { ROLES } from '../src/contracts/types';
import { MODULES } from '../src/worker/modules';
import { call } from './support/harness';
import { frt } from './support/families-harness';

const routes = [
  '/api/reports/funnel?from=2027-01-01&to=2027-02-01',
  '/api/reports/hours?month=2027-01',
  '/api/reports/stop-reasons?month=2027-01',
];
// قايمة الأسر ورا كل رقم في القمع (قرار الأربعة ٣:٤٤ م) — مسار جديد بنفس صلاحية التقارير.
const familiesRoute = '/api/reports/funnel/families?from=2027-01-01&to=2027-02-01&stage=paid';
const surface = [
  routes[0]!, familiesRoute,
  '/api/reports/acquisition', '/api/reports/decision-metrics', '/api/reports/marketing-revenue', '/api/reports/marketing-ads', '/api/reports/revenue-series', '/api/reports/ads',
  ...routes.slice(1), '/api/reports/weekly', '/api/reports/monthly',
];
const expected = { owner: 'all', admin: 'all', marketing: 'all', accountant: 'all', sales: 'team', coordinator: null, teacher: null } as const;

describe('reports permission and scope', () => {
  it('pins the current grants and registered read-only surface', () => {
    for (const role of ROLES) expect(scopeFor(role, 'reports.read')).toBe(expected[role]);
    const def = MODULES.find((m) => m.def.name === 'reports')!.def;
    expect(def).toMatchObject({ tables: ['daily_stats'], emits: [], handles: {} });
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    expect(def.routes.map(({ method, path, permission }) => ({ method, path, permission }))).toEqual([...surface.map((url) => ({ method: 'GET', path: url.split('?')[0]!.slice(4), permission: 'reports.read' })), { method: 'GET', path: '/reports/system-health', permission: 'system.health' }]);
  });
  it.each(ROLES)('%s: all routes enforce actual scope', async (role) => {
    for (const url of [...routes, familiesRoute]) {
      const res = await call(frt, 'GET', url, { role });
      expect(res.status).toBe(expected[role] === 'all' ? 200 : 403);
      if (expected[role] !== 'all') expect(await res.json()).toMatchObject({ error: { code: 'forbidden' } });
    }
  });
  it('anonymous and unrelated service tokens denied; reports token follows existing all-scope contract', async () => {
    for (const url of [...routes, familiesRoute]) {
      expect((await call(frt, 'GET', url)).status).toBe(401);
      expect((await call(frt, 'GET', url, { token: 'families.read' })).status).toBe(403);
      expect((await call(frt, 'GET', url, { token: 'reports.read' })).status).toBe(200);
      expect((await call(frt, 'POST', url, { role: 'owner' })).status).toBe(404);
    }
  });
  it('team fails closed even with invalid params or a caller-supplied scope', async () => {
    for (const url of [...routes, familiesRoute]) expect((await call(frt, 'GET', url.split('?')[0]! + '?scope=all', { role: 'sales' })).status).toBe(403);
  });
});
