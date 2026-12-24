import { test } from '@playwright/test';
import { releaseRunLock } from './run-lock';
import { SYNC_LOCK_PATH, syncLockOwner } from './sync-lock-path';

// Runs after the sync e2e projects finish: lets other runs into the sync
// suites (see sync-services.setup.ts).
test('release the sync suites lock', () => {
  releaseRunLock(SYNC_LOCK_PATH, syncLockOwner());
});
