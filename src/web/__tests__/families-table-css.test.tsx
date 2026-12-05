// جدول الأسر (قياس QA على 1280، 4 ديسمبر 2026): الجدول كان 1199px جوه 935px (سكرول داخلي)،
// وعمود الأسرة كان 518px. القاعدة دلوقتي: الجدول يدخل في الحاوية (width 100%، min-width 0)
// وعمود الأسرة 240px بس، والباقي يلف. التثبيت (sticky) على كل المقاسات، وبيتلغي في كروت الموبايل.
import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import { expect, it } from 'vitest';

const css = readFileSync(new NodeURL('../styles.css', import.meta.url), 'utf8').replace(/\s+/g, ' ');

it('الجدول بيدخل في الحاوية: width 100% وmin-width 0، ومفيش أرضية 68rem', () => {
  expect(css).toContain('.families-table table { width: 100%; min-width: 0; }');
  expect(css).not.toContain('.families-table table { min-width: 68rem; }');
});

it('عمود الأسرة 240px كحد أقصى والخلايا بتلف بدل ما تمدد الجدول', () => {
  expect(css).toContain('.families-table th:first-child, .families-table td:first-child { width: 15rem; min-width: 0; max-width: 15rem; }');
  expect(css).toContain('.families-table th, .families-table td { padding: .5rem .55rem; white-space: normal; }');
  expect(css).not.toContain('.families-table th, .families-table td { padding: .5rem .55rem; white-space: normal; overflow-wrap: anywhere; }');
});

// QA (4 ديسمبر 2026، 9:12 م): «الخطوة التالية» كانت بتتكسر حرف حرف. ممنوع overflow-wrap: anywhere
// على خلايا الجدول، والأعمدة القصيرة تاخد حد أدنى مقروء، وزر اسم الأسرة يلف جوه الخلية بدل ما يخرج منها.
it('مفيش كسر حرف حرف في خلايا الأسر والأعمدة القصيرة ليها حد أدنى', () => {
  expect(css).toContain('.families-table td[data-label="الخطوة التالية"] { min-width: 9rem; }');
  expect(css).toContain('.families-table td[data-label="الحالة"] { min-width: 5rem; }');
  expect(css).toContain('.families-table td[data-label="الأولوية"] { min-width: 5rem; }');
  expect(css).toContain('.families-table td:first-child button.link { display: inline; max-width: 100%; white-space: normal; text-align: start; }');
  expect(css).not.toContain('.families-table td[data-label="الخطوة التالية"] { min-width: 9rem; overflow-wrap: anywhere; }');
});

it('التثبيت شغال على كل المقاسات (مش تحت 1100px بس) وبيتلغي في الموبايل', () => {
  expect(css).toContain('.families-table th:first-child, .families-table td:first-child { position: sticky; inset-inline-start: 3rem; z-index: 2;');
  expect(css).toContain('@media (max-width: 1100px) { .families-table table { min-width: 60rem; } }');
  expect(css).toContain('.families-table th:first-child, .families-table td:first-child { position: static; width: auto; min-width: 0; max-width: none; }');
});
