import { expect, it } from 'vitest';
import { autoOpenMatch } from '../../modules/families/ui/client';
// QA 5 ديسمبر: كتابة «QA-M» فتحت أسرة واحدة بدل ما تسيب القايمة المفلترة.
it('opens a single search result only for a full name or a full phone', () => {
  const row = { parent_name: 'QA-M-Family1', matched_child: 'QA-M-Child', primary_phone: '+201000000001' };
  expect(autoOpenMatch(row, 'QA-M', '')).toBe(false);
  expect(autoOpenMatch(row, 'qa-m-family1', '')).toBe(true);
  expect(autoOpenMatch(row, 'QA-M-Child', '')).toBe(true);
  expect(autoOpenMatch(row, '', '0001')).toBe(false);
  expect(autoOpenMatch(row, '', '201000000001')).toBe(true);
  expect(autoOpenMatch({ ...row, matched_child: null }, '', '')).toBe(false);
});
