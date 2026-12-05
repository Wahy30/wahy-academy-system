/// <reference types="vite/client" />
import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import { expect, it } from 'vitest';
import { cairoDateToUtc } from '../format';

// إصلاحات الواجهات (ملاحظة QA 5 ديسمبر).
const css = readFileSync(new NodeURL('../styles.css', import.meta.url), 'utf8');

it('lays the mobile shell bar on one row instead of clipping the last tab', () => {
  // «حسابي» كان ظاهر «حـ» على 390 — الشريط بقى صف واحد (الأقسام + اسم القسم + زر القايمة) بدل السكرول الأفقي (مواصفة أحمد 5 ديسمبر، بند 2)
  expect(css).toMatch(/@media \(max-width: 900px\)[\s\S]*?\.shell-bar \{ flex-wrap: nowrap/);
});

it('wraps the breadcrumb title on a phone instead of cutting it mid-word', () => {
  expect(css).toMatch(/@media \(max-width: 700px\)[\s\S]*?\.cp-crumbs \.topbar-title strong \{ white-space: normal; overflow: visible; text-overflow: clip/);
});

it('turns a Cairo calendar date into midnight Cairo time for the payment date field', () => {
  expect(cairoDateToUtc('2026-12-05')).toBe('2026-12-04T22:00:00.000Z');
  expect(cairoDateToUtc('2026-07-01')).toBe('2026-06-30T21:00:00.000Z');
  expect(cairoDateToUtc('2026-12-05T10:00')).toBeNull();
  expect(cairoDateToUtc('')).toBeNull();
});
