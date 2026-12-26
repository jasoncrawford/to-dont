import { describe, it, expect } from 'vitest';
import {
  validatePostBody,
  parseGetParams,
  MAX_EVENTS_PER_REQUEST,
  MAX_VALUE_BYTES,
} from '../../lib/event-validation';
import { SETTINGS_ITEM_ID } from '../../lib/settings';

const ID = '11111111-1111-4111-8111-111111111111';
const ITEM = '22222222-2222-4222-8222-222222222222';

function event(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    itemId: ITEM,
    type: 'field_changed',
    field: 'text',
    value: 'hello',
    timestamp: 1700000000000,
    clientId: 'client-1',
    ...overrides,
  };
}

function expectInvalid(body: unknown) {
  const result = validatePostBody(body);
  expect(result.ok).toBe(false);
}

describe('validatePostBody', () => {
  it('accepts a well-formed batch', () => {
    const result = validatePostBody({
      events: [
        event({ type: 'item_created', field: null, value: { text: 'x', position: 'n' } }),
        event({ id: '33333333-3333-4333-8333-333333333333' }),
        event({ id: '44444444-4444-4444-8444-444444444444', type: 'item_deleted', field: null, value: null }),
      ],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.events).toHaveLength(3);
      expect(result.userId).toBeUndefined();
    }
  });

  it('accepts every field the projection understands', () => {
    for (const field of ['text', 'important', 'completed', 'completedAt', 'position', 'type',
      'level', 'indented', 'archived', 'parentId', 'snoozedUntil', 'snoozeCount']) {
      expect(validatePostBody({ events: [event({ field })] }).ok).toBe(true);
    }
  });

  it('accepts a missing field on non-field_changed events (client omits undefined)', () => {
    const e = event({ type: 'item_deleted', value: null });
    delete (e as Record<string, unknown>).field;
    expect(validatePostBody({ events: [e] }).ok).toBe(true);
  });

  it('passes through a UUID body userId', () => {
    const result = validatePostBody({ events: [event()], userId: ITEM });
    expect(result.ok && result.userId).toBe(ITEM);
  });

  it('rejects a missing or non-object body', () => {
    expectInvalid(undefined);
    expectInvalid(null);
    expectInvalid('events');
    expectInvalid([event()]);
  });

  it('rejects a missing, empty, or non-array events', () => {
    expectInvalid({});
    expectInvalid({ events: [] });
    expectInvalid({ events: event() });
  });

  it('rejects too many events', () => {
    const events = Array.from({ length: MAX_EVENTS_PER_REQUEST + 1 }, () => event());
    expectInvalid({ events });
    expect(validatePostBody({ events: events.slice(1) }).ok).toBe(true);
  });

  it('rejects non-object events', () => {
    expectInvalid({ events: [null] });
    expectInvalid({ events: ['x'] });
  });

  it('rejects non-UUID ids', () => {
    expectInvalid({ events: [event({ id: 'abc' })] });
    expectInvalid({ events: [event({ id: 123 })] });
    expectInvalid({ events: [event({ itemId: 'item-1' })] });
    expectInvalid({ events: [event({ itemId: undefined })] });
    expectInvalid({ events: [event()], userId: 'not-a-uuid' });
  });

  it('rejects unknown types', () => {
    expectInvalid({ events: [event({ type: 'drop_table' })] });
    expectInvalid({ events: [event({ type: undefined })] });
  });

  it('rejects unknown or missing fields on field_changed', () => {
    expectInvalid({ events: [event({ field: 'bogus' })] });
    expectInvalid({ events: [event({ field: null })] });
    expectInvalid({ events: [event({ field: '__proto__' })] });
  });

  it('rejects a field on item_created / item_deleted', () => {
    expectInvalid({ events: [event({ type: 'item_created', field: 'text' })] });
  });

  it('rejects non-integer or negative timestamps', () => {
    expectInvalid({ events: [event({ timestamp: '1700000000000' })] });
    expectInvalid({ events: [event({ timestamp: 1.5 })] });
    expectInvalid({ events: [event({ timestamp: -1 })] });
    expectInvalid({ events: [event({ timestamp: undefined })] });
  });

  it('rejects missing or oversized clientId', () => {
    expectInvalid({ events: [event({ clientId: '' })] });
    expectInvalid({ events: [event({ clientId: 5 })] });
    expectInvalid({ events: [event({ clientId: 'x'.repeat(201) })] });
  });

  it('rejects oversized values', () => {
    expectInvalid({ events: [event({ value: 'x'.repeat(MAX_VALUE_BYTES) })] });
    expect(validatePostBody({ events: [event({ value: 'x'.repeat(MAX_VALUE_BYTES - 10) })] }).ok).toBe(true);
  });

  it('reports which event is invalid', () => {
    const result = validatePostBody({ events: [event(), event({ type: 'nope' })] });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/events\[1\]/);
      expect(result.index).toBe(1);
    }
  });

  it('gives no index when the problem is the whole request', () => {
    const tooMany = validatePostBody({
      events: Array.from({ length: MAX_EVENTS_PER_REQUEST + 1 }, () => event()),
    });
    expect(tooMany.ok === false && tooMany.index).toBeUndefined();
    const badUser = validatePostBody({ events: [event()], userId: 'nope' });
    expect(badUser.ok === false && badUser.index).toBeUndefined();
  });

  it('returns only the known keys of each event', () => {
    const result = validatePostBody({ events: [event({ extra: 'x' })] });
    expect(result.ok && Object.keys(result.events[0]).sort()).toEqual(
      ['clientId', 'field', 'id', 'itemId', 'timestamp', 'type', 'value'],
    );
  });
});

describe('validatePostBody: settings events', () => {
  const pauses = [{ start: 1700000000000, end: null }];

  it('accepts a fadePauses change on the settings item', () => {
    const result = validatePostBody({ events: [event({ itemId: SETTINGS_ITEM_ID, field: 'fadePauses', value: pauses })] });
    expect(result.ok).toBe(true);
  });

  it('rejects a malformed fadePauses value', () => {
    expectInvalid({ events: [event({ itemId: SETTINGS_ITEM_ID, field: 'fadePauses', value: [{ start: 'x' }] })] });
    expectInvalid({ events: [event({ itemId: SETTINGS_ITEM_ID, field: 'fadePauses', value: null })] });
  });

  it('rejects a settings field on an ordinary item', () => {
    expectInvalid({ events: [event({ field: 'fadePauses', value: pauses })] });
  });

  it('rejects item fields and item events on the settings item', () => {
    expectInvalid({ events: [event({ itemId: SETTINGS_ITEM_ID, field: 'text', value: 'x' })] });
    expectInvalid({ events: [event({ itemId: SETTINGS_ITEM_ID, type: 'item_created', field: null, value: {} })] });
    expectInvalid({ events: [event({ itemId: SETTINGS_ITEM_ID, type: 'item_deleted', field: null, value: null })] });
  });
});

describe('parseGetParams', () => {
  it('defaults to since=0, limit=500', () => {
    expect(parseGetParams({})).toEqual({ since: 0, limit: 500 });
  });

  it('clamps limit to 1..1000', () => {
    expect(parseGetParams({ limit: '-5' }).limit).toBe(1);
    expect(parseGetParams({ limit: '0' }).limit).toBe(1);
    expect(parseGetParams({ limit: '5000' }).limit).toBe(1000);
    expect(parseGetParams({ limit: '250' }).limit).toBe(250);
    expect(parseGetParams({ limit: 'abc' }).limit).toBe(500);
  });

  it('clamps since to >= 0', () => {
    expect(parseGetParams({ since: '-10' }).since).toBe(0);
    expect(parseGetParams({ since: '42' }).since).toBe(42);
    expect(parseGetParams({ since: 'abc' }).since).toBe(0);
  });

  it('uses the first value of a repeated query param', () => {
    expect(parseGetParams({ limit: ['10', '20'] }).limit).toBe(10);
  });
});
