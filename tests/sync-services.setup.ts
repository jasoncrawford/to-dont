import { test } from '@playwright/test';
import { checkSyncServices, SYNC_PREFLIGHT_DEFAULTS } from './sync-preflight';
import { testServerUrl } from './test-ports';

// Runs before the sync e2e projects (see playwright.config.ts). If local
// Supabase or the vercel dev test API is unhealthy, this fails once with the
// cause and the dependent sync projects don't run (issue #190).
test('local Supabase and the test API are healthy', async () => {
  test.setTimeout(SYNC_PREFLIGHT_DEFAULTS.timeoutMs + 60_000);
  await checkSyncServices({
    // Loaded from .env.test by playwright.config.ts
    supabaseUrl: process.env.SUPABASE_URL || '',
    apiUrl: testServerUrl('api'),
    token: process.env.SYNC_BEARER_TOKEN || '',
    logPath: process.env.VERCEL_DEV_LOG,
  });
});
