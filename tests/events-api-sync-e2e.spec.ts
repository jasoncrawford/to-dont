import { test, expect } from '@playwright/test';
import { randomUUID } from 'crypto';
import { testServerUrl } from './test-ports';
import { ensureRunUser, RunUser } from './sync-test-users';
import { CLIENT_VERSION, CLIENT_VERSION_HEADER, MIN_CLIENT_VERSION } from '../lib/client-version';

/**
 * Events API tests - verifies the event sourcing endpoints.
 * Uses the sync-e2e-api project (Playwright starts vercel dev for the API).
 * Requests are made as this run's own test users (tests/sync-test-users.ts),
 * so concurrent runs sharing local Supabase don't see each other's events.
 *
 * Run with: npx playwright test --project=sync-e2e tests/events-api-sync-e2e.spec.ts
 */

const API_URL = testServerUrl('api');
const BEARER_TOKEN = process.env.SYNC_BEARER_TOKEN || '';

let user: RunUser;

function uuid() {
  return randomUUID();
}

async function apiPost(endpoint: string, body: Record<string, unknown>) {
  const response = await fetch(`${API_URL}${endpoint}`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${user.token}`,
      'Content-Type': 'application/json',
      [CLIENT_VERSION_HEADER]: String(CLIENT_VERSION),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`API POST ${endpoint} failed: ${response.status} - ${text}`);
  }
  return response.json();
}

async function apiGet(endpoint: string) {
  const response = await fetch(`${API_URL}${endpoint}`, {
    headers: {
      'Authorization': `Bearer ${user.token}`,
    },
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`API GET ${endpoint} failed: ${response.status} - ${text}`);
  }
  return response.json();
}

async function rawPost(body: unknown, token = user.token) {
  return fetch(`${API_URL}/api/events`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
      [CLIENT_VERSION_HEADER]: String(CLIENT_VERSION),
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

function validEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    itemId: uuid(),
    type: 'item_created',
    field: null,
    value: { text: 'x', position: 'n' },
    timestamp: Date.now(),
    clientId: 'test-client',
    ...overrides,
  };
}

test.describe('Events API', () => {
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(60000);

  const testClientId = 'test-client-' + Date.now();

  test.beforeAll(async () => {
    user = await ensureRunUser('api-a');
  });

  test('POST /api/events stores events with seq assigned', async () => {
    const eventId = uuid();
    const itemId = uuid();

    const result = await apiPost('/api/events', {
      events: [{
        id: eventId,
        itemId: itemId,
        type: 'item_created',
        field: null,
        value: { text: 'Test item', position: 'n' },
        timestamp: Date.now(),
        clientId: testClientId,
      }],
    });

    expect(result.events).toHaveLength(1);
    expect(result.events[0].id).toBe(eventId);
    expect(result.events[0].itemId).toBe(itemId);
    expect(result.events[0].type).toBe('item_created');
    expect(result.events[0].seq).toBeGreaterThan(0);
  });

  test('POST /api/events is idempotent (same UUID = no duplicate)', async () => {
    const eventId = uuid();
    const itemId = uuid();
    const event = {
      id: eventId,
      itemId: itemId,
      type: 'item_created' as const,
      field: null,
      value: { text: 'Idempotent test' },
      timestamp: Date.now(),
      clientId: testClientId,
    };

    // Insert once
    const result1 = await apiPost('/api/events', { events: [event] });
    expect(result1.events).toHaveLength(1);

    // Insert again with same ID
    const result2 = await apiPost('/api/events', { events: [event] });
    expect(result2.events).toHaveLength(1);
    // Should return the same event (not a duplicate) — same ID and type
    expect(result2.events[0].id).toBe(eventId);
    expect(result2.events[0].type).toBe('item_created');
  });

  test('POST /api/events handles multiple events in one request', async () => {
    const itemId = uuid();
    const events = [
      {
        id: uuid(),
        itemId: itemId,
        type: 'item_created' as const,
        field: null,
        value: { text: 'Batch item', position: 'n' },
        timestamp: Date.now(),
        clientId: testClientId,
      },
      {
        id: uuid(),
        itemId: itemId,
        type: 'field_changed' as const,
        field: 'text',
        value: 'Updated batch item',
        timestamp: Date.now() + 1,
        clientId: testClientId,
      },
    ];

    const result = await apiPost('/api/events', { events });
    expect(result.events).toHaveLength(2);
    // Seqs should be in order
    expect(result.events[1].seq).toBeGreaterThan(result.events[0].seq);
  });

  test('GET /api/events?since=0 returns events in order', async () => {
    // Insert an event to ensure there's at least one
    await apiPost('/api/events', {
      events: [{
        id: uuid(),
        itemId: uuid(),
        type: 'item_created',
        field: null,
        value: { text: 'Query test' },
        timestamp: Date.now(),
        clientId: testClientId,
      }],
    });

    const result = await apiGet('/api/events?since=0');
    expect(result.events).toBeDefined();
    expect(Array.isArray(result.events)).toBe(true);
    expect(result.events.length).toBeGreaterThan(0);
    // Events should be ordered by seq
    for (let i = 1; i < result.events.length; i++) {
      expect(result.events[i].seq).toBeGreaterThan(result.events[i - 1].seq);
    }
  });

  test('GET /api/events?since=N returns only newer events', async () => {
    // Insert two events in a single batch. The first has a lower seq than
    // the second. We immediately query ?since=firstSeq and check the filter.
    const baselineId = uuid();
    const newEventId = uuid();
    const baselineItemId = uuid();
    const newItemId = uuid();

    let verified = false;
    for (let attempt = 0; attempt < 5 && !verified; attempt++) {
      const result = await apiPost('/api/events', {
        events: [
          { id: baselineId, itemId: baselineItemId, type: 'item_created', field: null, value: { text: 'Baseline event' }, timestamp: Date.now(), clientId: testClientId },
          { id: newEventId, itemId: newItemId, type: 'item_created', field: null, value: { text: 'After cursor' }, timestamp: Date.now() + 1, clientId: testClientId },
        ],
      });

      const baselineEvent = result.events.find((e: any) => e.id === baselineId);
      const newEvent = result.events.find((e: any) => e.id === newEventId);
      if (!baselineEvent || !newEvent) continue;

      // Verify ordering from the POST response
      expect(newEvent.seq).toBeGreaterThan(baselineEvent.seq);

      // Immediately query with since=baselineSeq
      const queryResult = await apiGet(`/api/events?since=${baselineEvent.seq}`);
      if (queryResult.events.length === 0) continue; // Deleted between insert and query

      // The new event should be in the results
      const foundNew = queryResult.events.find((e: any) => e.id === newEventId);
      if (!foundNew) continue;

      // Should NOT contain the baseline event
      expect(queryResult.events.every((e: any) => e.seq > baselineEvent.seq)).toBe(true);
      verified = true;
    }
    expect(verified).toBe(true);
  });

  test('GET /api/events respects limit parameter', async () => {
    const result = await apiGet('/api/events?since=0&limit=2');
    expect(result.events.length).toBeLessThanOrEqual(2);
  });

  test('POST /api/events rejects empty events array', async () => {
    const response = await fetch(`${API_URL}/api/events`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${BEARER_TOKEN}`,
        'Content-Type': 'application/json',
        [CLIENT_VERSION_HEADER]: String(CLIENT_VERSION),
      },
      body: JSON.stringify({ events: [] }),
    });
    expect(response.status).toBe(400);
  });

  test('POST /api/events rejects unauthorized requests', async () => {
    const response = await fetch(`${API_URL}/api/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [CLIENT_VERSION_HEADER]: String(CLIENT_VERSION),
      },
      body: JSON.stringify({ events: [{ id: uuid(), itemId: uuid(), type: 'item_created', field: null, value: {}, timestamp: Date.now(), clientId: 'x' }] }),
    });
    expect(response.status).toBe(401);
  });

  // Issue #226: out-of-date clients must not write
  test('POST /api/events rejects pushes from out-of-date clients with 426', async () => {
    const send = (headers: Record<string, string>) => fetch(`${API_URL}/api/events`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${user.token}`, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ events: [validEvent()] }),
    });

    // Clients from before the version gate send no version
    const missing = await send({});
    expect(missing.status).toBe(426);
    expect((await missing.json()).index).toBeUndefined();

    const old = await send({ [CLIENT_VERSION_HEADER]: String(MIN_CLIENT_VERSION - 1) });
    expect(old.status).toBe(426);

    const current = await send({ [CLIENT_VERSION_HEADER]: String(CLIENT_VERSION) });
    expect(current.status).toBe(200);
  });

  test('GET /api/events does not require a client version', async () => {
    const response = await fetch(`${API_URL}/api/events?since=0`, {
      headers: { 'Authorization': `Bearer ${user.token}` },
    });
    expect(response.status).toBe(200);
  });

  test('POST /api/events returns 400 for malformed bodies', async () => {
    const bad: unknown[] = [
      'not json',
      '[]',
      'null',
      {},
      { events: 'nope' },
      { events: Array.from({ length: 501 }, () => validEvent()) },
      { events: [validEvent({ id: 'not-a-uuid' })] },
      { events: [validEvent({ itemId: 'item-1' })] },
      { events: [validEvent({ type: 'bogus' })] },
      { events: [validEvent({ type: 'field_changed', field: 'bogus', value: 1 })] },
      { events: [validEvent({ timestamp: 'yesterday' })] },
      { events: [validEvent({ value: 'x'.repeat(64 * 1024) })] },
      { events: [validEvent()], userId: 'not-a-uuid' },
    ];
    for (const body of bad) {
      const response = await rawPost(body, BEARER_TOKEN);
      expect(response.status, `body: ${JSON.stringify(body).slice(0, 100)}`).toBe(400);
    }
  });

  test('POST /api/events 400 names the index of the rejected event (#207)', async () => {
    const response = await rawPost({ events: [validEvent(), validEvent({ type: 'bogus' })] });
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.index).toBe(1);
    expect(body.error).toMatch(/events\[1\]/);
  });

  test('GET /api/events clamps negative limit and since', async () => {
    const result = await apiGet('/api/events?since=-5&limit=-1');
    expect(result.events.length).toBeLessThanOrEqual(1);
  });

  test("a user cannot retrieve another user's event by submitting its id", async () => {
    const tokenA = user.token;
    const tokenB = (await ensureRunUser('api-b')).token;

    const eventA = validEvent({ value: { text: 'secret of A', position: 'n' } });
    const resA = await rawPost({ events: [eventA] }, tokenA);
    expect(resA.status).toBe(200);
    expect((await resA.json()).events).toHaveLength(1);

    // B submits an event reusing A's event id
    const resB = await rawPost({ events: [{ ...eventA, value: { text: 'B', position: 'n' } }] }, tokenB);
    expect(resB.status).toBe(200);
    const bodyB = await resB.json();
    expect(bodyB.events).toHaveLength(0);
    expect(JSON.stringify(bodyB)).not.toContain('secret of A');
  });

  test('GET /api/events returns only the caller\'s events', async () => {
    const other = await ensureRunUser('api-b');
    const theirs = validEvent({ value: { text: 'not mine', position: 'n' } });
    expect((await rawPost({ events: [theirs] }, other.token)).status).toBe(200);
    const result = await apiGet('/api/events?since=0&limit=1000');
    expect(result.events.some((e: any) => e.id === theirs.id)).toBe(false);
  });

  test('DELETE /api/events is not supported, even with the admin token (#217)', async () => {
    // Clearing every user's events would wipe concurrent test runs' data;
    // tests clear only their own users' events (tests/sync-test-users.ts).
    const response = await fetch(`${API_URL}/api/events`, {
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${BEARER_TOKEN}` },
    });
    expect(response.status).toBe(405);
  });
});
