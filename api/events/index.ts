import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getAuthResult } from '../../lib/auth';
import { getSupabase } from '../../lib/supabase';
import { DbEvent, toDbEvent, fromDbEvent } from '../../lib/events';
import { validatePostBody, parseGetParams } from '../../lib/event-validation';
import { withLogging } from '../../lib/log';
import { CLIENT_VERSION_HEADER, isClientVersionSupported } from '../../lib/client-version';

export default withLogging(async function handler(req: VercelRequest, res: VercelResponse) {
  const auth = await getAuthResult(req);
  if (!auth.authenticated) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  if (req.method === 'POST') {
    return handlePost(req, res, auth.userId);
  } else if (req.method === 'GET') {
    return handleGet(req, res, auth.userId);
  } else {
    return res.status(405).json({ error: 'Method not allowed' });
  }
});

async function handlePost(req: VercelRequest, res: VercelResponse, userId: string | null) {
  // Out-of-date clients may not write (lib/client-version.ts). No index, so the
  // client keeps all its events and retries rather than quarantining one.
  if (!isClientVersionSupported(req.headers[CLIENT_VERSION_HEADER.toLowerCase()])) {
    return res.status(426).json({ error: 'Client out of date; reload to update' });
  }

  // req.body is parsed lazily and throws on invalid JSON
  let body: unknown;
  try {
    body = req.body;
  } catch {
    return res.status(400).json({ error: 'Invalid JSON body' });
  }
  const validation = validatePostBody(body);
  if (!validation.ok) {
    return res.status(400).json({ error: validation.error, index: validation.index });
  }
  const { events, userId: bodyUserId } = validation;

  const supabase = getSupabase();
  const dbEvents = events.map(e => {
    const dbEvent = toDbEvent(e);
    // JWT users: inject their user_id. Bearer-token callers can pass userId in body (for tests).
    const effectiveUserId = userId ?? bodyUserId ?? null;
    return { ...dbEvent, user_id: effectiveUserId };
  });

  // Insert with ON CONFLICT DO NOTHING for idempotency
  const { error } = await supabase
    .from('events')
    .upsert(dbEvents, { onConflict: 'id', ignoreDuplicates: true });

  if (error) {
    console.error('Error inserting events:', error);
    return res.status(500).json({ error: 'Failed to insert events' });
  }

  // Return the inserted events with their server-assigned seq numbers
  // Re-fetch to get seq values (upsert with ignoreDuplicates may not return all).
  // JWT users: scope to their own events, so submitting an id that already
  // belongs to another user does not return that user's event.
  const eventIds = events.map(e => e.id);
  let query = supabase
    .from('events')
    .select('*')
    .in('id', eventIds)
    .order('seq', { ascending: true });
  if (userId) {
    query = query.eq('user_id', userId);
  }

  const { data: inserted, error: fetchError } = await query;

  if (fetchError) {
    console.error('Error fetching inserted events:', fetchError);
    return res.status(500).json({ error: 'Failed to fetch inserted events' });
  }

  const result = (inserted || []).map((e: DbEvent) => fromDbEvent(e));
  return res.status(200).json({ events: result });
}

async function handleGet(req: VercelRequest, res: VercelResponse, userId: string | null) {
  const { since, limit } = parseGetParams(req.query);

  const supabase = getSupabase();

  let query = supabase
    .from('events')
    .select('*')
    .gt('seq', since)
    .order('seq', { ascending: true })
    .limit(limit);

  // JWT users: filter to their own events
  if (userId) {
    query = query.eq('user_id', userId);
  }

  const { data, error } = await query;

  if (error) {
    console.error('Error fetching events:', error);
    return res.status(500).json({ error: 'Failed to fetch events' });
  }

  const result = (data || []).map((e: DbEvent) => fromDbEvent(e));
  return res.status(200).json({ events: result });
}
