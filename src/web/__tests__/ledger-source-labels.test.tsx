import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import { expect, it } from 'vitest';
const src = readFileSync(new NodeURL('../../modules/billing/ui/FinanceSettings.tsx', import.meta.url), 'utf8');
it('every ledger source code has an Arabic label and the raw key is never shown twice', () => {
  for (const k of ['account_transfer', 'fx_conversion', 'gateway_fee', 'opening_balance', 'owner_contribution', 'owner_drawing']) expect(src).toMatch(new RegExp(k + ": '[\\u0600-\\u06FF ]+'"));
  expect(src).toContain("SOURCE_LABELS[src.code] ?? 'مصدر مش معروف'");
});
