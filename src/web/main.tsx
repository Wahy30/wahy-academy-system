import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/cairo/400.css';
import '@fontsource/cairo/500.css';
import '@fontsource/cairo/600.css';
import '@fontsource/cairo/700.css';
import '@fontsource/cairo/800.css';
import { App } from './App';
import { Portal, Unsubscribe } from './PublicPages';
import './tokens.css';
import './styles.css';

// باندل جديد = شنكات قديمة بتتشال، فأي تاب مفتوح على نسخة قديمة بيقع في dynamic import
// فبنعمل reload مرة واحدة (بحرس في sessionStorage) ولو فشل تاني بنقول للمستخدم فيه نسخة جديدة.
const STALE_KEY = 'wahy:chunk-reload';
const chunkError = (m: string) => /dynamically imported module|Importing a module script failed|ChunkLoadError|Failed to fetch/i.test(m);
function staleBanner() {
  if (document.getElementById('stale-banner')) return;
  const el = document.createElement('div');
  el.id = 'stale-banner';
  el.setAttribute('role', 'alert');
  el.className = 'stale-banner';
  el.textContent = 'فيه نسخة جديدة من النظام. حدّث الصفحة عشان تكمل.';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = 'تحديث الصفحة';
  btn.onclick = () => { sessionStorage.removeItem(STALE_KEY); location.reload(); };
  el.append(' ', btn);
  document.body.append(el);
}
function onStale() {
  if (sessionStorage.getItem(STALE_KEY)) { staleBanner(); return; }
  sessionStorage.setItem(STALE_KEY, '1');
  location.reload();
}
window.addEventListener('unhandledrejection', e => { const m = String((e.reason && e.reason.message) || e.reason || ''); if (chunkError(m)) onStale(); });
window.addEventListener('error', e => { const m = String(e.message || ''); if (chunkError(m)) onStale(); });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {window.location.pathname === '/unsubscribe' ? <Unsubscribe /> : window.location.pathname === '/portal' ? <Portal /> : <App />}
  </StrictMode>,
);
// التطبيق قام سليم = مفيش حاجة معلّقة، فالمرة الجاية لو حصل خطأ شنك نعمل reload عادي
setTimeout(() => sessionStorage.removeItem(STALE_KEY), 3000);
