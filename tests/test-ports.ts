import { execFileSync } from 'node:child_process';

/**
 * Ports for the Playwright web servers (issue #195). Each comes from an env
 * var; any that aren't set get a free port, so concurrent `npm test` runs in
 * separate checkouts don't collide. playwright.config.ts assigns them once and
 * writes them back to process.env, which workers inherit; test files then
 * build URLs with testServerUrl().
 */

export type TestServer = 'app' | 'api' | 'preview' | 'syncUi';

export const TEST_PORT_ENV: Record<TestServer, string> = {
  app: 'TEST_APP_PORT', // Vite dev server for the main e2e tests
  api: 'TEST_API_PORT', // vercel dev, for the sync suites
  preview: 'TEST_PREVIEW_PORT', // vite preview of the production build (security-headers)
  syncUi: 'TEST_SYNC_UI_PORT', // Vite dev server for sync-e2e, proxying /api to vercel dev
};

const SERVERS = Object.keys(TEST_PORT_ENV) as TestServer[];

export function assignTestPorts(env: NodeJS.ProcessEnv = process.env): Record<TestServer, number> {
  const unset = SERVERS.filter(s => !env[TEST_PORT_ENV[s]]);
  const given = SERVERS.filter(s => !unset.includes(s)).map(s => parsePort(s, env));
  const free = unset.length ? findFreePorts(unset.length, given) : [];
  unset.forEach((s, i) => { env[TEST_PORT_ENV[s]] = String(free[i]); });

  const ports = Object.fromEntries(SERVERS.map(s => [s, parsePort(s, env)])) as Record<TestServer, number>;
  const seen = new Map<number, TestServer>();
  for (const s of SERVERS) {
    const other = seen.get(ports[s]);
    if (other) {
      throw new Error(`${TEST_PORT_ENV[other]} and ${TEST_PORT_ENV[s]} are both ${ports[s]}; each test server needs its own port.`);
    }
    seen.set(ports[s], s);
  }
  return ports;
}

export function testServerUrl(server: TestServer, env: NodeJS.ProcessEnv = process.env): string {
  if (!env[TEST_PORT_ENV[server]]) {
    throw new Error(`${TEST_PORT_ENV[server]} is not set; it is assigned by playwright.config.ts.`);
  }
  return `http://localhost:${parsePort(server, env)}`;
}

function parsePort(server: TestServer, env: NodeJS.ProcessEnv): number {
  const name = TEST_PORT_ENV[server];
  const value = env[name] || '';
  const port = Number(value);
  if (!/^\d+$/.test(value) || port < 1 || port > 65535) {
    throw new Error(`${name} must be a port number (1-65535), got "${value}".`);
  }
  return port;
}

/**
 * Asks the OS for `count` distinct free ports, avoiding `exclude`. Runs in a
 * child process because Playwright evaluates the config synchronously.
 * Servers are held open together so the OS can't hand out the same port twice.
 */
function findFreePorts(count: number, exclude: number[]): number[] {
  const script = `
    const net = require('net');
    const exclude = new Set(${JSON.stringify(exclude)});
    const servers = [];
    const ports = [];
    const next = () => {
      if (ports.length === ${count}) {
        servers.forEach(s => s.close());
        process.stdout.write(JSON.stringify(ports));
        return;
      }
      const s = net.createServer();
      servers.push(s);
      s.listen(0, () => {
        const port = s.address().port;
        if (!exclude.has(port)) ports.push(port);
        next();
      });
    };
    next();
  `;
  return JSON.parse(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' }));
}
