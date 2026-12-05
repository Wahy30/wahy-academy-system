import { afterEach, expect, it, vi } from 'vitest';
import { api, errorText } from '../api';
import { CREDIT_CONFLICTS, MAKER_CHECKER_TEXT } from '../../modules/billing/ui/Corrections';
afterEach(() => vi.unstubAllGlobals());
const fail = (status: number, code: string, message: string) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code, message } }), { status })));
const msg = async (status: number, code: string, message: string) => { fail(status, code, message); try { await api('POST', '/billing/credit-notes/x/confirm', {}, undefined, CREDIT_CONFLICTS); } catch (e) { return errorText(e); } return ''; };
it('shows the maker-checker text only for the exact 403 reason; any other 403 text stays generic and server text is never shown', async () => {
  expect(await msg(403, 'forbidden', 'المنشئ لا يعتمد بنفسه')).toBe(MAKER_CHECKER_TEXT);
  expect(await msg(403, 'forbidden', 'any other server text')).toBe('حسابك ملوش صلاحية يعمل الإجراء ده. كلّم المالك أو المحاسب المسؤول.');
  expect(await msg(403, 'forbidden', 'credit note changed')).toBe('حسابك ملوش صلاحية يعمل الإجراء ده. كلّم المالك أو المحاسب المسؤول.');
  expect(await msg(403, 'csrf', 'المنشئ لا يعتمد بنفسه')).not.toBe(MAKER_CHECKER_TEXT);
});
