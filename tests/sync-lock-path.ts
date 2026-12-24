import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Lock held while a run is in the sync suites (see tests/run-lock.ts). In the
 * OS temp dir so it is shared by every checkout on the machine. The owner is
 * the Playwright runner (the parent of the worker processes), so the lock is
 * released if the run dies.
 */
export const SYNC_LOCK_PATH = join(tmpdir(), 'to-dont-sync-e2e.lock');
export const syncLockOwner = (): number => process.ppid;
