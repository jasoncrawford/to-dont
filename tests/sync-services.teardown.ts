import { test } from '@playwright/test';
import { deleteRunUsers } from './sync-test-users';

// Runs after the sync e2e projects finish: deletes this run's test users and
// their events, and any left behind by killed runs (issue #217).
test("delete this run's test users", async () => {
  let deleted: number;
  try {
    deleted = await deleteRunUsers();
  } catch (e) {
    // Supabase unreachable: sync-setup has already failed with the cause, and
    // a later run's sweep removes the users.
    if (e instanceof TypeError && e.message === 'fetch failed') {
      console.log('Skipped deleting sync test users: local Supabase is unreachable');
      return;
    }
    throw e;
  }
  console.log(`Deleted ${deleted} sync test user(s)`);
});
