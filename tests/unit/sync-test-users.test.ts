import { describe, it, expect } from 'vitest';
import { assignSyncRunId, runUserEmail, runUserPassword, shouldDeleteUser, STALE_USER_MS } from '../sync-test-users';

// Concurrent runs in separate checkouts share one local Supabase. Each run's
// sync tests use their own users, so they never touch another run's data
// (issue #217).

describe('assignSyncRunId', () => {
  it('generates an id once and records it in the environment', () => {
    const env: NodeJS.ProcessEnv = {};
    const id = assignSyncRunId(env);
    expect(id).toMatch(/^[0-9a-f]{12}$/);
    expect(env.SYNC_TEST_RUN_ID).toBe(id);
    expect(assignSyncRunId(env)).toBe(id);
  });

  it('gives each run a different id', () => {
    expect(assignSyncRunId({})).not.toBe(assignSyncRunId({}));
  });
});

describe('runUserEmail', () => {
  it('is unique to the run and the role', () => {
    expect(runUserEmail('abc123', 'a')).toBe('sync-run-abc123-a@to-dont.local');
    expect(runUserEmail('abc123', 'b')).not.toBe(runUserEmail('abc123', 'a'));
    expect(runUserEmail('def456', 'a')).not.toBe(runUserEmail('abc123', 'a'));
  });

  it('is stable within a run, so retried tests reuse the user', () => {
    expect(runUserEmail('abc123', 'a')).toBe(runUserEmail('abc123', 'a'));
    expect(runUserPassword('abc123', 'a')).toBe(runUserPassword('abc123', 'a'));
  });
});

describe('shouldDeleteUser', () => {
  const now = Date.parse('2026-12-26T12:00:00Z');
  const recent = new Date(now - 60_000).toISOString();
  const old = new Date(now - STALE_USER_MS - 60_000).toISOString();

  it("deletes this run's users", () => {
    expect(shouldDeleteUser({ email: runUserEmail('abc123', 'a'), created_at: recent }, 'abc123', now)).toBe(true);
  });

  it("leaves another run's recent users alone, since that run may still be going", () => {
    expect(shouldDeleteUser({ email: runUserEmail('def456', 'a'), created_at: recent }, 'abc123', now)).toBe(false);
    // A run id that extends this one is a different run
    expect(shouldDeleteUser({ email: runUserEmail('abc1234', 'a'), created_at: recent }, 'abc123', now)).toBe(false);
  });

  it('sweeps stale users left behind by killed runs', () => {
    expect(shouldDeleteUser({ email: runUserEmail('def456', 'a'), created_at: old }, 'abc123', now)).toBe(true);
  });

  it('never deletes users the tests did not create', () => {
    expect(shouldDeleteUser({ email: 'someone@example.com', created_at: old }, 'abc123', now)).toBe(false);
    expect(shouldDeleteUser({ email: 'test@to-dont.local', created_at: old }, 'abc123', now)).toBe(false);
    expect(shouldDeleteUser({ created_at: old }, 'abc123', now)).toBe(false);
  });
});
