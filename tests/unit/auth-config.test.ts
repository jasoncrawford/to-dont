import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// To-Don't is invite-only (issue #185): self-service signup is disabled and
// accounts are created by an admin. These settings live in config.toml so the
// production auth configuration is recorded in the repo, not dashboard-only.

const config = readFileSync(resolve(__dirname, '../../supabase/config.toml'), 'utf8');

function setting(section: string, key: string): string | undefined {
  let current = '';
  for (const line of config.split('\n')) {
    const header = line.match(/^\[([^\]]+)\]/);
    if (header) { current = header[1]; continue; }
    if (current !== section) continue;
    const m = line.match(/^\s*(\w+)\s*=\s*(.*?)\s*$/);
    if (m && m[1] === key) return m[2];
  }
  return undefined;
}

describe('Supabase auth config', () => {
  it('disables self-service signup', () => {
    expect(setting('auth', 'enable_signup')).toBe('false');
    expect(setting('auth', 'enable_anonymous_sign_ins')).toBe('false');
  });

  it('disables the SMS provider without the key deprecated in Supabase CLI v3', () => {
    // `[auth.sms] enable_signup` is deprecated (removed in CLI v4) and was
    // always the phone provider's on/off switch. `enabled = false` closes SMS
    // signup (and phone sign-in, which the app doesn't use).
    expect(setting('auth.sms', 'enabled')).toBe('false');
    expect(setting('auth.sms', 'enable_signup')).toBeUndefined();
  });

  it('keeps the email provider enabled so password sign-in works', () => {
    expect(setting('auth.email', 'enabled')).toBe('true');
    expect(setting('auth.email', 'enable_signup')).toBeUndefined();
  });

  it('requires passwords of at least 12 characters with letters and digits', () => {
    expect(Number(setting('auth', 'minimum_password_length'))).toBeGreaterThanOrEqual(12);
    expect(setting('auth', 'password_requirements')).toBe('"letters_digits"');
  });
});
