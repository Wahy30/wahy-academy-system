import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { odooQweb } from './vite-plugins/odoo-qweb';

// الواجهة (Cloudflare Pages). في التطوير /api بيروح لـ wrangler dev على 8787.
// odooQweb بيترجم قوالب جزيرة الـcontrol panel (src/web/odoo-control-panel) وقت البناء.
export default defineConfig({
  plugins: [odooQweb(), react()],
  build: { outDir: 'dist' },
  server: { proxy: { '/api': 'http://127.0.0.1:8787' } },
});
