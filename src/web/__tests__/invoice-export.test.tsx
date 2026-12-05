import { expect, it } from 'vitest';
import { csvText, toCsv } from '../list/csv';
import { exportRowsFor } from '../../modules/billing/ui/export-rows';

// عيب QA 5 ديسمبر: تصدير CSV كان بيجمع صفحة الفواتير + صفحة المسودات (160 صف) وبيتجاهل الفلتر.
it('exports one list only: the filtered invoice rows, or the drafts page when the draft filter is on', () => {
  const invoices = ['INV-1', 'INV-2'];
  const drafts = ['draft-a', 'draft-b', 'draft-c'];
  expect(exportRowsFor('', invoices, drafts)).toEqual(invoices);
  expect(exportRowsFor('open', invoices, drafts)).toEqual(invoices);
  expect(exportRowsFor('draft', invoices, drafts)).toEqual(drafts);
});

it('writes one header plus one line per visible row, and starts the file with a BOM', () => {
  const rows = [{ reference: 'INV-1', family: 'أسرة' }, { reference: 'INV-2', family: 'أسرة' }];
  const csv = toCsv([{ key: 'reference', label: 'رقم الفاتورة', value: r => r.reference }, { key: 'family', label: 'الأسرة', value: r => r.family }], exportRowsFor('open', rows, []));
  expect(csv.split('\r\n')).toHaveLength(3);
  expect(csvText(csv).startsWith('\uFEFF')).toBe(true);
});
