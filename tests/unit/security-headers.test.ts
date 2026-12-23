import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Production security headers are declared in vercel.json (issue #187). This
// guards the policy itself; tests/security-headers.spec.ts checks that the
// built app still works when served with it.

interface HeaderRule {
  source: string;
  headers: { key: string; value: string }[];
}

const vercel = JSON.parse(readFileSync(resolve(__dirname, '../../vercel.json'), 'utf8'));
const rules: HeaderRule[] = vercel.headers ?? [];
const allPaths = rules.find(r => r.source === '/(.*)');

function header(key: string): string | undefined {
  return allPaths?.headers.find(h => h.key.toLowerCase() === key.toLowerCase())?.value;
}

function cspDirectives(): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const part of (header('Content-Security-Policy') ?? '').split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) map.set(name, values);
  }
  return map;
}

describe('vercel.json security headers', () => {
  it('applies a header rule to every path, unconditionally', () => {
    expect(allPaths).toBeDefined();
    // vercel dev ignores `missing` and mishandles `has`, so a condition here
    // would behave differently in production than anything we can test locally
    expect(allPaths).not.toHaveProperty('has');
    expect(allPaths).not.toHaveProperty('missing');
  });

  it('does not use legacy routes, which Vercel refuses to combine with headers', () => {
    expect(vercel.routes).toBeUndefined();
  });

  it('sets a restrictive Content-Security-Policy', () => {
    const csp = cspDirectives();
    expect(csp.get('default-src')).toEqual(["'self'"]);
    expect(csp.get('script-src')).toEqual(["'self'"]);
    expect(csp.get('style-src')).toEqual(["'self'"]);
    expect(csp.get('img-src')).toEqual(["'self'", 'data:']);
    expect(csp.get('object-src')).toEqual(["'none'"]);
    expect(csp.get('frame-ancestors')).toEqual(["'none'"]);
    expect(csp.get('base-uri')).toEqual(["'self'"]);
    expect(csp.get('form-action')).toEqual(["'self'"]);
  });

  it('allows connections only to the app and its Supabase project', () => {
    const connect = cspDirectives().get('connect-src') ?? [];
    expect(connect[0]).toBe("'self'");
    const others = connect.slice(1);
    expect(others).toHaveLength(2);
    const https = others.find(o => o.startsWith('https://'));
    const wss = others.find(o => o.startsWith('wss://'));
    expect(https).toMatch(/^https:\/\/[a-z0-9]+\.supabase\.co$/);
    expect(wss).toBe(https!.replace('https://', 'wss://'));
  });

  it('reports violations to the same-origin /api/csp-report endpoint', () => {
    const csp = cspDirectives();
    // report-uri for browsers without the Reporting API (Firefox, Safari);
    // report-to + Reporting-Endpoints for Chrome, which then ignores report-uri
    expect(csp.get('report-uri')).toEqual(['/api/csp-report']);
    expect(csp.get('report-to')).toEqual(['csp']);
    expect(header('Reporting-Endpoints')).toBe('csp="/api/csp-report"');
    expect(existsSync(resolve(__dirname, '../../api/csp-report/index.ts'))).toBe(true);
  });

  it('sets the other standard hardening headers', () => {
    expect(header('X-Content-Type-Options')).toBe('nosniff');
    expect(header('X-Frame-Options')).toBe('DENY');
    expect(header('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    const permissions = header('Permissions-Policy') ?? '';
    for (const feature of ['camera', 'microphone', 'geolocation', 'payment', 'usb']) {
      expect(permissions).toContain(`${feature}=()`);
    }
  });
});
