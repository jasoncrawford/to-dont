import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

// CI hardening (issue #188): a compromised dependency release must not be
// adopted and run with secrets in reach without a chance to notice it.

const root = resolve(__dirname, '../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');
// Code without comments, so explanatory comments can name what they forbid.
const code = (p: string) => read(p).replace(/(^|\s)(#|\/\/).*$/gm, '');
const workflowFiles = readdirSync(resolve(root, '.github/workflows'))
  .filter(f => /\.ya?ml$/.test(f))
  .map(f => `.github/workflows/${f}`);

describe('CI hardening', () => {
  it('pins every action to a full commit SHA', () => {
    expect(workflowFiles.length).toBeGreaterThan(0);
    for (const file of workflowFiles) {
      for (const m of read(file).matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) {
        const ref = m[1];
        if (ref.startsWith('./')) continue;
        expect(ref, `${file}: ${ref}`).toMatch(/@[0-9a-f]{40}$/);
      }
    }
  });

  it('every workflow declares top-level permissions', () => {
    for (const file of workflowFiles) {
      expect(read(file), file).toMatch(/^permissions:/m);
    }
  });

  it('test workflow token is read-only', () => {
    expect(read('.github/workflows/test.yml')).toMatch(/^permissions:\n {2}contents: read\n(?! )/m);
  });

  it('auto-merge gates on the PR author, not the actor', () => {
    const wf = read('.github/workflows/dependabot-automerge.yml');
    expect(wf).toContain("github.event.pull_request.user.login == 'dependabot[bot]'");
    expect(code('.github/workflows/dependabot-automerge.yml')).not.toContain('github.actor');
  });

  it('auto-merge excludes production dependencies and maintainer changes', () => {
    const wf = read('.github/workflows/dependabot-automerge.yml');
    expect(wf).toContain('direct:development');
    expect(wf).toContain('maintainer-changes');
  });

  it('every Dependabot ecosystem has a cooldown', () => {
    const entries = read('.github/dependabot.yml').split(/^ {2}- package-ecosystem:/m).slice(1);
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(entry, entry.split('\n')[0]).toMatch(/^ {4}cooldown:\n {6}default-days: [1-9]\d*/m);
    }
  });

  it('does not pass VERCEL_TOKEN on a command line', () => {
    expect(code('playwright.config.ts')).not.toMatch(/--token/);
    for (const file of workflowFiles) {
      expect(code(file), file).not.toMatch(/--token/);
    }
  });
});
