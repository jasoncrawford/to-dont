import { parseCspReports, MAX_BODY_BYTES } from '../../lib/csp-report';

/**
 * POST /api/csp-report - Receives Content-Security-Policy violation reports
 * (vercel.json's `report-uri` / `report-to`) and logs them, so they show up in
 * the Vercel function logs. No auth: browsers send these without credentials.
 *
 * Uses the Web-standard handler signature rather than (req, res): the Node
 * helpers only expose bodies for a few content types, and drop
 * application/csp-report and application/reports+json.
 */

async function readCapped(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get('content-length'));
  if (declared > MAX_BODY_BYTES) return null;
  if (!request.body) return '';

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function POST(request: Request): Promise<Response> {
  const body = await readCapped(request);
  if (body === null) {
    return new Response(null, { status: 413 });
  }

  const result = parseCspReports(request.headers.get('content-type') ?? undefined, body);
  if (!result.ok) {
    return Response.json({ error: result.error }, { status: 400 });
  }

  const userAgent = request.headers.get('user-agent')?.slice(0, 500);
  for (const report of result.reports) {
    console.warn('CSP violation', JSON.stringify({ userAgent, ...report }));
  }
  return new Response(null, { status: 204 });
}
