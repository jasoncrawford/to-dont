// Snooze: hide an item until a future time. When it returns, its fade /
// importance clock restarts from the wake time (createdAt is preserved).

export interface SnoozeOption {
  label: string;
  until: number;
}

const AFTERNOON_HOUR = 15;
const MORNING_HOUR = 8;
const SATURDAY = 6;
const MONDAY = 1;

// Local time at `hour`:00, `days` days after the date of `now`
function dayAt(now: Date, days: number, hour: number): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour, 0, 0, 0).getTime();
}

// Days until the next given weekday, strictly after today (1..7)
function daysUntilNext(now: Date, weekday: number): number {
  return ((weekday - now.getDay() + 6) % 7) + 1;
}

export function getSnoozeOptions(nowMs: number): SnoozeOption[] {
  const now = new Date(nowMs);
  const options: SnoozeOption[] = [];

  const afternoon = dayAt(now, 0, AFTERNOON_HOUR);
  if (nowMs < afternoon) options.push({ label: 'This afternoon', until: afternoon });

  options.push({ label: 'Tomorrow', until: dayAt(now, 1, MORNING_HOUR) });
  options.push({ label: '2 days', until: dayAt(now, 2, MORNING_HOUR) });
  options.push({ label: '3 days', until: dayAt(now, 3, MORNING_HOUR) });

  const isWeekend = now.getDay() === SATURDAY || now.getDay() === 0;
  if (!isWeekend) {
    options.push({ label: 'This weekend', until: dayAt(now, daysUntilNext(now, SATURDAY), MORNING_HOUR) });
  }

  options.push({ label: 'Next week', until: dayAt(now, daysUntilNext(now, MONDAY), MORNING_HOUR) });
  options.push({ label: '1 week', until: dayAt(now, 7, MORNING_HOUR) });
  options.push({ label: '2 weeks', until: dayAt(now, 14, MORNING_HOUR) });

  return options;
}

// Compact hint for menu options, e.g. "3 PM", "Tue 8 AM", "Dec 27 8 AM"
export function formatSnoozeHint(until: number, nowMs: number): string {
  const date = new Date(until);
  const now = new Date(nowMs);
  const time = date.toLocaleTimeString([], date.getMinutes() ? { hour: 'numeric', minute: '2-digit' } : { hour: 'numeric' });
  if (date.toDateString() === now.toDateString()) return time;
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (until < startOfToday + 7 * 24 * 60 * 60 * 1000) {
    return `${date.toLocaleDateString([], { weekday: 'short' })} ${time}`;
  }
  return `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`;
}

export function isSnoozed(item: { snoozedUntil?: number | null }, now: number): boolean {
  return item.snoozedUntil != null && item.snoozedUntil > now;
}

// Start of the item's fade / importance-escalation clock
export function getClockStart(item: { createdAt: number; snoozedUntil?: number | null }): number {
  return Math.max(item.createdAt, item.snoozedUntil ?? 0);
}

// e.g. "3:00 PM", "Tomorrow 8:00 AM", "Sat, Dec 26, 8:00 AM"
export function formatSnoozeTime(until: number, nowMs: number): string {
  const date = new Date(until);
  const now = new Date(nowMs);
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (date.toDateString() === now.toDateString()) return time;
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  if (date.toDateString() === tomorrow.toDateString()) return `Tomorrow ${time}`;
  const day = date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  return `${day}, ${time}`;
}
