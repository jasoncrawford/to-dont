import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface SnoozePickerProps {
  x: number;
  y: number;
  now: number;
  onSubmit: (until: number) => void;
  onClose: () => void;
}

// Value for <input type="datetime-local"> in local time
function toLocalInputValue(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function defaultValue(now: number): string {
  const d = new Date(now);
  return toLocalInputValue(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 8).getTime());
}

export function SnoozePicker({ x, y, now, onSubmit, onClose }: SnoozePickerProps) {
  const ref = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(() => defaultValue(now));
  const [pos, setPos] = useState({ left: x, top: y });

  const until = value ? new Date(value).getTime() : NaN;
  const valid = !isNaN(until) && until > now;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      left: Math.max(4, Math.min(x, window.innerWidth - r.width - 4)),
      top: Math.max(4, Math.min(y, window.innerHeight - r.height - 4)),
    });
  }, [x, y]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    document.addEventListener('mousedown', onDown, true);
    return () => document.removeEventListener('mousedown', onDown, true);
  }, [onClose]);

  const submit = () => { if (valid) onSubmit(until); };

  return createPortal(
    <div
      ref={ref}
      className="snooze-picker"
      style={pos}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') { e.preventDefault(); onClose(); }
        if (e.key === 'Enter') { e.preventDefault(); submit(); }
      }}
    >
      <input
        ref={inputRef}
        type="datetime-local"
        aria-label="Snooze until"
        value={value}
        min={toLocalInputValue(now)}
        onChange={(e) => setValue(e.target.value)}
      />
      <button disabled={!valid} onClick={submit}>Snooze</button>
    </div>,
    document.body,
  );
}
