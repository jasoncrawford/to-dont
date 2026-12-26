// Ownership of the account data cached in localStorage.
//
// The event log, materialized todos, sync cursor and client id all belong to
// one signed-in user. They must not carry over to a different user signing in
// on the same browser (issue #186): the next user would see the previous
// user's items, push their unsynced events under the new account, and skip
// their own server events because of the inherited cursor.

const LAST_USER_KEY = 'decay-user-id';

const ACCOUNT_DATA_KEYS = [
  'decay-todos',
  'decay-settings',
  'decay-events',
  'decay-event-cursor',
  'decay-client-id',
];

/** Remove all account data from localStorage. UI preferences are kept. */
export function clearAccountData(): void {
  ACCOUNT_DATA_KEYS.forEach(k => localStorage.removeItem(k));
}

/**
 * Record that local data belongs to `userId`. If it belonged to someone else,
 * clear it first and return true; the caller must then reload the page so
 * in-memory state (event cache, client id) is rebuilt from the empty storage.
 *
 * With no recorded owner (data written before ownership was tracked), the
 * data is adopted by the current user rather than discarded.
 */
export function claimAccountData(userId: string): boolean {
  const lastUserId = localStorage.getItem(LAST_USER_KEY);
  const mismatch = lastUserId !== null && lastUserId !== userId;
  if (mismatch) clearAccountData();
  localStorage.setItem(LAST_USER_KEY, userId);
  return mismatch;
}
