import { describe, it, expect, afterEach } from 'vitest';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSyncServices, SYNC_PREFLIGHT_DEFAULTS } from '../sync-preflight';

// The sync e2e suites need local Supabase and a healthy `vercel dev`. When
// either is down, fail once with a clear message instead of failing every
// test downstream (issue #190).

const servers: Server[] = [];

async function serve(handler: (path: string) => { status: number; body: string }): Promise<string> {
  const server = createServer((req, res) => {
    const { status, body } = handler(req.url || '');
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(body);
  });
  servers.push(server);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** A URL nothing is listening on. */
async function deadUrl(): Promise<string> {
  const server = createServer();
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await new Promise(r => server.close(r));
  return url;
}

const healthySupabase = () => serve(() => ({ status: 200, body: '{}' }));

afterEach(async () => {
  await Promise.all(servers.splice(0).map(s => new Promise(r => s.close(r))));
});

const fast = { timeoutMs: 300, intervalMs: 50 };

describe('checkSyncServices', () => {
  it('passes when Supabase and /api/state are healthy', async () => {
    const supabaseUrl = await healthySupabase();
    const apiUrl = await serve(() => ({ status: 200, body: '[]' }));
    await expect(checkSyncServices({ supabaseUrl, apiUrl, token: 't', ...fast })).resolves.toBeUndefined();
  });

  it('says Supabase is not running, and how to start it, when it is unreachable', async () => {
    const supabaseUrl = await deadUrl();
    const apiUrl = await serve(() => ({ status: 200, body: '[]' }));
    const err = await checkSyncServices({ supabaseUrl, apiUrl, token: 't', ...fast }).catch(e => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain('Local Supabase is not running');
    expect(err.message).toContain(supabaseUrl);
    expect(err.message).toContain('npx supabase start');
  });

  it('reports the status and body when /api/state keeps failing', async () => {
    const supabaseUrl = await healthySupabase();
    const apiUrl = await serve(() => ({ status: 500, body: 'FUNCTION_INVOCATION_FAILED' }));
    const err = await checkSyncServices({ supabaseUrl, apiUrl, token: 't', ...fast }).catch(e => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain('/api/state');
    expect(err.message).toContain('500');
    expect(err.message).toContain('FUNCTION_INVOCATION_FAILED');
  });

  it('includes the tail of the vercel dev log when /api/state fails', async () => {
    const supabaseUrl = await healthySupabase();
    const apiUrl = await serve(() => ({ status: 500, body: 'oops' }));
    const logPath = join(mkdtempSync(join(tmpdir(), 'preflight-')), 'vercel-dev.log');
    writeFileSync(logPath, 'Ready!\nError: Cannot find module lib/supabase\n');
    const err = await checkSyncServices({ supabaseUrl, apiUrl, token: 't', logPath, ...fast }).catch(e => e);
    expect(err.message).toContain(logPath);
    expect(err.message).toContain('Cannot find module lib/supabase');
  });

  it('waits for /api/state to recover from transient errors', async () => {
    const supabaseUrl = await healthySupabase();
    let calls = 0;
    const apiUrl = await serve(path => {
      if (!path.startsWith('/api/state')) return { status: 200, body: '{}' };
      return ++calls < 3 ? { status: 500, body: 'warming up' } : { status: 200, body: '[]' };
    });
    await expect(checkSyncServices({ supabaseUrl, apiUrl, token: 't', timeoutMs: 2000, intervalMs: 20 })).resolves.toBeUndefined();
    expect(calls).toBe(3);
  });

  it('sends the bearer token to /api/state', async () => {
    const supabaseUrl = await healthySupabase();
    let auth: string | undefined;
    const server = createServer((req, res) => { auth = req.headers.authorization; res.end('[]'); });
    servers.push(server);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await checkSyncServices({ supabaseUrl, apiUrl, token: 'secret-token', ...fast });
    expect(auth).toBe('Bearer secret-token');
  });

  // A cold vercel dev compiles the function on the first request, which can
  // take well over 10s on a loaded machine (issue #218). An attempt may use the
  // whole remaining window, so a slow first response is waited for, not cut off.
  it('waits for a slow first response instead of cutting it off', async () => {
    const supabaseUrl = await healthySupabase();
    let calls = 0;
    const server = createServer((req, res) => {
      if (req.url?.startsWith('/api/state')) calls++;
      setTimeout(() => res.end('[]'), 400);
    });
    servers.push(server);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await checkSyncServices({ supabaseUrl, apiUrl, token: 't', timeoutMs: 2000, intervalMs: 20, attemptTimeoutMs: 1000 });
    expect(calls).toBe(1);
  });

  it('gives up when the window ends, even mid-request', async () => {
    const supabaseUrl = await healthySupabase();
    const server = createServer(() => { /* never responds */ });
    servers.push(server);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const started = Date.now();
    const err = await checkSyncServices({ supabaseUrl, apiUrl, token: 't', timeoutMs: 300, intervalMs: 50 }).catch(e => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain('/api/state');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('defaults to a window long enough for a cold vercel dev', () => {
    expect(SYNC_PREFLIGHT_DEFAULTS.timeoutMs).toBeGreaterThanOrEqual(120_000);
    expect(SYNC_PREFLIGHT_DEFAULTS.attemptTimeoutMs).toBeGreaterThanOrEqual(60_000);
  });

  // Each API function compiles on its first request, so warm /api/events too;
  // otherwise the first events test pays for the cold compile (issue #218).
  it('also checks /api/events, warming it up', async () => {
    const supabaseUrl = await healthySupabase();
    const paths: string[] = [];
    const apiUrl = await serve(path => { paths.push(path); return { status: 200, body: '{}' }; });
    await checkSyncServices({ supabaseUrl, apiUrl, token: 't', ...fast });
    expect(paths.some(p => p.startsWith('/api/state'))).toBe(true);
    expect(paths.some(p => p.startsWith('/api/events'))).toBe(true);
  });

  it('reports /api/events when it keeps failing', async () => {
    const supabaseUrl = await healthySupabase();
    const apiUrl = await serve(path => (path.startsWith('/api/events')
      ? { status: 500, body: 'events broke' }
      : { status: 200, body: '{}' }));
    const err = await checkSyncServices({ supabaseUrl, apiUrl, token: 't', ...fast }).catch(e => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain('/api/events');
    expect(err.message).toContain('events broke');
  });
});
