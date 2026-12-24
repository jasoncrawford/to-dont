import { linkSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';

/**
 * A lock shared by test runs on one machine (issue #195). Every checkout's
 * sync suites use the same local Supabase and clear all events, so two runs
 * must not be in them at once. The lock is a file holding the owner's pid; it
 * is reclaimed if that process is no longer running (e.g. a killed run).
 */

export interface AcquireOptions {
  /** pid of the process the lock belongs to; it is stale once this exits. */
  owner: number;
  timeoutMs: number;
  intervalMs?: number;
  /** Called once if the lock is held by another process, before waiting. */
  onWait?: (message: string) => void;
}

export async function acquireRunLock(path: string, opts: AcquireOptions): Promise<void> {
  const { owner, timeoutMs, intervalMs = 1000, onWait } = opts;
  const deadline = Date.now() + timeoutMs;
  let waited = false;
  while (true) {
    if (tryCreate(path, owner)) return;
    const holder = readOwner(path);
    if (holder === owner) return;
    if (holder === undefined || !isRunning(holder)) {
      reclaim(path, holder);
      continue;
    }
    if (Date.now() + intervalMs > deadline) {
      throw new Error(
        `Timed out after ${Math.round(timeoutMs / 1000)}s waiting for ${path}, held by process ${holder} ` +
        '(another test run using the sync suites). If no such run exists, delete the file.'
      );
    }
    if (!waited) {
      waited = true;
      onWait?.(`Waiting for another test run (process ${holder}) to finish the sync suites (lock: ${path})...`);
    }
    await new Promise(r => setTimeout(r, intervalMs));
  }
}

export function releaseRunLock(path: string, owner: number): void {
  if (readOwner(path) === owner) {
    try { unlinkSync(path); } catch { /* already gone */ }
  }
}

/** Creates the lock atomically with complete contents: write a temp file, then hard-link it into place. */
function tryCreate(path: string, owner: number): boolean {
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, String(owner));
  try {
    linkSync(tmp, path);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  } finally {
    unlinkSync(tmp);
  }
}

function readOwner(path: string): number | undefined {
  let text: string;
  try {
    text = readFileSync(path, 'utf8').trim();
  } catch {
    return undefined;
  }
  return /^\d+$/.test(text) ? Number(text) : undefined;
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Removes a stale lock. Moved aside first so that if another process reclaimed
 * it and took the lock in the meantime, the new lock is put back, not deleted.
 */
function reclaim(path: string, staleOwner: number | undefined): void {
  const aside = `${path}.${process.pid}.${Date.now()}.stale`;
  try {
    renameSync(path, aside);
  } catch {
    return; // already gone
  }
  if (readOwner(aside) !== staleOwner) {
    try { linkSync(aside, path); } catch { /* someone else holds it now */ }
  }
  unlinkSync(aside);
}
