import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Local Supabase must not use the CLI default ports (543xx), so this project's
// stack can run alongside other local Supabase projects (issue #168). The URL
// in the committed env files and test fallbacks must match the API port.

const root = resolve(__dirname, '../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');

const DEFAULT_PORTS = [54320, 54321, 54322, 54323, 54324, 54325, 54326, 54327, 54329];

function configPorts(): Record<string, number> {
  const ports: Record<string, number> = {};
  let section = '';
  for (const line of read('supabase/config.toml').split('\n')) {
    const header = line.match(/^\[([^\]]+)\]/);
    if (header) { section = header[1]; continue; }
    const m = line.match(/^\s*(port|shadow_port|smtp_port|pop3_port)\s*=\s*(\d+)/);
    if (m) ports[`${section}.${m[1]}`] = Number(m[2]);
  }
  return ports;
}

describe('local Supabase ports', () => {
  it('config.toml does not use any Supabase CLI default port', () => {
    const ports = configPorts();
    expect(Object.keys(ports).length).toBeGreaterThan(0);
    for (const [key, port] of Object.entries(ports)) {
      expect(DEFAULT_PORTS, `${key} = ${port}`).not.toContain(port);
    }
  });

  it('env files and test fallbacks point at the configured API port', () => {
    const apiPort = configPorts()['api.port'];
    const url = `http://127.0.0.1:${apiPort}`;
    for (const file of ['.env.test', '.env.example']) {
      expect(read(file), file).toContain(`SUPABASE_URL=${url}\n`);
    }
    expect(read('tests/sync-e2e.spec.ts')).toContain(`'${url}'`);
  });
});
