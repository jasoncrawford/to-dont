import { describe, it, expect } from 'vitest';
import { createServer } from 'node:net';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { assignTestPorts, testServerUrl, TEST_PORT_ENV } from '../test-ports';

// The Playwright web servers used fixed ports, so concurrent `npm test` runs in
// separate checkouts failed with "port already used" (issue #195). Ports now
// come from env vars, with free ports picked when they aren't set.

describe('assignTestPorts', () => {
  it('uses ports given in the environment', () => {
    const env: NodeJS.ProcessEnv = {
      TEST_APP_PORT: '9101', TEST_API_PORT: '9102', TEST_PREVIEW_PORT: '9103', TEST_SYNC_UI_PORT: '9104',
    };
    expect(assignTestPorts(env)).toEqual({ app: 9101, api: 9102, preview: 9103, syncUi: 9104 });
  });

  it('picks distinct free ports for unset vars and records them in the environment', async () => {
    const env: NodeJS.ProcessEnv = { TEST_API_PORT: '9102' };
    const ports = assignTestPorts(env);
    expect(ports.api).toBe(9102);
    const picked = [ports.app, ports.preview, ports.syncUi];
    expect(new Set([...picked, ports.api]).size).toBe(4);
    for (const port of picked) {
      expect(port).toBeGreaterThan(1024);
      await expect(canListen(port)).resolves.toBe(true);
    }
    expect(env.TEST_APP_PORT).toBe(String(ports.app));
    expect(env.TEST_PREVIEW_PORT).toBe(String(ports.preview));
    expect(env.TEST_SYNC_UI_PORT).toBe(String(ports.syncUi));
  });

  it('is stable once assigned (the config is re-evaluated in each worker)', () => {
    const env: NodeJS.ProcessEnv = {};
    expect(assignTestPorts(env)).toEqual(assignTestPorts(env));
  });

  it('rejects invalid port values', () => {
    expect(() => assignTestPorts({ TEST_APP_PORT: 'abc' })).toThrow(/TEST_APP_PORT/);
    expect(() => assignTestPorts({ TEST_API_PORT: '70000' })).toThrow(/TEST_API_PORT/);
  });

  it('rejects the same port given for two servers', () => {
    expect(() => assignTestPorts({ TEST_APP_PORT: '9101', TEST_API_PORT: '9101' })).toThrow(/9101/);
  });
});

describe('testServerUrl', () => {
  it('builds a localhost URL from the assigned port', () => {
    const env: NodeJS.ProcessEnv = { [TEST_PORT_ENV.api]: '9202' };
    expect(testServerUrl('api', env)).toBe('http://localhost:9202');
  });

  it('fails clearly when the port was not assigned', () => {
    expect(() => testServerUrl('syncUi', {})).toThrow(/TEST_SYNC_UI_PORT/);
  });
});

describe('test files', () => {
  const root = resolve(__dirname, '../..');
  const files = [
    'playwright.config.ts',
    ...readdirSync(resolve(root, 'tests')).filter(f => /\.ts$/.test(f)).map(f => `tests/${f}`),
  ];

  it('do not hardcode web server ports', () => {
    for (const file of files) {
      const text = readFileSync(resolve(root, file), 'utf8');
      expect(text, file).not.toMatch(/localhost:\d/);
      expect(text, file).not.toMatch(/\b81(7[0-9])\b/);
    }
  });
});

function canListen(port: number): Promise<boolean> {
  return new Promise(resolvePromise => {
    const server = createServer();
    server.once('error', () => resolvePromise(false));
    server.listen(port, () => server.close(() => resolvePromise(true)));
  });
}
