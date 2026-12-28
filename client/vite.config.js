import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// One setting for the API and the built app: BASE_PATH in server/.env (or the environment), e.g. /caredaydesk when the
// app is served at https://cloud.example.com/caredaydesk. Empty means the root of the domain.
const serverEnv = fileURLToPath(new URL('../server/.env', import.meta.url));
if (!process.env.BASE_PATH && fs.existsSync(serverEnv)) {
  const line = fs.readFileSync(serverEnv, 'utf8').match(/^\s*BASE_PATH\s*=\s*["']?([^"'\r\n#]*)/m);
  if (line) process.env.BASE_PATH = line[1].trim();
}
const basePath = (process.env.BASE_PATH || '').trim().replace(/\/+$/, '').replace(/^(?=[^/])/, '/');

export default defineConfig({
  base: `${basePath}/`,
  plugins: [react()],
  // Each part of a parallel test run has its own cache (e2e/run-parallel.js).
  cacheDir: process.env.VITE_CACHE_DIR || 'node_modules/.vite',
  server: {
    port: 5173,
    proxy: {
      [`${basePath}/api`]: process.env.API_URL || 'http://localhost:4000',
      [`${basePath}/uploads`]: process.env.API_URL || 'http://localhost:4000',
    },
  },
});
