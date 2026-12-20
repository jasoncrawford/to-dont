import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { parseTimeOfDay } from '../lib/snooze';

interface SnoozePickerProps {
  x: number;
  y: number;
  now: number;
  onSubmit: (until: number) => void;
  onClose: () => void;
}

// One-click times (minutes after midnight); any other time can be typed
const QUICK_TIMES = [8 * 60, 12 * 60, 15 * 60, 18 * 60];
const DEFAULT_TIME = 8 * 60;
const END_OF_DAY = 24 * 60 - 1;

interface Day { y: number; m: number; d: number }

function dayFrom(date: Date): Day {
  return { y: date.getFullYear(), m: date.getMonth(), d: date.getDate() };
}

function addDays(day: Day, n: number): Day {
  return dayFrom(new Date(day.y, day.m, day.d + n));
}

// Timestamp for `minutes` after midnight on `day`
function at(day: Day, minutes: number): number {
  return new Date(day.y, day.m, day.d, Math.floor(minutes / 60), minutes % 60).getTime();
}

function sameDay(a: Day, b: Day): boolean {
  return a.y === b.y && a.m === b.m && a.d === b.d;
}

function dayKey(day: Day): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${day.y}-${pad(day.m + 1)}-${pad(day.d)}`;
}

// "8:00 AM" for the field, "8 AM" for compact labels
function timeLabel(minutes: number, compact = false): string {
  const d = new Date(2000, 0, 1, Math.floor(minutes / 60), minutes % 60);
  return d.toLocaleTimeString([], compact && minutes % 60 === 0 ? { hour: 'numeric' } : { hour: 'numeric', minute: '2-digit' });
}

// Weekday initials, Sunday first, in the user's locale
const WEEKDAYS = Array.from({ length: 7 }, (_, i) =>
  new Date(2023, 0, 1 + i).toLocaleDateString([], { weekday: 'narrow' }),
);

export function SnoozePicker({ x, y, now, onSubmit, onClose }: SnoozePickerProps) {
  const ref = useRef<HTMLDivElement>(null);
  const today = dayFrom(new Date(now));
  const [selected, setSelected] = useState<Day>(() => addDays(today, 1));
  const [time, setTime] = useState<number | null>(DEFAULT_TIME);
  const [timeText, setTimeText] = useState(() => timeLabel(DEFAULT_TIME));
  const [month, setMonth] = useState(() => ({ y: selected.y, m: selected.m }));
  const [pos, setPos] = useState({ left: x, top: y });

  const dayAvailable = (day: Day) => at(day, END_OF_DAY) > now;
  const until = time == null ? NaN : at(selected, time);
  const valid = until > now;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)),
    });
  }, [x, y]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    document.addEventListener('mousedown', onDown, true);
    return () => document.removeEventListener('mousedown', onDown, true);
  }, [onClose]);

  // Keep keyboard focus on the selected day (roving focus)
  const focusSelected = useRef(true);
  useEffect(() => {
    if (!focusSelected.current) return;
    focusSelected.current = false;
    ref.current?.querySelector<HTMLButtonElement>('.snooze-picker-day[aria-pressed="true"]')?.focus();
  }, [selected, month]);

  const chooseTime = (minutes: number) => {
    setTime(minutes);
    setTimeText(timeLabel(minutes));
  };

  const selectDay = (day: Day, focus = false) => {
    if (!dayAvailable(day)) return;
    setSelected(day);
    setMonth({ y: day.y, m: day.m });
    // Picking today with a time that has already passed: move to the next hour
    if (time != null && at(day, time) <= now) {
      const nextHour = (new Date(now).getHours() + 1) * 60;
      if (nextHour <= END_OF_DAY) chooseTime(nextHour);
    }
    focusSelected.current = focus;
  };

  const shiftMonth = (delta: number) => setMonth(({ y, m }) => {
    const d = new Date(y, m + delta, 1);
    return { y: d.getFullYear(), m: d.getMonth() };
  });

  const submit = () => { if (valid) onSubmit(until); };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const target = e.target as HTMLElement;
    const inField = target.tagName === 'INPUT';
    const moves: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key in moves && !inField) {
      e.preventDefault();
      selectDay(addDays(selected, moves[e.key]), true);
    } else if (e.key === 'Enter') {
      // Enter on a nav button or quick time activates it; elsewhere it confirms
      if (target.matches('button') && !target.matches('.snooze-picker-day')) return;
      e.preventDefault();
      submit();
    }
  };

  // The whole visible month: leading blanks, then days (past ones disabled)
  const first = new Date(month.y, month.m, 1);
  const daysInMonth = new Date(month.y, month.m + 1, 0).getDate();
  const cells: (Day | null)[] = [
    ...Array(first.getDay()).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) => ({ y: month.y, m: month.m, d: i + 1 })),
  ];
  const atCurrentMonth = month.y === today.y && month.m === today.m;

  let summary: React.ReactNode;
  if (time == null) {
    summary = <span className="snooze-picker-problem">Try 10:30 or 3pm</span>;
  } else if (!valid) {
    summary = <span className="snooze-picker-problem">That time has passed</span>;
  } else {
    summary = <>
      {new Date(until).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}
      <span className="snooze-picker-summary-time">{timeLabel(time, true)}</span>
    </>;
  }

  return createPortal(
    <div
      ref={ref}
      className="snooze-picker"
      role="dialog"
      aria-label="Snooze until"
      style={pos}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={onKeyDown}
    >
      <div className="snooze-picker-header">
        <span className="snooze-picker-month">
          {first.toLocaleDateString([], { month: 'long', year: 'numeric' })}
        </span>
        <button
          className="snooze-picker-nav"
          aria-label="Previous month"
          disabled={atCurrentMonth}
          onClick={() => shiftMonth(-1)}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8 10 12.5" /></svg>
        </button>
        <button className="snooze-picker-nav" aria-label="Next month" onClick={() => shiftMonth(1)}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" /></svg>
        </button>
      </div>

      <div className="snooze-picker-grid">
        {WEEKDAYS.map((w, i) => <span key={`w${i}`} className="snooze-picker-weekday" aria-hidden="true">{w}</span>)}
        {cells.map((day, i) => {
          if (!day) return <span key={`b${i}`} />;
          const isSelected = sameDay(day, selected);
          const available = dayAvailable(day);
          return (
            <button
              key={dayKey(day)}
              data-date={dayKey(day)}
              className={`snooze-picker-day${sameDay(day, today) ? ' today' : ''}`}
              aria-pressed={isSelected}
              aria-label={new Date(day.y, day.m, day.d).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}
              tabIndex={isSelected ? 0 : -1}
              disabled={!available}
              onClick={() => selectDay(day)}
              onDoubleClick={() => { if (time != null && at(day, time) > now) onSubmit(at(day, time)); }}
            >
              {day.d}
            </button>
          );
        })}
      </div>

      <div className="snooze-picker-time-row">
        <input
          className="snooze-picker-time-input"
          aria-label="Time"
          aria-invalid={time == null}
          value={timeText}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => {
            setTimeText(e.target.value);
            setTime(parseTimeOfDay(e.target.value));
          }}
          onFocus={(e) => e.target.select()}
          onBlur={() => { if (time != null) setTimeText(timeLabel(time)); }}
        />
        <div className="snooze-picker-quick-times" role="group" aria-label="Quick times">
          {QUICK_TIMES.map(t => (
            <button
              key={t}
              className="snooze-picker-time"
              aria-pressed={t === time}
              disabled={at(selected, t) <= now}
              onClick={() => chooseTime(t)}
            >
              {timeLabel(t, true)}
            </button>
          ))}
        </div>
      </div>

      <div className="snooze-picker-footer">
        <span className="snooze-picker-summary">{summary}</span>
        <button className="snooze-picker-submit" disabled={!valid} onClick={submit}>Snooze</button>
      </div>
    </div>,
    document.body,
  );
}
