import { describe, test, expect } from 'vitest';
import { getSnoozeOptions, isSnoozed, getClockStart, formatSnoozeHint, formatSnoozeTime } from '../../src/lib/snooze';
import { projectState } from '../../lib/project-state';

// Local-time timestamp helper (month is 1-based for readability)
function at(y: number, m: number, d: number, h = 0, min = 0): number {
  return new Date(y, m - 1, d, h, min).getTime();
}

function optionMap(now: number): Record<string, number> {
  return Object.fromEntries(getSnoozeOptions(now).map(o => [o.label, o.until]));
}

describe('getSnoozeOptions', () => {
  // 2026-12-16 is a Wednesday
  const wedMorning = at(2026, 12, 16, 10, 0);

  test('offers the preset options in order', () => {
    expect(getSnoozeOptions(wedMorning).map(o => o.label)).toEqual([
      'This afternoon', 'Tomorrow', '2 days', '3 days',
      'This weekend', 'Next week', '1 week', '2 weeks',
    ]);
  });

  test('this afternoon is 3pm today; others are 8am', () => {
    const opts = optionMap(wedMorning);
    expect(opts['This afternoon']).toBe(at(2026, 12, 16, 15));
    expect(opts['Tomorrow']).toBe(at(2026, 12, 17, 8));
    expect(opts['2 days']).toBe(at(2026, 12, 18, 8));
    expect(opts['3 days']).toBe(at(2026, 12, 19, 8));
    expect(opts['1 week']).toBe(at(2026, 12, 23, 8));
    expect(opts['2 weeks']).toBe(at(2026, 12, 30, 8));
  });

  test('this weekend is Saturday 8am; next week is Monday 8am', () => {
    const opts = optionMap(wedMorning);
    expect(opts['This weekend']).toBe(at(2026, 12, 19, 8));
    expect(opts['Next week']).toBe(at(2026, 12, 21, 8));
  });

  test('this afternoon is omitted once it is 3pm or later', () => {
    const labels = getSnoozeOptions(at(2026, 12, 16, 15, 0)).map(o => o.label);
    expect(labels).not.toContain('This afternoon');
    expect(labels).toContain('Tomorrow');
  });

  test('this weekend is omitted on Saturday and Sunday', () => {
    expect(getSnoozeOptions(at(2026, 12, 19, 7)).map(o => o.label)).not.toContain('This weekend');
    expect(getSnoozeOptions(at(2026, 12, 20, 7)).map(o => o.label)).not.toContain('This weekend');
  });

  test('on Friday, this weekend is tomorrow', () => {
    expect(optionMap(at(2026, 12, 18, 9))['This weekend']).toBe(at(2026, 12, 19, 8));
  });

  test('on Monday, next week is the following Monday', () => {
    expect(optionMap(at(2026, 12, 21, 9))['Next week']).toBe(at(2026, 12, 28, 8));
  });

  test('on Sunday, next week is tomorrow', () => {
    expect(optionMap(at(2026, 12, 20, 9))['Next week']).toBe(at(2026, 12, 21, 8));
  });

  test('crosses month and year boundaries', () => {
    const opts = optionMap(at(2026, 12, 31, 9));
    expect(opts['Tomorrow']).toBe(at(2027, 1, 1, 8));
    expect(opts['2 weeks']).toBe(at(2027, 1, 14, 8));
  });
});

describe('isSnoozed', () => {
  test('true only while snoozedUntil is in the future', () => {
    expect(isSnoozed({ snoozedUntil: 2000 }, 1000)).toBe(true);
    expect(isSnoozed({ snoozedUntil: 2000 }, 2000)).toBe(false);
    expect(isSnoozed({ snoozedUntil: 2000 }, 3000)).toBe(false);
    expect(isSnoozed({ snoozedUntil: null }, 1000)).toBe(false);
    expect(isSnoozed({}, 1000)).toBe(false);
  });
});

describe('getClockStart', () => {
  test('is createdAt for never-snoozed items', () => {
    expect(getClockStart({ createdAt: 1000 })).toBe(1000);
  });

  test('resets to the time the item woke from snooze', () => {
    expect(getClockStart({ createdAt: 1000, snoozedUntil: 5000 })).toBe(5000);
  });

  test('never earlier than createdAt', () => {
    expect(getClockStart({ createdAt: 1000, snoozedUntil: 500 })).toBe(1000);
  });
});

describe('projectState snooze fields', () => {
  const ev = (type: any, itemId: string, field: string | null, value: any, timestamp: number) =>
    ({ type, itemId, field, value, timestamp });

  test('defaults to not snoozed with zero count', () => {
    const [item] = projectState([ev('item_created', 'a', null, { text: 'x' }, 1000)]);
    expect(item.snoozedUntil).toBeNull();
    expect(item.snoozeCount).toBe(0);
  });

  test('applies snoozedUntil and snoozeCount changes, keeping createdAt', () => {
    const [item] = projectState([
      ev('item_created', 'a', null, { text: 'x' }, 1000),
      ev('field_changed', 'a', 'snoozedUntil', 9000, 2000),
      ev('field_changed', 'a', 'snoozeCount', 1, 2000),
    ]);
    expect(item.snoozedUntil).toBe(9000);
    expect(item.snoozeCount).toBe(1);
    expect(item.createdAt).toBe(1000);
  });

  test('snoozedUntil is last-write-wins', () => {
    const [item] = projectState([
      ev('item_created', 'a', null, { text: 'x' }, 1000),
      ev('field_changed', 'a', 'snoozedUntil', 9000, 3000),
      ev('field_changed', 'a', 'snoozedUntil', 7000, 2000),
    ]);
    expect(item.snoozedUntil).toBe(9000);
  });

  test('item_created snapshot carries snooze fields', () => {
    const [item] = projectState([
      ev('item_created', 'a', null, { text: 'x', snoozedUntil: 9000, snoozeCount: 3 }, 1000),
    ]);
    expect(item.snoozedUntil).toBe(9000);
    expect(item.snoozeCount).toBe(3);
  });
});

describe('formatSnoozeHint', () => {
  // Wednesday 2026-12-16 10:00 local
  const now = new Date(2026, 11, 16, 10).getTime();
  const hour = (h: number) => new Date(2026, 0, 1, h).toLocaleTimeString([], { hour: 'numeric' });
  const weekday = (ts: number) => new Date(ts).toLocaleDateString([], { weekday: 'short' });
  const md = (ts: number) => new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });

  test('same day shows only the time', () => {
    expect(formatSnoozeHint(new Date(2026, 11, 16, 15).getTime(), now)).toBe(hour(15));
  });

  test('within a week shows only the weekday for the default 8 AM', () => {
    const until = new Date(2026, 11, 21, 8).getTime();
    expect(formatSnoozeHint(until, now)).toBe(weekday(until));
  });

  test('a week or more away shows only month and day for 8 AM', () => {
    const until = new Date(2026, 11, 23, 8).getTime();
    expect(formatSnoozeHint(until, now)).toBe(md(until));
  });

  test('non-default times are shown', () => {
    const until = new Date(2026, 11, 18, 15).getTime();
    expect(formatSnoozeHint(until, now)).toBe(`${weekday(until)} ${hour(15)}`);
  });
});

describe('formatSnoozeTime', () => {
  const now = new Date(2026, 11, 16, 10).getTime();
  const hour = (h: number) => new Date(2026, 0, 1, h).toLocaleTimeString([], { hour: 'numeric' });

  test('today shows the time', () => {
    expect(formatSnoozeTime(new Date(2026, 11, 16, 15).getTime(), now)).toBe(hour(15));
  });

  test('tomorrow morning is just "Tomorrow"', () => {
    expect(formatSnoozeTime(new Date(2026, 11, 17, 8).getTime(), now)).toBe('Tomorrow');
  });

  test('tomorrow at another time includes the time', () => {
    expect(formatSnoozeTime(new Date(2026, 11, 17, 18).getTime(), now)).toBe(`Tomorrow ${hour(18)}`);
  });

  test('later dates show weekday and date', () => {
    const until = new Date(2026, 11, 26, 8).getTime();
    const day = new Date(until).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    expect(formatSnoozeTime(until, now)).toBe(day);
  });

  test('minutes are shown when present', () => {
    const until = new Date(2026, 11, 16, 9 + 6, 30).getTime();
    const t = new Date(until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    expect(formatSnoozeTime(until, now)).toBe(t);
  });
});
