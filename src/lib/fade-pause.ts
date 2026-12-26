// Pausing fading (e.g. while on vacation). Paused time doesn't count toward
// an item's age, so items neither fade, escalate, nor auto-archive while
// paused, and pick up where they left off when fading resumes.

import type { FadePause } from '../../lib/settings';

export function isFadePaused(pauses: FadePause[]): boolean {
  return pauses.length > 0 && pauses[pauses.length - 1].end === null;
}

export function pauseFading(pauses: FadePause[], now: number): FadePause[] {
  if (isFadePaused(pauses)) return pauses;
  return [...pauses, { start: now, end: null }];
}

export function resumeFading(pauses: FadePause[], now: number): FadePause[] {
  if (!isFadePaused(pauses)) return pauses;
  return pauses.map((p, i) => (i === pauses.length - 1 ? { start: p.start, end: now } : p));
}

// The item's clock start, moved later by the paused time since then, so that
// `now - result` is the item's unpaused age. Use it in place of
// getClockStart(item) for fading, importance escalation and auto-archiving.
export function getFadeClockStart(clockStart: number, now: number, pauses: FadePause[]): number {
  let paused = 0;
  for (const p of pauses) {
    const from = Math.max(p.start, clockStart);
    const to = Math.min(p.end ?? now, now);
    if (to > from) paused += to - from;
  }
  return clockStart + paused;
}
