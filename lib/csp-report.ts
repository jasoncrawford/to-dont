/**
 * Parsing for Content-Security-Policy violation reports sent to
 * POST /api/csp-report (issue #204). Browsers send one of two formats:
 *
 * - `application/csp-report`: the legacy `report-uri` format, a single
 *   `{"csp-report": {...}}` object with kebab-case keys.
 * - `application/reports+json`: the Reporting API (`report-to`) format, an
 *   array of `{type, url, user_agent, body: {...}}` with camelCase keys.
 *
 * Both are normalized to a small summary for logging. The endpoint is public,
 * so the summary keeps only known scalar fields, truncates them, and caps the
 * number of reports. Script samples and the full policy are dropped: a sample
 * can contain user text, and the policy is already in vercel.json.
 */

export const MAX_REPORTS_PER_REQUEST = 20;
export const MAX_FIELD_LENGTH = 500;
export const MAX_BODY_BYTES = 64 * 1024;

export interface CspReportSummary {
  documentURL?: string;
  blockedURL?: string;
  effectiveDirective?: string;
  disposition?: string;
  statusCode?: number;
  sourceFile?: string;
  lineNumber?: number;
  columnNumber?: number;
  userAgent?: string;
}

export type ParseResult =
  | { ok: true; reports: CspReportSummary[] }
  | { ok: false; error: string };

const LEGACY_TYPES = new Set(['application/csp-report', 'application/json']);
const REPORTING_API_TYPE = 'application/reports+json';

type StringField = 'documentURL' | 'blockedURL' | 'effectiveDirective' | 'disposition' | 'sourceFile';
type NumberField = 'statusCode' | 'lineNumber' | 'columnNumber';

// summary field -> [Reporting API key, legacy key]
const STRING_FIELDS: [StringField, string, string][] = [
  ['documentURL', 'documentURL', 'document-uri'],
  ['blockedURL', 'blockedURL', 'blocked-uri'],
  ['effectiveDirective', 'effectiveDirective', 'effective-directive'],
  ['disposition', 'disposition', 'disposition'],
  ['sourceFile', 'sourceFile', 'source-file'],
];
const NUMBER_FIELDS: [NumberField, string, string][] = [
  ['statusCode', 'statusCode', 'status-code'],
  ['lineNumber', 'lineNumber', 'line-number'],
  ['columnNumber', 'columnNumber', 'column-number'],
];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function truncate(value: string): string {
  return value.length > MAX_FIELD_LENGTH ? value.slice(0, MAX_FIELD_LENGTH) : value;
}

function summarize(body: Record<string, unknown>, keyIndex: 1 | 2, userAgent?: unknown): CspReportSummary {
  const summary: CspReportSummary = {};
  for (const fields of STRING_FIELDS) {
    const value = body[fields[keyIndex]];
    if (typeof value === 'string') summary[fields[0]] = truncate(value);
  }
  // Legacy reports from some browsers only have violated-directive
  if (summary.effectiveDirective === undefined && typeof body['violated-directive'] === 'string') {
    summary.effectiveDirective = truncate(body['violated-directive']);
  }
  for (const fields of NUMBER_FIELDS) {
    const value = body[fields[keyIndex]];
    if (typeof value === 'number' && Number.isFinite(value)) summary[fields[0]] = value;
  }
  if (typeof userAgent === 'string') summary.userAgent = truncate(userAgent);
  return summary;
}

export function parseCspReports(contentType: string | undefined, rawBody: string): ParseResult {
  const type = (contentType ?? '').split(';')[0].trim().toLowerCase();
  if (type !== REPORTING_API_TYPE && !LEGACY_TYPES.has(type)) {
    return { ok: false, error: 'Unsupported content type' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return { ok: false, error: 'Invalid JSON' };
  }

  if (type === REPORTING_API_TYPE) {
    if (!Array.isArray(parsed)) return { ok: false, error: 'Expected an array of reports' };
    const reports = parsed
      .filter(r => isObject(r) && r.type === 'csp-violation' && isObject(r.body))
      .slice(0, MAX_REPORTS_PER_REQUEST)
      .map(r => summarize(r.body as Record<string, unknown>, 1, r.user_agent));
    return { ok: true, reports };
  }

  if (!isObject(parsed) || !isObject(parsed['csp-report'])) {
    return { ok: false, error: 'Expected a csp-report object' };
  }
  return { ok: true, reports: [summarize(parsed['csp-report'], 2)] };
}
