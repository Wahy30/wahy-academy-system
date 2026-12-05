#!/usr/bin/env node
// فحص ما قبل النشر (5 ديسمبر 2026): النشر مش بيشغّل ميجريشنز، وCI مش بيلمس قاعدة البيانات.
// السكريبت ده بيقارن ملفات migrations/ في الريبو بالمسجّل فعلاً في d1_migrations على ستيدج،
// ولو فيه ملف ناقص بيطلع بفشل ويسرد الناقص. من غيره مفيش نشر.
//
// الاستخدام: node scripts/predeploy-check.mjs [--env staging]
// يحتاج CLOUDFLARE_API_TOKEN في البيئة (نفس توكن نشر الستيدج).
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const envIndex = process.argv.indexOf('--env');
const env = envIndex > -1 ? process.argv[envIndex + 1] : 'staging';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const repoFiles = readdirSync(join(root, 'migrations')).filter(f => f.endsWith('.sql')).sort();

let applied;
try {
  const out = execFileSync('npx', ['wrangler', 'd1', 'execute', 'DB', '--remote', '--env', env, '--json',
    '--command', 'SELECT name FROM d1_migrations ORDER BY id'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const parsed = JSON.parse(out.slice(out.indexOf('[')));
  const rows = Array.isArray(parsed) ? parsed.flatMap(p => p.results ?? []) : [];
  applied = new Set(rows.map(r => String(r.name)));
} catch (e) {
  console.error('✖ مش قادر أقرأ d1_migrations من D1 (' + env + '). تأكد من CLOUDFLARE_API_TOKEN والاتصال.');
  console.error(String(e.stderr ?? e.message ?? e).slice(0, 800));
  process.exit(1);
}

const missing = repoFiles.filter(f => !applied.has(f));
if (missing.length) {
  console.error('✖ ميجريشنز في الريبو مش مطبقة على ' + env + ' (' + missing.length + '):');
  for (const f of missing) console.error('  - ' + f);
  console.error('شغّل: CLOUDFLARE_API_TOKEN=… npm run db:migrate:' + env + '  وبعدها أعد الفحص قبل النشر.');
  process.exit(1);
}
console.log('✔ كل ميجريشنز الريبو (' + repoFiles.length + ') مسجلة مطبقة على ' + env + '.');
