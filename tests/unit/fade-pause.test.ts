import { describe, test, expect } from 'vitest';
import { SETTINGS_ITEM_ID, projectSettings, isValidFadePauses } from '../../lib/settings';
import { projectState } from '../../lib/project-state';
import {
  isFadePaused,
  pauseFading,
  resumeFading,
  getFadeClockStart,
} from '../../src/lib/fade-pause';

const DAY = 24 * 60 * 60 * 1000;
const T0 = 1_800_000_000_000;

function settingsEvent(value: unknown, timestamp: number) {
  return {
    itemId: SETTINGS_ITEM_ID,
    type: 'field_changed' as const,
    field: 'fadePauses',
    value,
    timestamp,
  };
}

describe('projectSettings', () => {
  test('defaults to no pauses', () => {
    expect(projectSettings([])).toEqual({ fadePauses: [] });
  });

  test('takes the newest fadePauses value (last-write-wins)', () => {
    const newer = [{ start: T0, end: null }];
    const older = [{ start: T0 - DAY, end: T0 - 1 }];
    expect(projectSettings([settingsEvent(newer, 20), settingsEvent(older, 10)]))
      .toEqual({ fadePauses: newer });
  });

  test('ignores events for other items', () => {
    const events = [{ itemId: '22222222-2222-4222-8222-222222222222', type: 'field_changed' as const, field: 'fadePauses', value: [{ start: 1, end: null }], timestamp: 1 }];
    expect(projectSettings(events)).toEqual({ fadePauses: [] });
  });

  test('settings events do not create an item in projectState', () => {
    expect(projectState([settingsEvent([{ start: T0, end: null }], T0)])).toEqual([]);
  });
});

describe('isValidFadePauses', () => {
  test('accepts a list of closed and open pauses', () => {
    expect(isValidFadePauses([])).toBe(true);
    expect(isValidFadePauses([{ start: 1, end: 2 }, { start: 3, end: null }])).toBe(true);
  });

  test('rejects other shapes', () => {
    expect(isValidFadePauses(null)).toBe(false);
    expect(isValidFadePauses({ start: 1 })).toBe(false);
    expect(isValidFadePauses([{ start: 'x', end: null }])).toBe(false);
    expect(isValidFadePauses([{ start: 1 }])).toBe(false);
    expect(isValidFadePauses([{ start: 1, end: 'y' }])).toBe(false);
  });
});

describe('pauseFading / resumeFading', () => {
  test('pausing opens a pause; resuming closes it', () => {
    const paused = pauseFading([], T0);
    expect(paused).toEqual([{ start: T0, end: null }]);
    expect(isFadePaused(paused)).toBe(true);

    const resumed = resumeFading(paused, T0 + DAY);
    expect(resumed).toEqual([{ start: T0, end: T0 + DAY }]);
    expect(isFadePaused(resumed)).toBe(false);
  });

  test('pausing while paused, or resuming while running, changes nothing', () => {
    const paused = pauseFading([], T0);
    expect(pauseFading(paused, T0 + DAY)).toBe(paused);
    expect(resumeFading([], T0)).toEqual([]);
  });
});

describe('getFadeClockStart', () => {
  test('is the item clock start when fading was never paused', () => {
    expect(getFadeClockStart(T0, T0 + 5 * DAY, [])).toBe(T0);
  });

  test('freezes the item age while paused', () => {
    const pauses = [{ start: T0 + 3 * DAY, end: null }];
    const now = T0 + 10 * DAY;
    // Age is 3 days: the 7 paused days don't count
    expect(now - getFadeClockStart(T0, now, pauses)).toBe(3 * DAY);
  });

  test('a finished pause pushes the clock start later by its length', () => {
    const pauses = [{ start: T0 + 3 * DAY, end: T0 + 10 * DAY }];
    const now = T0 + 12 * DAY;
    expect(getFadeClockStart(T0, now, pauses)).toBe(T0 + 7 * DAY);
  });

  test('only the part of a pause after the clock start counts', () => {
    // Item created mid-pause: its clock starts when the pause ends
    const pauses = [{ start: T0, end: T0 + 10 * DAY }];
    const created = T0 + 4 * DAY;
    expect(getFadeClockStart(created, T0 + 11 * DAY, pauses)).toBe(T0 + 10 * DAY);
  });

  test('pauses before the clock start do not count', () => {
    const pauses = [{ start: T0 - 10 * DAY, end: T0 - 5 * DAY }];
    expect(getFadeClockStart(T0, T0 + DAY, pauses)).toBe(T0);
  });

  test('sums several pauses', () => {
    const pauses = [
      { start: T0 + DAY, end: T0 + 2 * DAY },
      { start: T0 + 5 * DAY, end: null },
    ];
    const now = T0 + 9 * DAY;
    // Active: day 0-1 and day 2-5 = 4 days
    expect(now - getFadeClockStart(T0, now, pauses)).toBe(4 * DAY);
  });

  test('a clock start in the future (snoozed) is unchanged', () => {
    const pauses = [{ start: T0, end: null }];
    expect(getFadeClockStart(T0 + 5 * DAY, T0 + DAY, pauses)).toBe(T0 + 5 * DAY);
  });
});
