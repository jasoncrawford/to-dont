import { test } from '@playwright/test';
import { checkSyncServices, SYNC_PREFLIGHT_DEFAULTS } from './sync-preflight';
import { acquireRunLock } from './run-lock';
import { SYNC_LOCK_PATH, syncLockOwner } from './sync-lock-path';
import { testServerUrl } from './test-ports';

const LOCK_TIMEOUT_MS = 20 * 60_000;

// Runs before the sync e2e projects (see playwright.config.ts). First waits
// until no other run on this machine is in the sync suites, since they share
// local Supabase (issue #195); sync-services.teardown.ts releases the lock.
// Then, if local Supabase or the vercel dev test API is unhealthy, this fails
// once with the cause and the dependent sync projects don't run (issue #190).
test('local Supabase and the test API are healthy', async () => {
  test.setTimeout(LOCK_TIMEOUT_MS + SYNC_PREFLIGHT_DEFAULTS.timeoutMs + 60_000);
  await acquireRunLock(SYNC_LOCK_PATH, {
    owner: syncLockOwner(),
    timeoutMs: LOCK_TIMEOUT_MS,
    onWait: message => console.log(message),
  });
  await checkSyncServices({
    // Loaded from .env.test by playwright.config.ts
    supabaseUrl: process.env.SUPABASE_URL || '',
    apiUrl: testServerUrl('api'),
    token: process.env.SYNC_BEARER_TOKEN || '',
    logPath: process.env.VERCEL_DEV_LOG,
  });
});
