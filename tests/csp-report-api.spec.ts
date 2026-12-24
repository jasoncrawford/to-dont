import { test, expect } from '@playwright/test';
import { testServerUrl } from './test-ports';

/**
 * POST /api/csp-report, run against vercel dev (the sync-e2e-api project) so
 * the real Vercel Node runtime handles the content types browsers send.
 */

const API_URL = `${testServerUrl('api')}/api/csp-report`;

const legacy = {
  'csp-report': {
    'document-uri': 'https://todont.example/',
    'effective-directive': 'connect-src',
    'blocked-uri': 'https://blocked.invalid',
    disposition: 'enforce',
  },
};

const reportingApi = [
  {
    type: 'csp-violation',
    url: 'https://todont.example/',
    user_agent: 'test',
    body: {
      documentURL: 'https://todont.example/',
      effectiveDirective: 'connect-src',
      blockedURL: 'https://blocked.invalid',
      disposition: 'enforce',
    },
  },
];

function post(contentType: string, body: string) {
  // No Authorization header: browsers send reports without credentials
  return fetch(API_URL, { method: 'POST', headers: { 'Content-Type': contentType }, body });
}

test('accepts a legacy report-uri report', async () => {
  const response = await post('application/csp-report', JSON.stringify(legacy));
  expect(response.status).toBe(204);
});

test('accepts a Reporting API report', async () => {
  const response = await post('application/reports+json', JSON.stringify(reportingApi));
  expect(response.status).toBe(204);
});

test('rejects malformed reports', async () => {
  expect((await post('application/csp-report', 'not json')).status).toBe(400);
  expect((await post('text/plain', JSON.stringify(legacy))).status).toBe(400);
});

test('rejects oversized bodies', async () => {
  const huge = JSON.stringify([{ type: 'csp-violation', body: { documentURL: 'x'.repeat(100_000) } }]);
  expect((await post('application/reports+json', huge)).status).toBe(413);
});

test('rejects other methods', async () => {
  const response = await fetch(API_URL);
  expect(response.status).toBe(405);
});
