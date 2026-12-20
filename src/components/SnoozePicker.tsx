import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface SnoozePickerProps {
  x: number;
  y: number;
  now: number;
  onSubmit: (until: number) => void;
  onClose: () => void;
}

// Wake times offered for the chosen day
const HOURS = [8, 12, 15, 18];
const DEFAULT_HOUR = 8;

interface Day { y: number; m: number; d: number }

function dayFrom(date: Date): Day {
  return { y: date.getFullYear(), m: date.getMonth(), d: date.getDate() };
}

function addDays(day: Day, n: number): Day {
  return dayFrom(new Date(day.y, day.m, day.d + n));
}

function at(day: Day, hour: number): number {
  return new Date(day.y, day.m, day.d, hour).getTime();
}

function sameDay(a: Day, b: Day): boolean {
  return a.y === b.y && a.m === b.m && a.d === b.d;
}

function dayKey(day: Day): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${day.y}-${pad(day.m + 1)}-${pad(day.d)}`;
}

function hourLabel(hour: number): string {
  return new Date(2000, 0, 1, hour).toLocaleTimeString([], { hour: 'numeric' });
}

// Weekday initials, Sunday first, in the user's locale
const WEEKDAYS = Array.from({ length: 7 }, (_, i) =>
  new Date(2023, 0, 1 + i).toLocaleDateString([], { weekday: 'narrow' }),
);

export function SnoozePicker({ x, y, now, onSubmit, onClose }: SnoozePickerProps) {
  const ref = useRef<HTMLDivElement>(null);
  const today = dayFrom(new Date(now));
  const [selected, setSelected] = useState<Day>(() => addDays(today, 1));
  const [hour, setHour] = useState(DEFAULT_HOUR);
  const [month, setMonth] = useState(() => ({ y: selected.y, m: selected.m }));
  const [pos, setPos] = useState({ left: x, top: y });

  const isAvailable = (day: Day, h: number) => at(day, h) > now;
  const dayAvailable = (day: Day) => HOURS.some(h => isAvailable(day, h));
  const firstAvailableHour = (day: Day) => HOURS.find(h => isAvailable(day, h))!;
  const until = at(selected, hour);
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

  const selectDay = (day: Day, focus = false) => {
    if (!dayAvailable(day)) return;
    setSelected(day);
    setMonth({ y: day.y, m: day.m });
    if (!isAvailable(day, hour)) setHour(firstAvailableHour(day));
    focusSelected.current = focus;
  };

  const shiftMonth = (delta: number) => setMonth(({ y, m }) => {
    const d = new Date(y, m + delta, 1);
    return { y: d.getFullYear(), m: d.getMonth() };
  });

  const submit = () => { if (valid) onSubmit(until); };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const moves: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key in moves) {
      e.preventDefault();
      selectDay(addDays(selected, moves[e.key]), true);
    } else if (e.key === 'Enter') {
      // Enter on a nav button or time chip activates it; elsewhere it confirms
      const target = e.target as HTMLElement;
      if (target.matches('button') && !target.matches('.snooze-picker-day')) return;
      e.preventDefault();
      submit();
    }
  };

  // Calendar cells for the visible month: leading blanks, then days.
  // In the current month, weeks that are entirely past are left out.
  const first = new Date(month.y, month.m, 1);
  const daysInMonth = new Date(month.y, month.m + 1, 0).getDate();
  const atCurrentMonth = month.y === today.y && month.m === today.m;
  const allCells: (Day | null)[] = [
    ...Array(first.getDay()).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) => ({ y: month.y, m: month.m, d: i + 1 })),
  ];
  const pastWeeks = atCurrentMonth ? Math.floor((first.getDay() + today.d - 1) / 7) : 0;
  const cells = allCells.slice(pastWeeks * 7);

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
              onDoubleClick={() => available && onSubmit(at(day, isAvailable(day, hour) ? hour : firstAvailableHour(day)))}
            >
              {day.d}
            </button>
          );
        })}
      </div>

      <div className="snooze-picker-times" role="group" aria-label="Time">
        {HOURS.map(h => (
          <button
            key={h}
            className="snooze-picker-time"
            aria-pressed={h === hour}
            disabled={!isAvailable(selected, h)}
            onClick={() => setHour(h)}
          >
            {hourLabel(h)}
          </button>
        ))}
      </div>

      <div className="snooze-picker-footer">
        <span className="snooze-picker-summary">
          {new Date(until).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}
          <span className="snooze-picker-summary-time">{hourLabel(hour)}</span>
        </span>
        <button className="snooze-picker-submit" disabled={!valid} onClick={submit}>Snooze</button>
      </div>
    </div>,
    document.body,
  );
}
