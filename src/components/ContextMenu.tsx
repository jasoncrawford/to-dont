import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type ContextMenuIcon = 'important' | 'done' | 'doneYesterday' | 'undone' | 'archive' | 'delete' | 'snooze' | 'unsnooze';

export interface ContextMenuSubItem {
  label: string;
  hint?: string;
  // Draw a divider above this item
  divider?: boolean;
  onSelect: () => void;
}

export interface ContextMenuItem {
  label: string;
  icon: ContextMenuIcon;
  disabled?: boolean;
  onSelect?: () => void;
  submenu?: ContextMenuSubItem[];
}

interface ContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
  // Label of an item whose submenu should start open
  initialSubmenu?: string;
}

const ICON_PATHS: Record<ContextMenuIcon, React.ReactNode> = {
  important: <><path d="M12 4v10" /><circle cx="12" cy="19" r="0.6" /></>,
  done: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  doneYesterday: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18" /><path d="M8 3v4" /><path d="M16 3v4" /><path d="M8.5 15.5l2.5 2.5 4.5-4.5" /></>,
  undone: <><path d="M9 14L4 9l5-5" /><path d="M4 9h10a6 6 0 010 12h-3" /></>,
  archive: <><rect x="3" y="4" width="18" height="4" rx="1" /><path d="M5 8v11h14V8" /><path d="M10 12h4" /></>,
  delete: <><path d="M4 7h16" /><path d="M9 7V4h6v3" /><path d="M6 7l1 13h10l1-13" /></>,
  snooze: <path d="M20 14.5A8.5 8.5 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.5z" />,
  unsnooze: <><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" /></>,
};

export function MenuIcon({ name }: { name: ContextMenuIcon }) {
  return (
    <svg className="menu-icon" viewBox="0 0 24 24" width="16" height="16" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICON_PATHS[name]}
    </svg>
  );
}

function Submenu({ anchor, items, onClose }: { anchor: HTMLElement; items: ContextMenuSubItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<React.CSSProperties>({ left: '100%', top: anchor.offsetTop - 4 });

  // Open to the right of the parent menu, or to the left if there's no room;
  // shift up if it would run off the bottom of the viewport
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const parent = anchor.offsetParent!.getBoundingClientRect();
    const next: React.CSSProperties = { top: anchor.offsetTop - 4 };
    if (parent.right + r.width > window.innerWidth - 4) next.right = '100%';
    else next.left = '100%';
    const overflow = parent.top + (anchor.offsetTop - 4) + r.height - (window.innerHeight - 4);
    if (overflow > 0) next.top = (anchor.offsetTop - 4) - overflow;
    setStyle(next);
  }, [anchor]);

  return (
    <div ref={ref} className="context-submenu" role="menu" style={style}>
      {items.map(item => (
        <button
          key={item.label}
          role="menuitem"
          className={item.divider ? 'divider-above' : undefined}
          onClick={() => { onClose(); item.onSelect(); }}
        >
          <span>{item.label}</span>
          {item.hint && <span className="menu-hint">{item.hint}</span>}
        </button>
      ))}
    </div>
  );
}

export function ContextMenu({ x, y, items, onClose, initialSubmenu }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [openSub, setOpenSub] = useState<{ label: string; anchor: HTMLElement } | null>(null);

  // Open the requested submenu once its anchor button exists
  useLayoutEffect(() => {
    if (!initialSubmenu || !ref.current) return;
    const btn = Array.from(ref.current.querySelectorAll<HTMLElement>(':scope > button'))
      .find(b => b.dataset.label === initialSubmenu);
    if (btn) setOpenSub({ label: initialSubmenu, anchor: btn });
  }, [initialSubmenu]);

  // Keep the menu inside the viewport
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
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onClose);
    window.addEventListener('scroll', onClose, true);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onClose);
      window.removeEventListener('scroll', onClose, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={ref}
      className="context-menu"
      role="menu"
      style={pos}
      onContextMenu={(e) => e.preventDefault()}
      onClick={(e) => e.stopPropagation()}
    >
      {items.map(item => (
        <button
          key={item.label}
          role="menuitem"
          data-label={item.label}
          disabled={item.disabled}
          aria-haspopup={item.submenu ? 'menu' : undefined}
          aria-expanded={item.submenu ? openSub?.label === item.label : undefined}
          className={item.submenu ? `has-submenu${openSub?.label === item.label ? ' submenu-open' : ''}` : undefined}
          onMouseEnter={(e) => {
            if (item.submenu) setOpenSub({ label: item.label, anchor: e.currentTarget });
            else setOpenSub(null);
          }}
          onClick={(e) => {
            if (item.submenu) {
              setOpenSub({ label: item.label, anchor: e.currentTarget });
              return;
            }
            onClose();
            item.onSelect?.();
          }}
        >
          <MenuIcon name={item.icon} />
          <span>{item.label}</span>
        </button>
      ))}
      {openSub && (() => {
        const sub = items.find(i => i.label === openSub.label)?.submenu;
        return sub ? <Submenu anchor={openSub.anchor} items={sub} onClose={onClose} /> : null;
      })()}
    </div>,
    document.body,
  );
}
