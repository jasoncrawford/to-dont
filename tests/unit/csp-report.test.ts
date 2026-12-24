import { describe, it, expect } from 'vitest';
import {
  parseCspReports,
  MAX_REPORTS_PER_REQUEST,
  MAX_FIELD_LENGTH,
} from '../../lib/csp-report';

// Legacy `report-uri` body (Firefox, Safari, older Chrome)
const legacy = {
  'csp-report': {
    'document-uri': 'https://todont.app/',
    referrer: '',
    'violated-directive': 'connect-src',
    'effective-directive': 'connect-src',
    'original-policy': "default-src 'self'",
    disposition: 'enforce',
    'blocked-uri': 'https://evil.example',
    'status-code': 200,
    'source-file': 'https://todont.app/assets/index.js',
    'line-number': 12,
    'column-number': 34,
    'script-sample': 'secret text typed by the user',
  },
};

// Reporting API body (`report-to`, current Chrome)
const reportingApi = [
  {
    type: 'csp-violation',
    age: 10,
    url: 'https://todont.app/',
    user_agent: 'Mozilla/5.0',
    body: {
      documentURL: 'https://todont.app/',
      blockedURL: 'https://evil.example',
      effectiveDirective: 'connect-src',
      originalPolicy: "default-src 'self'",
      disposition: 'enforce',
      statusCode: 200,
      sourceFile: 'https://todont.app/assets/index.js',
      lineNumber: 12,
      columnNumber: 34,
      sample: 'secret text typed by the user',
    },
  },
];

const expected = {
  documentURL: 'https://todont.app/',
  blockedURL: 'https://evil.example',
  effectiveDirective: 'connect-src',
  disposition: 'enforce',
  statusCode: 200,
  sourceFile: 'https://todont.app/assets/index.js',
  lineNumber: 12,
  columnNumber: 34,
};

describe('parseCspReports', () => {
  it('normalizes a legacy application/csp-report body', () => {
    const result = parseCspReports('application/csp-report', JSON.stringify(legacy));
    expect(result).toEqual({ ok: true, reports: [expected] });
  });

  it('normalizes an application/reports+json body', () => {
    const result = parseCspReports('application/reports+json', JSON.stringify(reportingApi));
    expect(result).toEqual({ ok: true, reports: [{ ...expected, userAgent: 'Mozilla/5.0' }] });
  });

  it('accepts application/json and content-type parameters', () => {
    expect(parseCspReports('application/json', JSON.stringify(legacy)).ok).toBe(true);
    expect(parseCspReports('application/csp-report; charset=utf-8', JSON.stringify(legacy)).ok).toBe(true);
  });

  it('does not log script samples or the full policy', () => {
    for (const [type, body] of [
      ['application/csp-report', legacy],
      ['application/reports+json', reportingApi],
    ] as const) {
      const result = parseCspReports(type, JSON.stringify(body));
      expect(JSON.stringify(result)).not.toContain('secret');
      expect(JSON.stringify(result)).not.toContain('default-src');
    }
  });

  it('ignores Reporting API reports that are not CSP violations', () => {
    const body = [{ type: 'deprecation', url: 'https://todont.app/', body: { id: 'x' } }, ...reportingApi];
    const result = parseCspReports('application/reports+json', JSON.stringify(body));
    expect(result.ok && result.reports).toHaveLength(1);
  });

  it('caps the number of reports per request', () => {
    const body = Array.from({ length: MAX_REPORTS_PER_REQUEST + 5 }, () => reportingApi[0]);
    const result = parseCspReports('application/reports+json', JSON.stringify(body));
    expect(result.ok && result.reports).toHaveLength(MAX_REPORTS_PER_REQUEST);
  });

  it('truncates long fields', () => {
    const long = 'https://todont.app/?' + 'a'.repeat(5000);
    const body = { 'csp-report': { ...legacy['csp-report'], 'document-uri': long } };
    const result = parseCspReports('application/csp-report', JSON.stringify(body));
    expect(result.ok && result.reports[0].documentURL!.length).toBe(MAX_FIELD_LENGTH);
  });

  it('drops fields of the wrong type', () => {
    const body = { 'csp-report': { 'blocked-uri': { nested: true }, 'line-number': '12' } };
    const result = parseCspReports('application/csp-report', JSON.stringify(body));
    expect(result).toEqual({ ok: true, reports: [{}] });
  });

  it('rejects unsupported content types', () => {
    expect(parseCspReports('text/plain', JSON.stringify(legacy)).ok).toBe(false);
    expect(parseCspReports(undefined, JSON.stringify(legacy)).ok).toBe(false);
  });

  it('rejects invalid JSON and bodies of the wrong shape', () => {
    expect(parseCspReports('application/csp-report', 'not json').ok).toBe(false);
    expect(parseCspReports('application/csp-report', '[]').ok).toBe(false);
    expect(parseCspReports('application/csp-report', '{"other": 1}').ok).toBe(false);
    expect(parseCspReports('application/reports+json', '{}').ok).toBe(false);
    expect(parseCspReports('application/reports+json', '[1, null, "x"]')).toEqual({ ok: true, reports: [] });
  });
});
