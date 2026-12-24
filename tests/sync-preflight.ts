import { existsSync, readFileSync } from 'node:fs';

/**
 * Preflight for the sync e2e suites (issue #190): check that local Supabase is
 * up and that the `vercel dev` test API answers GET /api/state, so a broken
 * environment fails once with a clear message instead of failing every test.
 */

export interface SyncPreflightOptions {
  supabaseUrl: string;
  apiUrl: string;
  token: string;
  /** vercel dev output, quoted in the error when /api/state fails. */
  logPath?: string;
  /** How long to keep retrying /api/state (it can 500 briefly while warming up). */
  timeoutMs?: number;
  intervalMs?: number;
}

const LOG_TAIL_LINES = 40;

export async function checkSyncServices(opts: SyncPreflightOptions): Promise<void> {
  await checkSupabase(opts.supabaseUrl);
  await checkApi(opts);
}

async function checkSupabase(supabaseUrl: string): Promise<void> {
  try {
    // Any HTTP response means it's listening; only a network error means it isn't.
    await fetch(`${supabaseUrl}/auth/v1/health`, { signal: AbortSignal.timeout(5000) });
  } catch (e) {
    throw new Error(
      `Local Supabase is not running (no response from ${supabaseUrl}: ${describeError(e)}).\n` +
      'The sync e2e tests need it. Start it with `npx supabase start`, then apply ' +
      'migrations with `npx supabase db push --local` (see PRACTICES.md, "Sync Test Environment").'
    );
  }
}

async function checkApi(opts: SyncPreflightOptions): Promise<void> {
  const { apiUrl, token, timeoutMs = 30_000, intervalMs = 1000 } = opts;
  const url = `${apiUrl}/api/state`;
  const deadline = Date.now() + timeoutMs;
  let lastFailure = '';
  let attempts = 0;
  while (true) {
    attempts++;
    try {
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) return;
      lastFailure = `HTTP ${res.status}: ${(await res.text()).slice(0, 500)}`;
    } catch (e) {
      lastFailure = describeError(e);
    }
    if (Date.now() + intervalMs > deadline) break;
    await new Promise(r => setTimeout(r, intervalMs));
  }
  throw new Error(
    `The test API server (vercel dev) is unhealthy: GET ${url} failed ${attempts} time(s) ` +
    `over ${Math.round(timeoutMs / 1000)}s. Last failure: ${lastFailure}` +
    logTail(opts.logPath)
  );
}

function logTail(logPath: string | undefined): string {
  if (!logPath) return '';
  if (!existsSync(logPath)) return `\n(No vercel dev log at ${logPath}.)`;
  const lines = readFileSync(logPath, 'utf8').trimEnd().split('\n');
  return `\n\nLast ${Math.min(lines.length, LOG_TAIL_LINES)} lines of the vercel dev log (${logPath}):\n` +
    lines.slice(-LOG_TAIL_LINES).join('\n');
}

function describeError(e: unknown): string {
  if (e instanceof Error) {
    const cause = (e as Error & { cause?: unknown }).cause;
    return cause instanceof Error ? `${e.message} (${cause.message})` : e.message;
  }
  return String(e);
}
