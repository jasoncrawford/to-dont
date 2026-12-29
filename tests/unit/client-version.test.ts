import { describe, it, expect } from 'vitest';
import { CLIENT_VERSION, MIN_CLIENT_VERSION, isClientVersionSupported } from '../../lib/client-version';

describe('isClientVersionSupported', () => {
  it('accepts the current client version', () => {
    expect(isClientVersionSupported(String(CLIENT_VERSION))).toBe(true);
  });

  it('current clients are never below the minimum', () => {
    expect(CLIENT_VERSION).toBeGreaterThanOrEqual(MIN_CLIENT_VERSION);
  });

  it('rejects a missing header (clients from before the version gate)', () => {
    expect(isClientVersionSupported(undefined)).toBe(false);
  });

  it('rejects versions below the minimum', () => {
    expect(isClientVersionSupported(String(MIN_CLIENT_VERSION - 1))).toBe(false);
  });

  it('rejects malformed values', () => {
    for (const v of ['', 'abc', '1.5', '-1', ' 1']) {
      expect(isClientVersionSupported(v)).toBe(false);
    }
  });

  it('uses the first value of a repeated header', () => {
    expect(isClientVersionSupported([String(CLIENT_VERSION), '0'])).toBe(true);
  });
});
