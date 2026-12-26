import React, { useRef, useCallback, useEffect, useLayoutEffect, useState } from 'react';
import type { TodoItem as TodoItemType, ViewMode } from '../types';
import { formatDate, formatTime, getFadeOpacity, getImportanceLevel, getCursorOffset, splitHTMLAtCursor } from '../utils';
import { useContentEditable } from '../hooks/useContentEditable';
import { sanitizeHTML } from '../lib/sanitize';
import { beginGroup, endGroup } from '../lib/undo-manager';

import { LinkEditor } from './LinkEditor';
import { ContextMenu, MenuIcon } from './ContextMenu';
import type { ContextMenuItem } from './ContextMenu';
import { SnoozePicker } from './SnoozePicker';
import { getSnoozeOptions, isSnoozed, getClockStart, formatSnoozeTime, formatSnoozeHint } from '../lib/snooze';
import { getFadeClockStart } from '../lib/fade-pause';
import { loadSettings } from '../store';
import type { TodoActions } from '../hooks/useTodoActions';
import type { TouchProps } from './TodoList';

interface TodoItemProps {
  todo: TodoItemType;
  viewMode: ViewMode;
  now: number;
  actions: TodoActions;
  onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>, div: HTMLElement, textEl: HTMLElement, itemId: string) => boolean;
  onDragStart: (e: React.MouseEvent, itemId: string, div: HTMLElement) => void;
  touchProps: TouchProps;
}

interface LinkEditorState {
  savedRange: Range | null;
  existingAnchor: HTMLAnchorElement | null;
  rect: DOMRect;
}

export function TodoItemComponent({ todo, viewMode, now, actions, onKeyDown, onDragStart, touchProps }: TodoItemProps) {
  const divRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [linkEditorState, setLinkEditorState] = useState<LinkEditorState | null>(null);
  const [menuPos, setMenuPos] = useState<{ x: number; y: number; submenu?: string } | null>(null);
  const [pickerPos, setPickerPos] = useState<{ x: number; y: number } | null>(null);

  // Sync text from props to DOM on every render when not focused.
  useLayoutEffect(() => {
    const el = textRef.current;
    const sanitized = sanitizeHTML(todo.text);
    if (el && document.activeElement !== el && el.innerHTML !== sanitized) {
      el.innerHTML = sanitized;
    }
  });

  const onImportantChange = useCallback((_id: string, _newImportant: boolean) => {
    // Group the pending text save with the importance toggle so they undo together
    beginGroup();
    actions.flushPendingSaves();
    actions.toggleImportant(todo.id);
    endGroup();
  }, [actions, todo.id]);

  const { handleBlur, handleInput, handlePaste, initExclamationCount } = useContentEditable({
    itemId: todo.id,
    isImportant: todo.important,
    onSave: actions.updateTodoText,
    onDebouncedSave: actions.debouncedSave,
    onImportantChange: viewMode !== 'done' ? onImportantChange : undefined,
  });

  useEffect(() => {
    initExclamationCount(todo.text);
  }, []);

  const snoozed = isSnoozed(todo, now);
  const clockStart = getFadeClockStart(getClockStart(todo), now, loadSettings().fadePauses);

  // Build className
  let className = 'todo-item';
  if (todo.completed && viewMode !== 'done') className += ' completed';
  if (todo.indented) className += ' indented';
  if (snoozed && !todo.completed) className += ' snoozed';
  if (!todo.completed && !todo.archived && todo.important) {
    className += ` important-level-${snoozed ? 1 : getImportanceLevel(clockStart, now)}`;
  }

  // Fade opacity (snoozed items haven't started their clock yet)
  let style: React.CSSProperties | undefined;
  if (!todo.completed && !todo.archived && !todo.important && !snoozed) {
    style = { opacity: Math.max(0.2, getFadeOpacity(clockStart, now)) };
  }

  const handleDivClick = useCallback((e: React.MouseEvent) => {
    // If swipe tray is open or was just closed, close it and blur instead of focusing
    if (touchProps.getSwipedItemId() === todo.id || touchProps.wasRecentlyClosed()) {
      touchProps.closeSwipe();
      textRef.current?.blur();
      return;
    }

    const target = e.target as HTMLElement;
    if (target === textRef.current || target.closest('.actions')) return;

    const el = textRef.current;
    if (el) {
      el.focus();
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      const sel = window.getSelection();
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
  }, [touchProps.getSwipedItemId, touchProps.closeSwipe, touchProps.wasRecentlyClosed, todo.id]);

  const handleTextMouseDown = useCallback((e: React.MouseEvent) => {
    // If swipe tray is open, prevent focusing and close it
    if (touchProps.getSwipedItemId() === todo.id) {
      e.preventDefault();
      touchProps.closeSwipe();
      return;
    }

    const target = e.target as HTMLElement;
    const anchor = target.closest('a');
    // Only a plain primary click opens a link. Right-click (and Ctrl-click,
    // which is right-click on macOS) falls through to the browser's link menu.
    if (anchor && e.button === 0 && !e.ctrlKey) {
      e.preventDefault();
      window.open(anchor.href, '_blank', 'noopener,noreferrer');
    }
  }, [touchProps.getSwipedItemId, touchProps.closeSwipe, todo.id]);

  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest('.swipe-actions-tray')) return;
    // On a link, let the browser show its native menu (Copy Link, etc.)
    if (target.closest('.text a')) return;
    e.preventDefault();
    setMenuPos({ x: e.clientX, y: e.clientY });
  }, []);

  // Snoozed items can only be unsnoozed; changing the time is a separate feature (#180)
  const canSnooze = viewMode !== 'done' && !todo.completed && !snoozed;
  const snoozeSubmenu = canSnooze ? [
    ...getSnoozeOptions(now).map(opt => ({
      label: opt.label,
      hint: formatSnoozeHint(opt.until, now),
      onSelect: () => { actions.flushPendingSaves(); actions.snoozeTodo(todo.id, opt.until); },
    })),
    {
      label: 'Pick a date…',
      divider: true,
      onSelect: () => {
        const r = divRef.current?.getBoundingClientRect();
        setPickerPos({ x: r ? r.left + 40 : 40, y: r ? r.bottom + 4 : 40 });
      },
    },
  ] : [];

  const menuItems: ContextMenuItem[] = [
    ...(viewMode !== 'done' ? [{
      label: todo.important ? 'Mark not important' : 'Mark important',
      icon: 'important' as const,
      onSelect: () => onImportantChange(todo.id, !todo.important),
    }] : []),
    {
      label: todo.completed ? 'Mark not done' : 'Mark done',
      icon: todo.completed ? 'undone' as const : 'done' as const,
      onSelect: () => { actions.flushPendingSaves(); actions.toggleComplete(todo.id); },
    },
    ...(!todo.completed ? [{
      label: 'Mark done yesterday',
      icon: 'doneYesterday' as const,
      onSelect: () => { actions.flushPendingSaves(); actions.markDoneYesterday(todo.id); },
    }] : []),
    {
      label: 'Archive',
      icon: 'archive' as const,
      disabled: !todo.completed || todo.archived,
      onSelect: () => actions.archiveTodo(todo.id),
    },
    ...(canSnooze ? [{ label: 'Snooze', icon: 'snooze' as const, submenu: snoozeSubmenu }] : []),
    ...(snoozed ? [{
      label: 'Unsnooze',
      icon: 'unsnooze' as const,
      onSelect: () => { actions.flushPendingSaves(); actions.unsnoozeTodo(todo.id); },
    }] : []),
    { label: 'Delete', icon: 'delete' as const, onSelect: () => actions.deleteTodo(todo.id) },
  ];

  const handleCheckboxClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    actions.toggleComplete(todo.id);
  }, [todo.id, actions]);

  const handleLinkSubmit = useCallback((url: string) => {
    const textEl = textRef.current;
    if (!textEl || !linkEditorState) return;

    textEl.focus();
    if (linkEditorState.savedRange) {
      const sel = window.getSelection();
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(linkEditorState.savedRange);
      }
    }

    if (linkEditorState.existingAnchor) {
      // Update existing link
      linkEditorState.existingAnchor.href = url;
      linkEditorState.existingAnchor.target = '_blank';
      linkEditorState.existingAnchor.rel = 'noopener noreferrer';
    } else {
      // Create new link from selection via Range API
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) {
        const range = sel.getRangeAt(0);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        anchor.appendChild(range.extractContents());
        range.insertNode(anchor);
        range.setStartAfter(anchor);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }

    actions.updateTodoText(todo.id, textEl.innerHTML || '');
    setLinkEditorState(null);
  }, [linkEditorState, todo.id, actions]);

  const handleLinkRemove = useCallback(() => {
    const textEl = textRef.current;
    if (!textEl || !linkEditorState?.existingAnchor) return;

    const anchor = linkEditorState.existingAnchor;
    const parent = anchor.parentNode;
    if (parent) {
      while (anchor.firstChild) {
        parent.insertBefore(anchor.firstChild, anchor);
      }
      anchor.remove();
    }

    textEl.focus();
    actions.updateTodoText(todo.id, textEl.innerHTML || '');
    setLinkEditorState(null);
  }, [linkEditorState, todo.id, actions]);

  const handleLinkClose = useCallback(() => {
    setLinkEditorState(null);
    textRef.current?.focus();
  }, []);

  const handleTextKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    const div = divRef.current;
    const textEl = textRef.current;
    if (!div || !textEl) return;

    // Cmd+K: open link editor
    if (e.key === 'k' && (e.metaKey || e.ctrlKey) && !e.shiftKey) {
      e.preventDefault();
      // Flush pending text changes
      actions.updateTodoText(todo.id, textEl.innerHTML || '');
      // Save selection state
      const sel = window.getSelection();
      const savedRange = sel?.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
      // Check if cursor is inside an existing <a>
      const anchorNode = sel?.anchorNode;
      const existingAnchor = anchorNode instanceof HTMLElement
        ? anchorNode.closest('a') as HTMLAnchorElement | null
        : (anchorNode?.parentElement?.closest('a') as HTMLAnchorElement | null);
      // Get position for dialog
      const rect = savedRange
        ? savedRange.getBoundingClientRect()
        : textEl.getBoundingClientRect();
      setLinkEditorState({ savedRange, existingAnchor, rect });
      return;
    }

    // Tab: indent todo
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      actions.setTodoIndent(todo.id, true);
      return;
    }

    // Shift-Tab: promote — indented → non-indented, non-indented → L2 section
    if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault();
      if (todo.indented) {
        actions.setTodoIndent(todo.id, false);
      } else {
        actions.promoteItemToSection(todo.id, textEl.innerHTML || '');
      }
      return;
    }

    // Backspace at start: merge with previous
    if (e.key === 'Backspace') {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);

      if (!range.collapsed) return; // Let default behavior delete selection

      if (getCursorOffset(textEl) === 0) {
        e.preventDefault();
        actions.backspaceOnLine(todo.id, textEl.innerHTML || '');
        return;
      }
    }

    // Cmd+Enter / Shift+Cmd+Enter: toggle complete
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      actions.flushPendingSaves();
      actions.toggleComplete(todo.id);
      return;
    }

    // Enter: depends on cursor position
    if (e.key === 'Enter') {
      const content = textEl.textContent || '';

      if (!content.trim()) {
        e.preventDefault();
        actions.convertToSection(todo.id);
        return;
      }

      e.preventDefault();
      const offset = getCursorOffset(textEl);

      if (offset === 0) {
        textEl.blur();
        actions.insertLineBefore(todo.id);
      } else if (offset >= content.length) {
        textEl.blur();
        actions.insertTodoAfter(todo.id);
      } else {
        const { before, after } = splitHTMLAtCursor(textEl);
        textEl.blur();
        actions.splitLineAt(todo.id, before, after);
      }
      return;
    }

    // Shared navigation handlers
    onKeyDown(e, div, textEl, todo.id);
  }, [todo.id, actions, onKeyDown]);

  const handleDragStart = useCallback((e: React.MouseEvent) => {
    if (todo.archived) return;
    const div = divRef.current;
    if (div) onDragStart(e, todo.id, div);
  }, [todo.id, todo.archived, onDragStart]);

  // Swipe ref callback for content wrapper
  const contentRefCallback = useCallback((el: HTMLDivElement | null) => {
    if (el) touchProps.bindSwipeTarget(el, todo.id);
  }, [touchProps.bindSwipeTarget, todo.id]);

  // Long-press touch handler on outer div
  const handleItemTouchStart = useCallback((e: React.TouchEvent) => {
    if (todo.archived) return;
    if (viewMode !== 'active' && viewMode !== 'important') return;

    const target = e.target as HTMLElement;
    // Skip if touching text field or swipe tray buttons (checkbox is ok — short taps toggle, long press drags)
    if (target.closest('.text[contenteditable]') || target.closest('.swipe-actions-tray')) return;

    // Close any open swipe tray before starting drag
    if (touchProps.getSwipedItemId()) {
      touchProps.closeSwipe();
    }

    const div = divRef.current;
    if (div) {
      touchProps.handleTouchStartForDrag(todo.id, div, false, e.touches[0]);
    }
  }, [todo.id, todo.archived, viewMode, touchProps.handleTouchStartForDrag, touchProps.getSwipedItemId, touchProps.closeSwipe]);

  return (
    <div
      ref={divRef}
      className={className}
      data-id={todo.id}
      style={style}
      onClick={handleDivClick}
      onContextMenu={handleContextMenu}
      onTouchStart={handleItemTouchStart}
    >
      <div className="todo-item-content" ref={contentRefCallback}>
        <div
          className="drag-handle"
          style={viewMode !== 'active' && viewMode !== 'important' ? { display: 'none' } : undefined}
          onMouseDown={handleDragStart}
        >
          ⋮⋮
        </div>
        <div
          className="checkbox"
          onClick={viewMode !== 'done' ? handleCheckboxClick : undefined}
          style={viewMode === 'done' ? { cursor: 'default' } : undefined}
        >
          {todo.completed ? '✓' : ''}
        </div>
        <div
          ref={textRef}
          className="text"
          contentEditable={!todo.archived}
          suppressContentEditableWarning
          onBlur={handleBlur}
          onInput={handleInput}
          onPaste={handlePaste}
          onKeyDown={handleTextKeyDown}
          onMouseDown={handleTextMouseDown}
        />
        <span className="date" title={snoozed ? 'Returns' : undefined}>
          {viewMode === 'snoozed' && snoozed
            ? formatSnoozeTime(todo.snoozedUntil!, now)
            // Done view is grouped by completion day, so show the time it was done
            : viewMode === 'done' && todo.completedAt
              ? formatTime(todo.completedAt)
              : formatDate(todo.createdAt, now)}
        </span>
        <div className="actions">
          <button
            className="menu-btn"
            title="Actions"
            onClick={(e) => {
              e.stopPropagation();
              const r = e.currentTarget.getBoundingClientRect();
              setMenuPos({ x: r.left, y: r.bottom });
            }}
          >
            ⋯
          </button>
        </div>
        <div className="swipe-actions-tray">
          {viewMode !== 'done' && (
            <button
              className={`swipe-btn-important${todo.important ? ' active' : ''}`}
              onClick={(e) => { e.stopPropagation(); touchProps.closeSwipe(); actions.toggleImportant(todo.id); }}
            >
              !
            </button>
          )}
          {canSnooze && (
            <button
              className="swipe-btn-snooze"
              aria-label="Snooze"
              onClick={(e) => {
                e.stopPropagation();
                touchProps.closeSwipe();
                const r = divRef.current?.getBoundingClientRect();
                setMenuPos({ x: r ? r.left + 40 : 40, y: r ? r.bottom : 40, submenu: 'Snooze' });
              }}
            >
              <MenuIcon name="snooze" />
            </button>
          )}
          {snoozed && (
            <button
              className="swipe-btn-unsnooze"
              aria-label="Unsnooze"
              onClick={(e) => {
                e.stopPropagation();
                touchProps.closeSwipe();
                actions.flushPendingSaves();
                actions.unsnoozeTodo(todo.id);
              }}
            >
              <MenuIcon name="unsnooze" />
            </button>
          )}
          <button
            className="swipe-btn-delete"
            onClick={(e) => { e.stopPropagation(); touchProps.closeSwipe(); actions.deleteTodo(todo.id); }}
          >
            ×
          </button>
        </div>
      </div>
      {menuPos && (
        <ContextMenu
          x={menuPos.x}
          y={menuPos.y}
          items={menuItems}
          initialSubmenu={menuPos.submenu}
          onClose={() => setMenuPos(null)}
        />
      )}
      {pickerPos && (
        <SnoozePicker
          x={pickerPos.x}
          y={pickerPos.y}
          now={now}
          onSubmit={(until) => {
            setPickerPos(null);
            actions.flushPendingSaves();
            actions.snoozeTodo(todo.id, until);
          }}
          onClose={() => setPickerPos(null)}
        />
      )}
      {linkEditorState && (
        <LinkEditor
          rect={linkEditorState.rect}
          initialUrl={linkEditorState.existingAnchor?.href || ''}
          isEditing={!!linkEditorState.existingAnchor}
          onSubmit={handleLinkSubmit}
          onRemove={handleLinkRemove}
          onClose={handleLinkClose}
        />
      )}
    </div>
  );
}
