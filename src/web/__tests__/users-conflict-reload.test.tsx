import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { Users } from '../../modules/core/ui/Users';

it('reloads users on 409 and sends the fresh version on explicit retry', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  const old = '2026-01-01T00:00:00.000Z', fresh = '2026-01-02T00:00:00.000Z';
  const user = { id: 'u_fake', name: 'Fake User', username: 'fake_user', role: 'sales', active: true, totp_enabled: false, mfa_required: false, last_login_at: null, updated_at: old };
  const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const patches: unknown[] = []; let reads = 0;
  let release!: (r: Response) => void;
  const refresh = new Promise<Response>(resolve => { release = resolve; });
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (input === '/api/users' && init?.method === 'GET') {
      reads++;
      if (reads === 2) return refresh;
      return response({ users: [reads === 1 ? user : { ...user, active: false, updated_at: fresh }] });
    }
    if (input === '/api/users/u_fake' && init?.method === 'PATCH') {
      patches.push(JSON.parse(String(init.body)));
      return patches.length === 1 ? response({ error: { code: 'conflict', message: 'record changed since you loaded it; reload' } }, 409) : response({ user: { ...user, active: false, updated_at: fresh } });
    }
    throw new Error('Unexpected fictional request');
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('confirm', vi.fn(() => true)); // حوار تأكيد التعطيل الجديد (م111) — موافقة دائمة في الاختبار
  const toggle = () => Array.from(host.querySelectorAll<HTMLButtonElement>('tbody button')).find((b) => b.textContent === 'إيقاف')!;
  try {
    await act(async () => root.render(<Users meId="u_owner_fake" />));
    expect(reads).toBe(1);
    await act(async () => toggle().click());
    expect(reads).toBe(2); expect(toggle().disabled).toBe(true);
    expect(patches).toEqual([{ active: false, expected_updated_at: old }]);
    await act(async () => release(response({ users: [{ ...user, updated_at: fresh }] })));
    expect(host.textContent).toContain('اتغيّر من حد تاني، حدّثنا القائمة، راجع وجرّب تاني');
    expect(toggle().disabled).toBe(false);
    await act(async () => toggle().click());
    expect(patches).toEqual([{ active: false, expected_updated_at: old }, { active: false, expected_updated_at: fresh }]);
    expect(reads).toBe(3);
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
