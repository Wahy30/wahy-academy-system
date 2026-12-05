// أداء: «عرض المزيد» في الحصص بيكمّل بعد آخر صف بنفس الفلاتر ويضيف تحت من غير تكرار، وأي تحديث للقايمة الأساسية يبدأ من الأول.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as client from '../client';
import { PagedLessons } from '../Lessons';
import { defaultLessons } from '../validation';
import { lesson, lessonLabels, me } from './fixtures';
import type { Lesson } from '../types';
import { visible } from '../../../../web/__tests__/bidi-text';

const row = (i: number): Lesson => ({ ...lesson, id: 'fictional-lesson-' + i, starts_at: '2026-12-0' + (i + 1) + 'T10:00:00.000Z' });
let host: HTMLDivElement, root: Root;
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const labels = { ...lessonLabels };
const mount = (base: Parameters<typeof PagedLessons>[0]['base']) => act(async () => root.render(<PagedLessons me={me('owner')} base={base} query={defaultLessons()} own={null} labels={labels} onOpen={() => {}} />));
const button = () => [...host.querySelectorAll('button')].find(b => b.textContent === 'عرض المزيد');
const ids = () => [...host.querySelectorAll('[data-id^="fictional-lesson-"]')].map(e => e.getAttribute('data-id'));

describe('lessons load more', () => {
  it('fetches the page after the last row with the same query, appends without duplicates, and stops when the server has no more', async () => {
    const next0 = { starts_at: row(1).starts_at, id: row(1).id };
    const spy = vi.spyOn(client, 'listLessons').mockResolvedValue({ rows: [row(1), row(2)], limitReached: false });
    await mount({ rows: [row(0), row(1)], limitReached: true, next: next0 });
    expect(visible(host.textContent)).toContain('معروض 1-2 حصة');
    expect(ids()).toEqual(['fictional-lesson-0', 'fictional-lesson-1']);
    await act(async () => { button()!.click(); });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![4]).toEqual(next0);
    expect(spy.mock.calls[0]![1]).toMatchObject({ from: defaultLessons().from, to: defaultLessons().to });
    expect(ids()).toEqual(['fictional-lesson-0', 'fictional-lesson-1', 'fictional-lesson-2']); // row(1) مكرر اتشال
    expect(button()).toBeUndefined();
  });
  it('a failed page keeps what is shown, says so, and allows retry', async () => {
    const spy = vi.spyOn(client, 'listLessons').mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce({ rows: [row(2)], limitReached: false });
    await mount({ rows: [row(0)], limitReached: true, next: { starts_at: row(0).starts_at, id: row(0).id } });
    await act(async () => { button()!.click(); });
    expect(host.textContent).toContain('تعذر تحميل المزيد');
    expect(ids()).toEqual(['fictional-lesson-0']);
    await act(async () => { button()!.click(); });
    expect(spy).toHaveBeenCalledTimes(2);
    expect(ids()).toEqual(['fictional-lesson-0', 'fictional-lesson-2']);
  });
  it('a new base list (filter change or reload) resets the extra pages', async () => {
    vi.spyOn(client, 'listLessons').mockResolvedValue({ rows: [row(2)], limitReached: false });
    await mount({ rows: [row(0)], limitReached: true, next: { starts_at: row(0).starts_at, id: row(0).id } });
    await act(async () => { button()!.click(); });
    expect(ids()).toHaveLength(2);
    await mount({ rows: [row(5)], limitReached: false });
    expect(ids()).toEqual(['fictional-lesson-5']);
  });
});
