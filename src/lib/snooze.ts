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

// The time of day, omitted when it's the default morning wake time.
// e.g. "3 PM", "9:30 AM", or "" for 8:00 AM
function timeLabel(date: Date): string {
  if (date.getHours() === MORNING_HOUR && date.getMinutes() === 0) return '';
  return date.toLocaleTimeString([], date.getMinutes() ? { hour: 'numeric', minute: '2-digit' } : { hour: 'numeric' });
}

function join(day: string, time: string): string {
  return time ? `${day} ${time}` : day;
}

function startOfDay(date: Date, offsetDays = 0): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offsetDays);
}

function sameDay(a: Date, b: Date): boolean {
  return a.toDateString() === b.toDateString();
}

// Compact hint for menu options, e.g. "3 PM", "Tue", "Dec 27", "Fri 6 PM"
export function formatSnoozeHint(until: number, nowMs: number): string {
  const date = new Date(until);
  const now = new Date(nowMs);
  const time = timeLabel(date);
  if (sameDay(date, now)) return time || date.toLocaleTimeString([], { hour: 'numeric' });
  if (date < startOfDay(now, 7)) return join(date.toLocaleDateString([], { weekday: 'short' }), time);
  return join(date.toLocaleDateString([], { month: 'short', day: 'numeric' }), time);
}

export function isSnoozed(item: { snoozedUntil?: number | null }, now: number): boolean {
  return item.snoozedUntil != null && item.snoozedUntil > now;
}

// Start of the item's fade / importance-escalation clock
export function getClockStart(item: { createdAt: number; snoozedUntil?: number | null }): number {
  return Math.max(item.createdAt, item.snoozedUntil ?? 0);
}

// When a snoozed item returns, for the Snoozed view.
// e.g. "3 PM", "Tomorrow", "Tomorrow 6 PM", "Sat, Dec 26"
export function formatSnoozeTime(until: number, nowMs: number): string {
  const date = new Date(until);
  const now = new Date(nowMs);
  const time = timeLabel(date);
  if (sameDay(date, now)) return time || date.toLocaleTimeString([], { hour: 'numeric' });
  if (sameDay(date, startOfDay(now, 1))) return join('Tomorrow', time);
  return join(date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }), time);
}

// Parse a typed time of day into minutes after midnight, or null.
// Accepts "8", "8am", "8:30 pm", "14:00", "1430", "noon", "midnight".
// Without am/pm, 1–6 are read as afternoon (nobody snoozes to 3 AM), 7–11 as
// morning, 12 as noon, and 0 or 13–23 as 24-hour time.
export function parseTimeOfDay(input: string): number | null {
  // "8.30" means 8:30; other dots ("a.m.") are dropped
  const s = input.trim().toLowerCase().replace(/(\d)\.(\d)/, '$1:$2').replace(/\./g, '');
  if (s === 'noon') return 12 * 60;
  if (s === 'midnight') return 0;
  const match = s.match(/^(\d{1,2})(?::(\d{2})|(\d{2}))?\s*(a|am|p|pm)?$/);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2] ?? match[3] ?? 0);
  const meridiem = match[4]?.[0];
  if (minute > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (meridiem === 'p' ? 12 : 0);
  } else if (hour > 23) {
    return null;
  } else if (hour >= 1 && hour <= 6) {
    hour += 12;
  }
  return hour * 60 + minute;
}
