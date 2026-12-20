import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isAdminBearer, MIN_BEARER_TOKEN_LENGTH } from '../../lib/auth';

// Admin bearer auth (issue #183): a static token that bypasses per-user
// scoping. It must never work in production, never fail open when unset or
// weak, and the token must not be committed to the repo.

const TOKEN = 'a'.repeat(MIN_BEARER_TOKEN_LENGTH);

describe('isAdminBearer', () => {
  it('accepts the configured token outside production', () => {
    expect(isAdminBearer(`Bearer ${TOKEN}`, { SYNC_BEARER_TOKEN: TOKEN })).toBe(true);
    expect(isAdminBearer(`Bearer ${TOKEN}`, { SYNC_BEARER_TOKEN: TOKEN, VERCEL_ENV: 'development' })).toBe(true);
    expect(isAdminBearer(`Bearer ${TOKEN}`, { SYNC_BEARER_TOKEN: TOKEN, VERCEL_ENV: 'preview' })).toBe(true);
  });

  it('rejects a wrong token', () => {
    const wrong = 'b'.repeat(MIN_BEARER_TOKEN_LENGTH);
    expect(isAdminBearer(`Bearer ${wrong}`, { SYNC_BEARER_TOKEN: TOKEN })).toBe(false);
    expect(isAdminBearer(`Bearer ${TOKEN}x`, { SYNC_BEARER_TOKEN: TOKEN })).toBe(false);
    expect(isAdminBearer(TOKEN, { SYNC_BEARER_TOKEN: TOKEN })).toBe(false);
  });

  it('is disabled in production even with the correct token', () => {
    expect(isAdminBearer(`Bearer ${TOKEN}`, { SYNC_BEARER_TOKEN: TOKEN, VERCEL_ENV: 'production' })).toBe(false);
  });

  it('fails closed when the token is unset or empty', () => {
    expect(isAdminBearer('Bearer undefined', {})).toBe(false);
    expect(isAdminBearer('Bearer ', {})).toBe(false);
    expect(isAdminBearer('Bearer ', { SYNC_BEARER_TOKEN: '' })).toBe(false);
  });

  it('is disabled when the configured token is too short', () => {
    const short = 'a'.repeat(MIN_BEARER_TOKEN_LENGTH - 1);
    expect(isAdminBearer(`Bearer ${short}`, { SYNC_BEARER_TOKEN: short })).toBe(false);
  });
});

describe('committed files', () => {
  const root = resolve(__dirname, '../..');
  for (const file of ['.env', '.env.example', '.env.test']) {
    it(`${file} does not set SYNC_BEARER_TOKEN`, () => {
      const content = readFileSync(resolve(root, file), 'utf8');
      expect(content).not.toMatch(/^SYNC_BEARER_TOKEN=\S/m);
    });
  }
});
