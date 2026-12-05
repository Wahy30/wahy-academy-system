import type { Plugin } from 'vite';
import { createRequire } from 'node:module';

// قوالب QWeb بتاعة أودو بتتجمّع وقت البناء، مش وقت التشغيل: الـCSP عندنا بيمنع eval،
// ومترجم Owl بيستخدم new Function. فبنحوّل كل <t t-name> لدالة قالب جاهزة.
const require = createRequire(import.meta.url);
/* eslint-disable @typescript-eslint/no-explicit-any */
const jsdom: any = require('jsdom');
const dom = new jsdom.JSDOM('');
const g = globalThis as any;
// المترجم بيمسك document وقت التحميل، فلازم الجلوبالز قبل الـrequire
g.document = dom.window.document;
g.window = dom.window;
g.DOMParser = dom.window.DOMParser;
g.Element = dom.window.Element;
g.Node = dom.window.Node;
const { compile } = require('@odoo/owl/dist/compiler.js') as { compile: (src: string, opts: { name: string }) => { toString(): string } };

export function odooQweb(): Plugin {
  return {
    name: 'odoo-qweb',
    enforce: 'pre',
    transform(code, id) {
      // قوالب inline بصيغة xml`...` جوه ملفات أودو: بتتجمّع هنا كمان (نفس سبب الـCSP)
      if (id.endsWith('.js') && id.includes('/src/odoo-ported/') && code.includes('xml`') && code.includes('@odoo/owl')) {
        let out = '';
        let i = 0;
        while (i < code.length) {
          const at = code.indexOf('xml`', i);
          if (at === -1) { out += code.slice(i); break; }
          out += code.slice(i, at);
          let j = at + 4;
          let src = '';
          while (j < code.length) {
            const ch = code[j];
            if (ch === '\\') { src += ch + code[j + 1]; j += 2; continue; }
            if (ch === '`') break;
            src += ch; j += 1;
          }
          const name = '__inline_' + (id.split('/').pop() || 'tpl').replace(/\./g, '_') + '_' + at;
          const compiled = compile(src, { name }).toString();
          // الاسم بيرجع كسلسلة (زي ما xml بتعمل) والدالة بتتسجّل في سجلنا بدل سجل Owl
          out += `(__owlRegister(${JSON.stringify(name)}, ${compiled}), ${JSON.stringify(name)})`;
          i = j + 1;
        }
        return { code: `import { register as __owlRegister } from '@odoo/inline';\n` + out, map: null };
      }
      if (!id.endsWith('.xml') || !['/src/odoo-ported/', '/src/web/odoo-control-panel/'].some(root => id.includes(root))) return null;
      const xmlText: string = require('node:fs').readFileSync(id, 'utf8');
      const doc: any = new jsdom.JSDOM(xmlText, { contentType: 'text/xml' }).window.document;
      const entries: string[] = [];
      for (const el of Array.from(doc.documentElement.children) as any[]) {
        const name = el.getAttribute('t-name');
        if (!name) continue;
        entries.push(`${JSON.stringify(name)}: ${compile(el.outerHTML, { name }).toString()}`);
      }
      return { code: `export default {\n${entries.join(',\n')}\n};`, map: null };
    },
  };
}
