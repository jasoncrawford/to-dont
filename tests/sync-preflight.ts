import { existsSync, readFileSync } from 'node:fs';

/**
 * Preflight for the sync e2e suites (issue #190): check that local Supabase is
 * up and that the `vercel dev` test API answers GET /api/state and
 * /api/events, so a broken environment fails once with a clear message instead
 * of failing every test.
 */

export interface SyncPreflightOptions {
  supabaseUrl: string;
  apiUrl: string;
  token: string;
  /** vercel dev output, quoted in the error when /api/state fails. */
  logPath?: string;
  /** How long to keep retrying /api/state (it can 500 briefly while warming up). */
  timeoutMs?: number;
  /** Longest a single /api/state request may take (capped by the window). */
  attemptTimeoutMs?: number;
  intervalMs?: number;
}

/**
 * Generous because the first /api/state request on a cold `vercel dev`
 * compiles the function, which can take a minute on a heavily loaded machine
 * (issue #218). A healthy server answers the first attempt, so it costs
 * nothing then.
 */
export const SYNC_PREFLIGHT_DEFAULTS = {
  timeoutMs: 180_000,
  attemptTimeoutMs: 90_000,
  intervalMs: 1000,
};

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
      'migrations with `npx supabase db push` (see PRACTICES.md, "Sync Test Environment").'
    );
  }
}

/**
 * API endpoints that must answer before the sync suites run. Each is a
 * separate function that `vercel dev` compiles on its first request, so
 * checking them also warms them up for the tests.
 */
const API_CHECK_PATHS = ['/api/state', '/api/events?limit=1'];

async function checkApi(opts: SyncPreflightOptions): Promise<void> {
  const deadline = Date.now() + (opts.timeoutMs ?? SYNC_PREFLIGHT_DEFAULTS.timeoutMs);
  for (const path of API_CHECK_PATHS) {
    await checkEndpoint(`${opts.apiUrl}${path}`, deadline, opts);
  }
}

async function checkEndpoint(url: string, deadline: number, opts: SyncPreflightOptions): Promise<void> {
  const {
    token,
    timeoutMs = SYNC_PREFLIGHT_DEFAULTS.timeoutMs,
    attemptTimeoutMs = SYNC_PREFLIGHT_DEFAULTS.attemptTimeoutMs,
    intervalMs = SYNC_PREFLIGHT_DEFAULTS.intervalMs,
  } = opts;
  let lastFailure = '';
  let attempts = 0;
  while (true) {
    attempts++;
    try {
      // An attempt may use the rest of the window: a cold compile is slow, not failed.
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(Math.max(1, Math.min(attemptTimeoutMs, deadline - Date.now()))),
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
    `within the ${Math.round(timeoutMs / 1000)}s preflight window. Last failure: ${lastFailure}` +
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
