import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { odooQweb } from './vite-plugins/odoo-qweb';
export default defineConfig({ plugins: [odooQweb(), react()], test: { name: 'web', environment: 'jsdom', setupFiles: ['./src/web/test-setup.ts'], include: ['src/modules/imports/ui/__tests__/*.test.tsx', 'src/web/__tests__/*.test.tsx', 'src/modules/families/ui/__tests__/*.test.tsx', 'src/modules/pipeline/ui/__tests__/*.test.tsx', 'src/modules/teachers/ui/__tests__/*.test.tsx', 'src/modules/trials/ui/__tests__/*.test.tsx', 'src/modules/subscriptions/ui/__tests__/*.test.tsx', 'src/modules/billing/ui/__tests__/*.test.tsx', 'src/modules/reports/ui/__tests__/*.test.tsx'] } });
