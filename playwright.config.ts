import { defineConfig } from '@playwright/test';
import { readFileSync } from 'fs';
import { randomBytes } from 'crypto';
import { tmpdir } from 'os';
import { join } from 'path';
import { assignTestPorts } from './tests/test-ports';
import { assignSyncRunId } from './tests/sync-test-users';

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

// The sync suites create users named after this run's id, so concurrent runs
// sharing local Supabase use separate data (issue #217). Generated once, like
// the token above, so workers agree.
assignSyncRunId();

// vercel dev's output is teed to this file so the cause of API errors is
// visible: the sync preflight quotes its tail on failure, and CI uploads it as
// an artifact (issue #190). Outside the project dir, which vercel dev watches.
if (!process.env.VERCEL_DEV_LOG) {
  process.env.VERCEL_DEV_LOG = process.env.CI
    ? '/tmp/vercel-dev.log'
    : join(tmpdir(), `to-dont-vercel-dev-${process.pid}.log`);
}

// Web server ports come from TEST_*_PORT env vars, or are picked free, so
// concurrent runs in other checkouts don't collide (issue #195). Assigned once
// and written to process.env, so workers re-evaluating this config and the
// test files (via testServerUrl) see the same ports.
const ports = assignTestPorts();
const VITE_PORT = ports.app;
const SYNC_TEST_PORT = ports.api;
const PREVIEW_PORT = ports.preview;
const SYNC_UI_PORT = ports.syncUi;

// Startup can be slow on a heavily loaded machine, e.g. when several checkouts
// run the suite at once (issue #218); Playwright's default is 60s.
const WEB_SERVER_TIMEOUT_MS = 180_000;

// Locally, Playwright defaults to half the cores. TEST_WORKERS caps it, so
// concurrent runs in several checkouts don't overcommit the machine.
const workers = process.env.TEST_WORKERS
  ? Number(process.env.TEST_WORKERS)
  : process.env.CI ? 4 : undefined;

export default defineConfig({
  testDir: './tests',
  // In CI, put test artifacts outside the project dir so vercel dev's file
  // watcher doesn't crash when Playwright cleans up temp directories.
  ...(process.env.CI ? { outputDir: '/tmp/test-results' } : {}),
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers,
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
      testIgnore: [/sync-e2e/, /unit\//, /security-headers/, /csp-report-api/],
    },
    {
      // Production build served with the vercel.json headers (see vite.config.mjs)
      name: 'security-headers',
      use: {
        browserName: 'chromium',
        baseURL: `http://localhost:${PREVIEW_PORT}`,
      },
      testMatch: /security-headers\.spec/,
    },
    {
      // Checks local Supabase and the vercel dev API, so a broken environment
      // is one clear failure (tests/sync-preflight.ts). The teardown deletes
      // this run's test users (tests/sync-test-users.ts).
      name: 'sync-setup',
      testMatch: /sync-services\.setup\.ts/,
      teardown: 'sync-teardown',
    },
    {
      name: 'sync-teardown',
      testMatch: /sync-services\.teardown\.ts/,
    },
    {
      name: 'sync-e2e-api',
      fullyParallel: false,
      dependencies: ['sync-setup'],
      use: {
        browserName: 'chromium',
        baseURL: `http://localhost:${SYNC_TEST_PORT}`,
      },
      testMatch: [/events-api-sync-e2e/, /csp-report-api/],
    },
    {
      name: 'sync-e2e',
      fullyParallel: false,
      use: {
        browserName: 'chromium',
        baseURL: `http://localhost:${SYNC_UI_PORT}`,
      },
      testMatch: /sync-e2e/,
      testIgnore: [/events-api/, /csp-report-api/],
      dependencies: ['sync-setup', 'sync-e2e-api'],
    },
  ],
  webServer: [
    {
      command: `npx env-cmd -f .env.test npx vite --port ${VITE_PORT} --strictPort`,
      port: VITE_PORT,
      reuseExistingServer: false,
      timeout: WEB_SERVER_TIMEOUT_MS,
    },
    {
      // Built without Supabase config: sync is off, so the policy is exercised
      // without needing the production Supabase origin to be reachable.
      command: `npx vite build --outDir node_modules/.csp-test-dist --emptyOutDir && npx vite preview --outDir node_modules/.csp-test-dist --port ${PREVIEW_PORT} --strictPort`,
      port: PREVIEW_PORT,
      reuseExistingServer: false,
      timeout: WEB_SERVER_TIMEOUT_MS,
      env: { SUPABASE_URL: '', SUPABASE_ANON_KEY: '' },
    },
    {
      // Serves the app for sync-e2e and proxies /api to vercel dev, like
      // `npm run dev` + `npm run dev:api`. Pages aren't loaded from vercel dev
      // itself because it applies vercel.json's production CSP, which blocks
      // Vite's dev scripts and the local Supabase.
      command: `npx env-cmd -f .env.test npx vite --port ${SYNC_UI_PORT} --strictPort --bypass-lock`,
      port: SYNC_UI_PORT,
      reuseExistingServer: false,
      timeout: WEB_SERVER_TIMEOUT_MS,
      env: { API_PROXY_TARGET: `http://localhost:${SYNC_TEST_PORT}` },
    },
    {
      // stdout (per-request lines, function logs) goes only to $VERCEL_DEV_LOG;
      // stderr goes there too and still shows in the Playwright output.
      command: `: > "$VERCEL_DEV_LOG" && npx env-cmd -f .env.test npx vercel dev --listen ${SYNC_TEST_PORT} 2>&1 >> "$VERCEL_DEV_LOG" | tee -a "$VERCEL_DEV_LOG" >&2`,
      port: SYNC_TEST_PORT,
      reuseExistingServer: false,
      timeout: WEB_SERVER_TIMEOUT_MS,
    },
  ],
});
