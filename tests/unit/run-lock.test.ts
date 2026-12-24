import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { acquireRunLock, releaseRunLock } from '../run-lock';

// Concurrent runs in separate checkouts share one local Supabase, and the sync
// suites delete all events, so only one run may be in the sync suites at a
// time (issue #195). The lock is owned by a process id and reclaimed when that
// process is gone.

let lockPath: string;
beforeEach(() => {
  lockPath = join(mkdtempSync(join(tmpdir(), 'run-lock-test-')), 'sync.lock');
});

/** A pid that is certainly not running. */
function deadPid(): number {
  return spawnSync(process.execPath, ['-e', '']).pid!;
}

describe('run lock', () => {
  it('is acquired when free and released by its owner', async () => {
    await acquireRunLock(lockPath, { owner: process.pid, timeoutMs: 1000 });
    expect(existsSync(lockPath)).toBe(true);
    releaseRunLock(lockPath, process.pid);
    expect(existsSync(lockPath)).toBe(false);
  });

  it('can be re-acquired by its owner (e.g. a retried setup)', async () => {
    await acquireRunLock(lockPath, { owner: process.pid, timeoutMs: 1000 });
    await acquireRunLock(lockPath, { owner: process.pid, timeoutMs: 100 });
    releaseRunLock(lockPath, process.pid);
  });

  it('waits for a live owner, then times out with who holds it', async () => {
    await acquireRunLock(lockPath, { owner: process.ppid, timeoutMs: 1000 });
    const waits: string[] = [];
    await expect(
      acquireRunLock(lockPath, { owner: process.pid, timeoutMs: 300, intervalMs: 50, onWait: m => waits.push(m) })
    ).rejects.toThrow(new RegExp(`${process.ppid}`));
    expect(waits.length).toBe(1);
  });

  it('is acquired once the other owner releases it', async () => {
    await acquireRunLock(lockPath, { owner: process.ppid, timeoutMs: 1000 });
    setTimeout(() => releaseRunLock(lockPath, process.ppid), 100);
    await acquireRunLock(lockPath, { owner: process.pid, timeoutMs: 2000, intervalMs: 20 });
    releaseRunLock(lockPath, process.pid);
  });

  it('reclaims a lock whose owner process is gone', async () => {
    await acquireRunLock(lockPath, { owner: deadPid(), timeoutMs: 1000 });
    await acquireRunLock(lockPath, { owner: process.pid, timeoutMs: 300, intervalMs: 20 });
    releaseRunLock(lockPath, process.pid);
  });

  it('reclaims a lock with no readable owner', async () => {
    writeFileSync(lockPath, 'garbage');
    await acquireRunLock(lockPath, { owner: process.pid, timeoutMs: 300, intervalMs: 20 });
    releaseRunLock(lockPath, process.pid);
  });

  it('is not released by a process that does not own it', async () => {
    await acquireRunLock(lockPath, { owner: process.ppid, timeoutMs: 1000 });
    releaseRunLock(lockPath, process.pid);
    expect(existsSync(lockPath)).toBe(true);
    releaseRunLock(lockPath, process.ppid);
  });
});
