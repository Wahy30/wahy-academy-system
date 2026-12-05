import { describe, it, expect } from 'vitest';
import { toCsv, toXlsx, columnName } from './export-format';

const dec = new TextDecoder();

describe('export formats', () => {
  it('writes CSV with a BOM, Arabic text and CRLF rows', () => {
    const raw = toCsv(['الاسم', 'المبلغ'], [['أحمد', 1200], ['سارة "الكبيرة"', null]]);
    expect([...raw.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const csv = new TextDecoder('utf-8', { ignoreBOM: true, fatal: false }).decode(raw);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('الاسم,المبلغ');
    expect(csv).toContain('أحمد,1200');
    expect(csv).toContain('"سارة ""الكبيرة""",');
    expect(csv.endsWith('\r\n')).toBe(true);
  });

  it('quotes cells that contain a comma or a newline', () => {
    const csv = dec.decode(toCsv(['a'], [['x,y'], ['line1\nline2']]));
    expect(csv).toContain('"x,y"');
    expect(csv).toContain('"line1\nline2"');
  });

  it('names columns past Z', () => {
    expect(columnName(1)).toBe('A');
    expect(columnName(26)).toBe('Z');
    expect(columnName(27)).toBe('AA');
    expect(columnName(52)).toBe('AZ');
    expect(columnName(53)).toBe('BA');
    expect(() => columnName(0)).toThrow();
  });

  it('writes a real xlsx zip with the header and the values', () => {
    const bytes = toXlsx(['الاسم', 'المبلغ'], [['أحمد', 1200]]);
    expect([...bytes.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    const text = dec.decode(bytes);
    expect(text).toContain('xl/worksheets/sheet1.xml');
    expect(text).toContain('الاسم');
    expect(text).toContain('أحمد');
    expect(text).toContain('<v>1200</v>');
    expect(text).toContain('xl/workbook.xml');
  });

  it('escapes XML-hostile characters and drops control characters', () => {
    const text = dec.decode(toXlsx(['h'], [['a & b < c > d " e', 'x\u0000y']]));
    expect(text).toContain('a &amp; b &lt; c &gt; d &quot; e');
    expect(text).not.toContain('x\u0000y');
  });
});

it('neutralises CSV formula injection in text cells but leaves numbers alone', () => {
  const csv = new TextDecoder('utf-8', { ignoreBOM: true, fatal: false }).decode(toCsv(['a', 'b', 'c', 'd'], [['=1+1', '+SUM(A1)', '@user', -500]]));
  expect(csv).toContain("'=1+1");
  expect(csv).toContain("'+SUM(A1)");
  expect(csv).toContain("'@user");
  expect(csv).toContain('-500');
  expect(csv).not.toContain("'-500");
});
