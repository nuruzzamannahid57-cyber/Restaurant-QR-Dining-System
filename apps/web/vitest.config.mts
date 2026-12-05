/**
 * `.mts`, not `.ts`: the web workspace is CommonJS by default, and Vite's Node API
 * and `@vitejs/plugin-react` are ESM-only. Node 22.11 — the version CI pins — has no
 * `require(esm)` yet, so the config must be loaded as a module itself.
 */
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./vitest.setup.ts'],
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    css: false,
  },
});
