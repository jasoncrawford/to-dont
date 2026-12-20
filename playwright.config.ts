import { defineConfig } from '@playwright/test';
import { readFileSync } from 'fs';
import { randomBytes } from 'crypto';

// Load .env.test so test files can access env vars (e.g. SUPABASE_SCHEMA).
// .env.test wins over inherited env vars, matching `env-cmd -f .env.test` in
// the webServer commands below; otherwise a SUPABASE_URL exported by another
// project's shell would point test files at a different database than the API.
for (const line of readFileSync('.env.test', 'utf-8').split('\n')) {
  const match = line.match(/^(\w+)=(.*)$/);
  if (match) {
    process.env[match[1]] = match[2];
  }
}

// The admin bearer token is not committed (issue #183). Generate one per run;
// the webServer commands and worker processes inherit it from process.env, so
// the API under test and the test files agree. Generated only once: this
// config is re-evaluated in each worker, which already has the parent's value.
if (!process.env.SYNC_BEARER_TOKEN) {
  process.env.SYNC_BEARER_TOKEN = randomBytes(32).toString('hex');
}

const VITE_PORT = 8173;
const SYNC_TEST_PORT = 8174;
const VERCEL_TOKEN_FLAG = process.env.VERCEL_TOKEN ? ` --token=${process.env.VERCEL_TOKEN}` : '';

export default defineConfig({
  testDir: './tests',
  // In CI, put test artifacts outside the project dir so vercel dev's file
  // watcher doesn't crash when Playwright cleans up temp directories.
  ...(process.env.CI ? { outputDir: '/tmp/test-results' } : {}),
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 4 : undefined,
  reporter: 'list',
  use: {
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        browserName: 'chromium',
        baseURL: `http://localhost:${VITE_PORT}`,
      },
      testIgnore: [/sync-e2e/, /unit\//],
    },
    {
      name: 'sync-e2e-api',
      fullyParallel: false,
      use: {
        browserName: 'chromium',
        baseURL: `http://localhost:${SYNC_TEST_PORT}`,
      },
      testMatch: /events-api-sync-e2e/,
    },
    {
      name: 'sync-e2e',
      fullyParallel: false,
      use: {
        browserName: 'chromium',
        baseURL: `http://localhost:${SYNC_TEST_PORT}`,
      },
      testMatch: /sync-e2e/,
      testIgnore: /events-api/,
      dependencies: ['sync-e2e-api'],
    },
  ],
  webServer: [
    {
      command: `npx env-cmd -f .env.test npx vite --port ${VITE_PORT}`,
      port: VITE_PORT,
      reuseExistingServer: false,
    },
    {
      command: `npx env-cmd -f .env.test npx vercel dev --listen ${SYNC_TEST_PORT}${VERCEL_TOKEN_FLAG}`,
      port: SYNC_TEST_PORT,
      reuseExistingServer: false,
    },
  ],
});
