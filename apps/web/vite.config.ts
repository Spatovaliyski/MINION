import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { homeScreenApp } from './vite-home-screen.ts';
import { plainScssModules } from './vite-plain-scss.ts';

const DAEMON = process.env.ORC_DAEMON_URL ?? 'http://127.0.0.1:4317';

export default defineConfig({
  plugins: [plainScssModules(), homeScreenApp(), react()],
  resolve: { tsconfigPaths: true },
  css: {
    preprocessorOptions: {
      scss: { loadPaths: [fileURLToPath(new URL('./src', import.meta.url))] },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 4318,
    strictPort: true,
    proxy: { '/api': { target: DAEMON, ws: true }, '/minion.cer': DAEMON },
  },
  test: {
    name: 'web',
    environment: 'jsdom',
    globals: true,
    // As for the other quick tests. One that runs out of time on a busy PC goes on in the background and empties the page of the next ones.
    testTimeout: process.env.CI ? 60_000 : 15_000,
    setupFiles: ['./src/setupTests.ts'],
    css: { include: [/\.scss/], modules: { classNameStrategy: 'non-scoped' } },
  },
});
