// Input validation for /api/events. Pure functions so they can be unit-tested
// without a server.

import type { EventPayload } from './events';
import { SETTINGS_ITEM_ID, SETTINGS_FIELDS, isValidFadePauses } from './settings';

// The sync client pushes in batches of this size (PUSH_BATCH_SIZE in src/lib/sync.js).
export const MAX_EVENTS_PER_REQUEST = 500;
// Serialized JSON size limit for a single event's value.
export const MAX_VALUE_BYTES = 32 * 1024;
const MAX_CLIENT_ID_LENGTH = 200;

const DEFAULT_LIMIT = 500;
const MAX_LIMIT = 1000;

const EVENT_TYPES = new Set(['item_created', 'field_changed', 'item_deleted']);

// Fields handled by projectState (lib/project-state.ts).
const FIELDS = new Set([
  'text', 'important', 'completed', 'completedAt', 'position', 'type',
  'level', 'indented', 'archived', 'parentId', 'snoozedUntil', 'snoozeCount',
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PostBodyResult =
  | { ok: true; events: EventPayload[]; userId?: string }
  // index: the rejected event, when one event (not the whole request) is invalid.
  // The sync client quarantines that event and pushes the rest.
  | { ok: false; error: string; index?: number };

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v);
}

function validateEvent(e: unknown): EventPayload | string {
  if (!isObject(e)) return 'must be an object';
  if (!isUuid(e.id)) return 'id must be a UUID';
  if (!isUuid(e.itemId)) return 'itemId must be a UUID';
  if (typeof e.type !== 'string' || !EVENT_TYPES.has(e.type)) return 'unknown type';

  const field = e.field ?? null;
  if (e.itemId === SETTINGS_ITEM_ID) {
    // Account settings (lib/settings.ts): only field changes to settings fields
    if (e.type !== 'field_changed') return `${e.type} not allowed on settings`;
    if (typeof field !== 'string' || !SETTINGS_FIELDS.has(field)) return 'unknown settings field';
    if (field === 'fadePauses' && !isValidFadePauses(e.value)) return 'invalid fadePauses';
  } else if (e.type === 'field_changed') {
    if (typeof field !== 'string' || !FIELDS.has(field)) return 'unknown field';
  } else if (field !== null) {
    return `field must be null for ${e.type}`;
  }

  if (typeof e.timestamp !== 'number' || !Number.isSafeInteger(e.timestamp) || e.timestamp < 0) {
    return 'timestamp must be a non-negative integer';
  }
  if (typeof e.clientId !== 'string' || e.clientId.length === 0 || e.clientId.length > MAX_CLIENT_ID_LENGTH) {
    return 'clientId must be a non-empty string';
  }

  const value = e.value ?? null;
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > MAX_VALUE_BYTES) {
    return 'value too large';
  }

  return {
    id: e.id,
    itemId: e.itemId,
    type: e.type as EventPayload['type'],
    field: field as string | null,
    value,
    timestamp: e.timestamp,
    clientId: e.clientId,
  };
}

export function validatePostBody(body: unknown): PostBodyResult {
  if (!isObject(body)) return { ok: false, error: 'Body must be a JSON object' };

  const { events, userId } = body;
  if (!Array.isArray(events) || events.length === 0) {
    return { ok: false, error: 'Missing or empty events array' };
  }
  if (events.length > MAX_EVENTS_PER_REQUEST) {
    return { ok: false, error: `Too many events (max ${MAX_EVENTS_PER_REQUEST})` };
  }
  if (userId !== undefined && userId !== null && !isUuid(userId)) {
    return { ok: false, error: 'userId must be a UUID' };
  }

  const valid: EventPayload[] = [];
  for (let i = 0; i < events.length; i++) {
    const result = validateEvent(events[i]);
    if (typeof result === 'string') {
      return { ok: false, error: `events[${i}]: ${result}`, index: i };
    }
    valid.push(result);
  }

  return { ok: true, events: valid, userId: (userId as string | null | undefined) ?? undefined };
}

type QueryValue = string | string[] | undefined;

function firstInt(v: QueryValue): number {
  const s = Array.isArray(v) ? v[0] : v;
  return parseInt(s as string, 10);
}

export function parseGetParams(query: Record<string, QueryValue>): { since: number; limit: number } {
  const rawSince = firstInt(query.since);
  const rawLimit = firstInt(query.limit);
  const since = Number.isFinite(rawSince) ? Math.max(rawSince, 0) : 0;
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), MAX_LIMIT) : DEFAULT_LIMIT;
  return { since, limit };
}
