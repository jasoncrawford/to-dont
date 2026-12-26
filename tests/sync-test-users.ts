import { randomBytes } from 'node:crypto';

/**
 * Users for the sync suites (issue #217). Every checkout on a machine shares
 * one local Supabase, so each test run creates its own users, named after a
 * per-run id, and clears only their events. Runs therefore can't see or wipe
 * each other's data and don't need to take turns. The sync-teardown project
 * deletes the run's users and their events, and sweeps up users left behind
 * by runs that were killed.
 */

const EMAIL_PREFIX = 'sync-run-';
const EMAIL_DOMAIN = 'to-dont.local';
/** Another run's users older than this are assumed abandoned (no run takes this long). */
export const STALE_USER_MS = 6 * 60 * 60_000;

/**
 * The id is generated once, in the Playwright runner (playwright.config.ts),
 * and written to process.env so worker processes, which inherit it, agree.
 */
export function assignSyncRunId(env: NodeJS.ProcessEnv = process.env): string {
  if (!env.SYNC_TEST_RUN_ID) {
    env.SYNC_TEST_RUN_ID = randomBytes(6).toString('hex');
  }
  return env.SYNC_TEST_RUN_ID;
}

/** role distinguishes a run's users, e.g. 'a' and 'b' for cross-user tests. */
export function runUserEmail(runId: string, role: string): string {
  return `${EMAIL_PREFIX}${runId}-${role}@${EMAIL_DOMAIN}`;
}

export function runUserPassword(runId: string, role: string): string {
  return `sync-test-password-${runId}-${role}`;
}

export function shouldDeleteUser(
  user: { email?: string; created_at: string },
  runId: string,
  now: number,
): boolean {
  const email = user.email ?? '';
  if (!email.startsWith(EMAIL_PREFIX) || !email.endsWith(`@${EMAIL_DOMAIN}`)) return false;
  if (email.startsWith(`${EMAIL_PREFIX}${runId}-`)) return true;
  return now - Date.parse(user.created_at) > STALE_USER_MS;
}

export interface RunUser {
  role: string;
  id: string;
  email: string;
  password: string;
  /** Access token, for calling the API as this user. */
  token: string;
}

// Loaded from .env.test by playwright.config.ts
function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set (see playwright.config.ts)`);
  return value;
}

function adminHeaders(): Record<string, string> {
  const key = env('SUPABASE_SERVICE_KEY');
  return { 'Authorization': `Bearer ${key}`, 'apikey': key };
}

/**
 * Creates this run's user for a role (or reuses it, e.g. when a test is
 * retried) and signs it in.
 */
export async function ensureRunUser(role: string): Promise<RunUser> {
  const runId = env('SYNC_TEST_RUN_ID');
  const email = runUserEmail(runId, role);
  const password = runUserPassword(runId, role);
  const supabaseUrl = env('SUPABASE_URL');

  const createRes = await fetch(`${supabaseUrl}/auth/v1/admin/users`, {
    method: 'POST',
    headers: { ...adminHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  // 422: already created earlier in this run
  if (!createRes.ok && createRes.status !== 422) {
    throw new Error(`Failed to create test user ${email}: ${createRes.status} ${await createRes.text()}`);
  }

  const tokenRes = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { 'apikey': env('SUPABASE_ANON_KEY'), 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!tokenRes.ok) {
    throw new Error(`Failed to sign in test user ${email}: ${tokenRes.status} ${await tokenRes.text()}`);
  }
  const session = await tokenRes.json();
  return { role, id: session.user.id, email, password, token: session.access_token };
}

/**
 * fetch() as the user. If the token was revoked (signing out in the app ends
 * all of the user's sessions), signs in again and retries once.
 */
export async function fetchAsUser(user: RunUser, url: string, init: RequestInit = {}): Promise<Response> {
  const send = () => fetch(url, {
    ...init,
    headers: { ...init.headers as Record<string, string>, 'Authorization': `Bearer ${user.token}` },
  });
  const response = await send();
  if (response.status !== 401) return response;
  Object.assign(user, await ensureRunUser(user.role));
  return send();
}

/** Deletes one user's events, leaving every other user's (and run's) alone. */
export async function clearUserEvents(userId: string): Promise<void> {
  const res = await fetch(`${env('SUPABASE_URL')}/rest/v1/events?user_id=eq.${userId}`, {
    method: 'DELETE',
    headers: { ...adminHeaders(), 'Content-Profile': env('SUPABASE_SCHEMA') },
  });
  if (!res.ok) {
    throw new Error(`Failed to clear events of user ${userId}: ${res.status} ${await res.text()}`);
  }
}

/**
 * Deletes this run's users and their events, plus stale users from runs that
 * never got to clean up. Returns the number of users deleted.
 */
export async function deleteRunUsers(now = Date.now()): Promise<number> {
  const runId = env('SYNC_TEST_RUN_ID');
  const supabaseUrl = env('SUPABASE_URL');
  const perPage = 1000;
  const doomed: string[] = [];
  for (let page = 1; ; page++) {
    const res = await fetch(`${supabaseUrl}/auth/v1/admin/users?page=${page}&per_page=${perPage}`, {
      headers: adminHeaders(),
    });
    if (!res.ok) throw new Error(`Failed to list users: ${res.status} ${await res.text()}`);
    const { users } = await res.json() as { users: { id: string; email?: string; created_at: string }[] };
    doomed.push(...users.filter(u => shouldDeleteUser(u, runId, now)).map(u => u.id));
    if (users.length < perPage) break;
  }
  for (const id of doomed) {
    await clearUserEvents(id);
    const res = await fetch(`${supabaseUrl}/auth/v1/admin/users/${id}`, {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    // 404: deleted concurrently by another run's sweep
    if (!res.ok && res.status !== 404) {
      throw new Error(`Failed to delete user ${id}: ${res.status} ${await res.text()}`);
    }
  }
  return doomed.length;
}
