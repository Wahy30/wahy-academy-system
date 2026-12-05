/// <reference types="vite/client" />
// مراجعة Gemini للشل (5 ديسمبر 2026): بند 1 (Escape مش بيقفل أي قائمة والفوكس ما بيرجعش للزر)،
// بند 2 (مؤشر الفوكس على الشريط لونه نفس لون الخلفية)، وبند 3 (المنسدلة fixed بموضع محسوب مرة واحدة فبتفضل
// في مكانها القديم بعد أي resize). القواعد دي مثبتة هنا: سلوك حقيقي للبندين 1 و3، وقاعدة CSS للبند 2.
import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Me, Role } from '../api';
import { ROLE_GRANTS } from '../../contracts/permissions';
import { ShellBar } from '../shell/ShellBar';

const me = (role: Role): Me => ({ user: { id: 'fictional-' + role, name: 'اسم تجريبي', username: 'fake', role, totp_enabled: true, mfa_required: false }, permissions: Object.keys(ROLE_GRANTS[role]) });

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const render = async (node: React.ReactNode) => { await act(async () => root.render(node)); await act(async () => {}); };
const bar = () => render(<ShellBar me={me('owner')} page="billing" args={{}} onNavigate={() => {}} onOpenWip={() => {}} onLogout={() => {}} />);
const escape = async () => { await act(async () => { document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); }); };

// قاعدة CSS المقروءة من الملف (نفس أسلوب shell-sticky.test.tsx)
const css = readFileSync(new NodeURL('../styles.css', import.meta.url), 'utf8');
const decl = (selector: string, prop: string) => {
  const sheet = css.replace(/\/\*[\s\S]*?\*\//g, '');
  let value = '';
  for (const chunk of sheet.split('}')) {
    const [sel, body] = chunk.split('{');
    if ((sel ?? '').split(',').map(s => s.trim()).includes(selector)) {
      const m = new RegExp('(?:^|;)\\s*' + prop + '\\s*:\\s*([^;]+)').exec(body ?? '');
      if (m) value = m[1]!.trim();
    }
  }
  return value;
};

it('Escape بيقفل قائمة المستخدم وبيرجّع الفوكس على زرارها', async () => {
  await bar();
  const btn = host.querySelector<HTMLButtonElement>('.shell-user-btn')!;
  const menu = host.querySelector<HTMLElement>('.shell-user-menu')!;
  expect(menu.hidden).toBe(true);
  await act(async () => { btn.click(); });
  expect(btn.getAttribute('aria-expanded')).toBe('true');
  expect(menu.hidden).toBe(false);
  await escape();
  expect(btn.getAttribute('aria-expanded')).toBe('false');
  expect(menu.hidden).toBe(true);
  expect(document.activeElement).toBe(btn);
});

it('Escape بيقفل منسدلة مجموعة في الشريط ويرجّع الفوكس على زرار المجموعة', async () => {
  await bar();
  const group = host.querySelector<HTMLButtonElement>('.shell-menu > .shell-more > button[aria-haspopup="menu"]')!;
  expect(group).toBeTruthy();
  const drop = group.parentElement!.querySelector<HTMLElement>('.shell-drop-fixed')!;
  await act(async () => { group.click(); });
  expect(drop.hidden).toBe(false);
  await escape();
  expect(drop.hidden).toBe(true);
  expect(group.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(group);
});

it('المنسدلة بتعيد حساب موضعها بعد resize بدل ما تفضل في مكانها القديم', async () => {
  await bar();
  const group = host.querySelector<HTMLButtonElement>('.shell-menu > .shell-more > button[aria-haspopup="menu"]')!;
  const drop = group.parentElement!.querySelector<HTMLElement>('.shell-drop-fixed')!;
  // jsdom مالوش layout: بنحسب rect حقيقي بنفسنا
  let rect = { top: 90, bottom: 120, left: 300, right: 380, width: 80, height: 30, x: 300, y: 90, toJSON: () => ({}) };
  group.getBoundingClientRect = () => rect as DOMRect;
  await act(async () => { group.click(); });
  expect(drop.style.top).toBe('126px');
  // النافذة اتضيقت والزر اتحرك لتحت — الموضع لازم يتبعه
  rect = { ...rect, top: 200, bottom: 230, y: 200 };
  await act(async () => { window.dispatchEvent(new window.Event('resize')); });
  expect(drop.style.top).toBe('236px');
  expect(drop.hidden).toBe(false);
});

it('المنسدلة بتتقفل لو الزر خرج من الشاشة بعد resize', async () => {
  await bar();
  const group = host.querySelector<HTMLButtonElement>('.shell-menu > .shell-more > button[aria-haspopup="menu"]')!;
  const drop = group.parentElement!.querySelector<HTMLElement>('.shell-drop-fixed')!;
  let rect = { top: 90, bottom: 120, left: 300, right: 380, width: 80, height: 30, x: 300, y: 90, toJSON: () => ({}) };
  group.getBoundingClientRect = () => rect as DOMRect;
  await act(async () => { group.click(); });
  expect(drop.hidden).toBe(false);
  rect = { ...rect, top: -300, bottom: -270, y: -300 };
  await act(async () => { window.dispatchEvent(new window.Event('resize')); });
  expect(drop.hidden).toBe(true);
});

it('مؤشر الفوكس على الشريط أبيض، مش لون البراند نفسه', () => {
  expect(decl('.shell-bar :focus-visible', 'outline')).toBe('2px solid #fff');
  expect(decl('.shell-bar button:focus-visible', 'box-shadow')).toContain('#ffffff8c');
  const src = readFileSync(new NodeURL('../shell/ShellBar.tsx', import.meta.url), 'utf8');
  expect(src).toMatch(/'Escape'/);
  expect(src).toMatch(/addEventListener\('resize', reposition\)/);
  expect(src).toMatch(/addEventListener\('scroll', reposition, true\)/);
});
