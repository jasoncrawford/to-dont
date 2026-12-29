import { useCallback, useRef } from 'react';
import { loadTodos, loadSettings, notifyStateChange, getViewMode } from '../store';
import {
  generateId, generatePositionBetween, getSiblings, getDescendantIds, splitOnArrow,
  buildConvertToSectionEvents, syncHierarchyFromLinearOrder,
} from '../utils';
import { sanitizeHTML, textLengthOfHTML, plainTextOfHTML } from '../lib/sanitize';
import { pushUndo, isSaveSuppressed } from '../lib/undo-manager';
import { isSnoozed, getClockStart } from '../lib/snooze';
import { getFadeClockStart, isFadePaused, pauseFading, resumeFading } from '../lib/fade-pause';
import { SETTINGS_ITEM_ID } from '../../lib/settings';
import type { TodoItem, ViewMode } from '../types';
import type { PendingFocus } from './useFocusManager';

const SAVE_DEBOUNCE_MS = 300;

// Calculate position after a sibling item within the same parent
function positionAfterSibling(todos: TodoItem[], siblingId: string): { parentId: string | null; position: string } {
  const sibling = todos.find(t => t.id === siblingId);
  if (!sibling) return { parentId: null, position: 'n' };

  const parentId = sibling.parentId || null;
  const siblings = getSiblings(todos, parentId);
  const idx = siblings.findIndex(t => t.id === siblingId);
  const after = idx < siblings.length - 1 ? siblings[idx + 1].position : null;
  return { parentId, position: generatePositionBetween(sibling.position, after) };
}

// Calculate position before a sibling item within the same parent
function positionBeforeSibling(todos: TodoItem[], siblingId: string): { parentId: string | null; position: string } {
  const sibling = todos.find(t => t.id === siblingId);
  if (!sibling) return { parentId: null, position: 'n' };

  const parentId = sibling.parentId || null;
  const siblings = getSiblings(todos, parentId);
  const idx = siblings.findIndex(t => t.id === siblingId);
  const before = idx > 0 ? siblings[idx - 1].position : null;
  return { parentId, position: generatePositionBetween(before, sibling.position) };
}

type EventSpec = { type: string; itemId: string; field?: string; value?: unknown };

// Events that mark an item done, including the side effects of finishing it:
// ending its snooze and splitting "A -> B" so B becomes the next item.
// `doneAt` backdates the done time (it must follow the completed event).
function completionEvents(todos: TodoItem[], todo: TodoItem, doneAt?: number): EventSpec[] {
  const id = todo.id;
  const batch: EventSpec[] = [
    { type: 'field_changed', itemId: id, field: 'completed', value: true },
  ];
  if (doneAt !== undefined) {
    batch.push({ type: 'field_changed', itemId: id, field: 'completedAt', value: doneAt });
  }

  // Finishing a snoozed item ends its snooze
  const now = window.getVirtualNow();
  if (isSnoozed(todo, now)) {
    batch.push({ type: 'field_changed', itemId: id, field: 'snoozedUntil', value: now });
  }

  const split = splitOnArrow(plainTextOfHTML(todo.text));
  if (split) {
    batch.push({ type: 'field_changed', itemId: id, field: 'text', value: split.before });
    const { parentId, position } = positionAfterSibling(todos, id);
    batch.push({
      type: 'item_created', itemId: generateId(), value: {
        text: split.after, position, parentId,
        indented: todo.indented || false,
        important: todo.important || false,
      },
    });
  }
  return batch;
}

// Items hidden from the Active list (faded away or snoozed)
function isHiddenFromActive(t: TodoItem, now: number): boolean {
  return t.archived || isSnoozed(t, now);
}

// Nearest item above `idx` that is shown in the Active list
function prevVisibleItem(todos: TodoItem[], idx: number): TodoItem | null {
  const now = window.getVirtualNow();
  for (let i = idx - 1; i >= 0; i--) {
    if (!isHiddenFromActive(todos[i], now)) return todos[i];
  }
  return null;
}

function syncAndEmit() {
  const changes = syncHierarchyFromLinearOrder(loadTodos());
  if (changes.length > 0) {
    window.EventLog.emitFieldsChanged(changes);
  }
}

export function useTodoActions(pendingFocusRef: React.RefObject<PendingFocus | null>, viewMode: ViewMode = 'active') {
  const saveTimersRef = useRef(new Map<string, { timer: ReturnType<typeof setTimeout>; text: string }>());

  // withUndo: wraps an action to capture events and push to undo stack
  function withUndo(
    beforeFocus: PendingFocus | null,
    action: () => void,
    afterFocus?: PendingFocus | null,
  ): void {
    const beforeViewMode = getViewMode();
    window.EventLog.beginCapture();
    action();
    const captured = window.EventLog.endCapture();
    const afterViewMode = getViewMode();
    if (captured && captured.length > 0) {
      pushUndo({
        addedEventIds: captured.map(c => c.id),
        addedEvents: captured.map(c => c.event),
        beforeViewMode,
        beforeFocus,
        afterViewMode,
        afterFocus: afterFocus !== undefined ? afterFocus : pendingFocusRef.current,
      });
    }
  }

  const debouncedSave = useCallback((id: string, text: string) => {
    if (isSaveSuppressed()) return;
    const timers = saveTimersRef.current;
    if (timers.has(id)) {
      clearTimeout(timers.get(id)!.timer);
    }
    timers.set(id, {
      timer: setTimeout(() => {
        timers.delete(id);
        withUndo(
          { itemId: id },
          () => window.EventLog.emitFieldChanged(id, 'text', sanitizeHTML(text).trim()),
          { itemId: id },
        );
      }, SAVE_DEBOUNCE_MS),
      text,
    });
  }, []);

  const updateTodoText = useCallback((id: string, newText: string) => {
    if (isSaveSuppressed()) return;
    const sanitized = sanitizeHTML(newText).trim();
    // Skip if item doesn't exist or text hasn't changed
    const todos = loadTodos();
    const item = todos.find(t => t.id === id);
    if (!item) return;
    if (item.text === sanitized) {
      // Still cancel any pending debounce
      const timers = saveTimersRef.current;
      if (timers.has(id)) {
        clearTimeout(timers.get(id)!.timer);
        timers.delete(id);
      }
      return;
    }
    withUndo(
      { itemId: id },
      () => {
        window.EventLog.emitFieldChanged(id, 'text', sanitized);
        const timers = saveTimersRef.current;
        if (timers.has(id)) {
          clearTimeout(timers.get(id)!.timer);
          timers.delete(id);
        }
      },
      { itemId: id },
    );
  }, []);

  const flushPendingSaves = useCallback(() => {
    const timers = saveTimersRef.current;
    for (const [id, { timer, text }] of timers.entries()) {
      clearTimeout(timer);
      timers.delete(id);
      withUndo(
        { itemId: id },
        () => window.EventLog.emitFieldChanged(id, 'text', sanitizeHTML(text).trim()),
        { itemId: id },
      );
    }
  }, []);

  const addTodo = useCallback((text: string): string => {
    if (!text.trim()) return '';
    let newId = '';
    withUndo(
      null,
      () => {
        const todos = loadTodos();
        const rootSiblings = getSiblings(todos, null);
        const lastPos = rootSiblings.length > 0 ? rootSiblings[rootSiblings.length - 1].position : null;
        const position = generatePositionBetween(lastPos, null);

        newId = generateId();
        const value: Record<string, unknown> = {
          text: sanitizeHTML(text).trim(), position, parentId: null,
        };
        if (viewMode === 'important') {
          value.important = true;
        }
        window.EventLog.emitItemCreated(newId, value);
        pendingFocusRef.current = { itemId: newId, atEnd: true };
        notifyStateChange();
      },
    );
    return newId;
  }, [pendingFocusRef, viewMode]);

  const deleteTodo = useCallback((id: string) => {
    const todos = loadTodos();
    const idx = todos.findIndex(t => t.id === id);
    const prevItem = prevVisibleItem(todos, idx);
    withUndo(
      { itemId: id },
      () => {
        const todos2 = loadTodos();
        const item = todos2.find(t => t.id === id);
        if (!item) return;
        if (item.type === 'section') {
          // Delete only the header: its items stay exactly where they are in the
          // visual order and join whatever section now precedes them.
          const remaining = todos2.filter(t => t.id !== id);
          window.EventLog.emitBatch([
            { type: 'item_deleted', itemId: id },
            ...syncHierarchyFromLinearOrder(remaining).map(c => ({ type: 'field_changed', ...c })),
          ]);
        } else {
          window.EventLog.emitItemDeleted(id);
        }
        syncAndEmit();
        notifyStateChange();
      },
      prevItem ? { itemId: prevItem.id } : null,
    );
  }, []);

  // Delete a section header together with everything nested under it.
  // Archived descendants are left alone (they only appear in the Done view).
  const deleteSection = useCallback((id: string) => {
    const todos = loadTodos();
    const idx = todos.findIndex(t => t.id === id);
    const prevItem = idx > 0 ? todos[idx - 1] : null;
    withUndo(
      { itemId: id },
      () => {
        const todos2 = loadTodos();
        if (!todos2.some(t => t.id === id)) return;
        const archived = new Set(todos2.filter(t => t.archived).map(t => t.id));
        const ids = [id, ...getDescendantIds(todos2, id).filter(d => !archived.has(d))];
        window.EventLog.emitBatch(ids.map(itemId => ({ type: 'item_deleted', itemId })));
        syncAndEmit();
        notifyStateChange();
      },
      prevItem ? { itemId: prevItem.id } : null,
    );
  }, []);

  const toggleComplete = useCallback((id: string) => {
    withUndo(
      { itemId: id },
      () => {
        const todos = loadTodos();
        const todo = todos.find(t => t.id === id);
        if (!todo) return;

        const batch = todo.completed
          ? [{ type: 'field_changed', itemId: id, field: 'completed', value: false }]
          : completionEvents(todos, todo);

        window.EventLog.emitBatch(batch);
        notifyStateChange();
      },
      { itemId: id },
    );
  }, []);

  // Mark an item done as of 6pm the previous day, so it shows up under
  // "Yesterday" in the Done view.
  const markDoneYesterday = useCallback((id: string) => {
    withUndo(
      { itemId: id },
      () => {
        const todos = loadTodos();
        const todo = todos.find(t => t.id === id);
        if (!todo || todo.completed) return;
        const doneAt = new Date(window.getVirtualNow());
        doneAt.setDate(doneAt.getDate() - 1);
        doneAt.setHours(18, 0, 0, 0);
        window.EventLog.emitBatch(completionEvents(todos, todo, doneAt.getTime()));
        notifyStateChange();
      },
      { itemId: id },
    );
  }, []);

  const toggleImportant = useCallback((id: string) => {
    withUndo(
      { itemId: id },
      () => {
        const todos = loadTodos();
        const todo = todos.find(t => t.id === id);
        if (!todo) return;

        const newImportant = !todo.important;
        const events: Array<{ itemId: string; field: string; value: unknown }> = [
          { itemId: id, field: 'important', value: newImportant },
        ];
        if (todo.archived && newImportant) {
          events.push({ itemId: id, field: 'archived', value: false });
        }
        window.EventLog.emitFieldsChanged(events);
        notifyStateChange();
      },
      { itemId: id },
    );
  }, []);

  const insertTodoAfter = useCallback((afterId: string) => {
    withUndo(
      { itemId: afterId },
      () => {
        const todos = loadTodos();
        const afterItem = todos.find(t => t.id === afterId);
        if (!afterItem) return;

        let parentId: string | null;
        let position: string;

        if (afterItem.type === 'section') {
          parentId = afterItem.id;
          const children = getSiblings(todos, parentId);
          const after = children.length > 0 ? children[0].position : null;
          position = generatePositionBetween(null, after);
        } else {
          ({ parentId, position } = positionAfterSibling(todos, afterId));
        }

        const newId = generateId();
        const value: Record<string, unknown> = { text: '', position, parentId };
        if (afterItem.type !== 'section' && afterItem.indented) {
          value.indented = true;
        }
        if (viewMode === 'important') {
          value.important = true;
        }
        window.EventLog.emitItemCreated(newId, value);
        pendingFocusRef.current = { itemId: newId, cursorPos: 0 };
        notifyStateChange();
      },
    );
  }, [pendingFocusRef, viewMode]);

  const insertLineBefore = useCallback((beforeId: string) => {
    withUndo(
      { itemId: beforeId, cursorPos: 0 },
      () => {
        const todos = loadTodos();
        const beforeItem = todos.find(t => t.id === beforeId);
        if (!beforeItem) return;

        const { parentId, position } = positionBeforeSibling(todos, beforeId);
        const newId = generateId();
        const value: Record<string, unknown> = { text: '', position, parentId };

        if (beforeItem.type === 'section') {
          value.type = 'section';
          value.level = beforeItem.level || 2;
        } else {
          if (beforeItem.indented) {
            value.indented = true;
          }
          if (viewMode === 'important') {
            value.important = true;
          }
        }

        window.EventLog.emitItemCreated(newId, value);
        if (beforeItem.type === 'section') syncAndEmit();
        pendingFocusRef.current = { itemId: beforeId, cursorPos: 0 };
        notifyStateChange();
      },
    );
  }, [pendingFocusRef, viewMode]);

  const splitLineAt = useCallback((id: string, textBefore: string, textAfter: string) => {
    withUndo(
      { itemId: id },
      () => {
        const todos = loadTodos();
        const item = todos.find(t => t.id === id);
        if (!item) return;

        const { parentId, position } = positionAfterSibling(todos, id);
        const newId = generateId();
        const newItemValue: Record<string, unknown> = { text: textAfter.trim(), position, parentId };

        if (item.type === 'section') {
          const level = item.level || 2;
          newItemValue.type = 'section';
          newItemValue.level = level;

          const children = getSiblings(todos, id);
          const reparentEvents = children.map(child => ({
            type: 'field_changed', itemId: child.id, field: 'parentId', value: newId,
          }));

          window.EventLog.emitBatch([
            { type: 'field_changed', itemId: id, field: 'text', value: textBefore.trim() },
            { type: 'item_created', itemId: newId, value: newItemValue },
            ...reparentEvents,
          ]);
          syncAndEmit();
        } else {
          if (item.indented) {
            newItemValue.indented = true;
          }
          newItemValue.important = item.important || viewMode === 'important';
          window.EventLog.emitBatch([
            { type: 'field_changed', itemId: id, field: 'text', value: textBefore.trim() },
            { type: 'item_created', itemId: newId, value: newItemValue },
          ]);
        }

        pendingFocusRef.current = { itemId: newId, cursorPos: 0 };
        notifyStateChange();
      },
    );
  }, [pendingFocusRef, viewMode]);

  const backspaceOnLine = useCallback((id: string, currentText?: string) => {
    const todos = loadTodos();
    const currentItem = todos.find(t => t.id === id);
    if (!currentItem) return;
    const idx = todos.findIndex(t => t.id === id);

    // For beforeFocus, we'll figure out the cursor position that will result
    const prevItem = prevVisibleItem(todos, idx);

    withUndo(
      { itemId: id, cursorPos: 0 },
      () => {
        // If currentText provided, emit text change and cancel pending debounce
        if (currentText !== undefined) {
          window.EventLog.emitFieldChanged(id, 'text', sanitizeHTML(currentText).trim());
          const timers = saveTimersRef.current;
          if (timers.has(id)) {
            clearTimeout(timers.get(id)!.timer);
            timers.delete(id);
          }
        }

        const latestTodos = loadTodos();
        const latestItem = latestTodos.find(t => t.id === id);
        if (!latestItem) return;
        const latestIdx = latestTodos.findIndex(t => t.id === id);

        if (!prevVisibleItem(latestTodos, latestIdx)) {
          pendingFocusRef.current = { itemId: id, cursorPos: 0 };
          notifyStateChange();
          return;
        }

        if (latestItem.type === 'section') {
          window.EventLog.emitBatch([
            { type: 'field_changed', itemId: id, field: 'type', value: 'todo' },
            { type: 'field_changed', itemId: id, field: 'level', value: null },
          ]);
          syncAndEmit();
        }

        const updatedTodos = loadTodos();
        const updatedPrev = prevVisibleItem(updatedTodos, updatedTodos.findIndex(t => t.id === id));
        if (!updatedPrev) return;
        const cursorPos = textLengthOfHTML(updatedPrev.text);
        const mergedText = sanitizeHTML(updatedPrev.text + latestItem.text);
        window.EventLog.emitBatch([
          { type: 'field_changed', itemId: updatedPrev.id, field: 'text', value: mergedText },
          { type: 'item_deleted', itemId: id },
        ]);
        syncAndEmit();
        pendingFocusRef.current = { itemId: updatedPrev.id, cursorPos };
        notifyStateChange();
      },
      prevItem ? { itemId: prevItem.id, cursorPos: textLengthOfHTML(prevItem.text) } : { itemId: id, cursorPos: 0 },
    );
  }, [pendingFocusRef]);

  const convertToSection = useCallback((id: string) => {
    withUndo(
      { itemId: id },
      () => {
        const todos = loadTodos();
        const batch = buildConvertToSectionEvents(todos, id);
        if (!batch) return;

        window.EventLog.emitBatch(batch);
        syncAndEmit();
        pendingFocusRef.current = { itemId: id, cursorPos: 0 };
        notifyStateChange();
      },
      { itemId: id, cursorPos: 0 },
    );
  }, [pendingFocusRef]);

  const promoteItemToSection = useCallback((id: string, currentText?: string) => {
    withUndo(
      { itemId: id },
      () => {
        if (currentText !== undefined) {
          window.EventLog.emitFieldChanged(id, 'text', sanitizeHTML(currentText).trim());
          const timers = saveTimersRef.current;
          if (timers.has(id)) {
            clearTimeout(timers.get(id)!.timer);
            timers.delete(id);
          }
        }

        const todos = loadTodos();
        const item = todos.find(t => t.id === id);
        if (!item || item.type === 'section') return;

        window.EventLog.emitBatch([
          { type: 'field_changed', itemId: id, field: 'type', value: 'section' },
          { type: 'field_changed', itemId: id, field: 'level', value: 2 },
          { type: 'field_changed', itemId: id, field: 'indented', value: false },
        ]);
        syncAndEmit();
        pendingFocusRef.current = { itemId: id };
        notifyStateChange();
      },
      { itemId: id },
    );
  }, [pendingFocusRef]);

  const convertSectionToItem = useCallback((id: string, currentText?: string) => {
    withUndo(
      { itemId: id },
      () => {
        if (currentText !== undefined) {
          window.EventLog.emitFieldChanged(id, 'text', sanitizeHTML(currentText).trim());
          const timers = saveTimersRef.current;
          if (timers.has(id)) {
            clearTimeout(timers.get(id)!.timer);
            timers.delete(id);
          }
        }

        const todos = loadTodos();
        const item = todos.find(t => t.id === id);
        if (!item || item.type !== 'section') return;

        window.EventLog.emitBatch([
          { type: 'field_changed', itemId: id, field: 'type', value: 'todo' },
          { type: 'field_changed', itemId: id, field: 'level', value: null },
        ]);
        syncAndEmit();
        pendingFocusRef.current = { itemId: id };
        notifyStateChange();
      },
      { itemId: id },
    );
  }, [pendingFocusRef]);

  const setTodoIndent = useCallback((id: string, indented: boolean) => {
    withUndo(
      { itemId: id },
      () => {
        const todos = loadTodos();
        const todo = todos.find(t => t.id === id);
        if (todo && todo.type !== 'section') {
          window.EventLog.emitFieldChanged(id, 'indented', indented);
          pendingFocusRef.current = { itemId: id };
          notifyStateChange();
        }
      },
      { itemId: id },
    );
  }, [pendingFocusRef]);

  const setSectionLevel = useCallback((id: string, level: number, currentText?: string) => {
    withUndo(
      { itemId: id },
      () => {
        if (currentText !== undefined) {
          window.EventLog.emitFieldChanged(id, 'text', sanitizeHTML(currentText).trim());
          const timers = saveTimersRef.current;
          if (timers.has(id)) {
            clearTimeout(timers.get(id)!.timer);
            timers.delete(id);
          }
        }

        window.EventLog.emitFieldChanged(id, 'level', level);
        syncAndEmit();
        pendingFocusRef.current = { itemId: id };
        notifyStateChange();
      },
      { itemId: id },
    );
  }, [pendingFocusRef]);

  const moveItemUp = useCallback((id: string, currentText?: string) => {
    withUndo(
      { itemId: id },
      () => {
        if (currentText !== undefined) {
          window.EventLog.emitFieldChanged(id, 'text', sanitizeHTML(currentText).trim());
          const timers = saveTimersRef.current;
          if (timers.has(id)) {
            clearTimeout(timers.get(id)!.timer);
            timers.delete(id);
          }
        }

        const todos = loadTodos();
        const item = todos.find(t => t.id === id);
        if (!item) return;

        const parentId = item.parentId || null;
        const now = window.getVirtualNow();
        const siblings = getSiblings(todos, parentId).filter(t => !isHiddenFromActive(t, now));
        const idx = siblings.findIndex(t => t.id === id);
        if (idx <= 0) return;

        const prevSibling = siblings[idx - 1];
        const beforePrev = idx > 1 ? siblings[idx - 2].position : null;
        const newPosition = generatePositionBetween(beforePrev, prevSibling.position);

        window.EventLog.emitFieldChanged(id, 'position', newPosition);
        syncAndEmit();
        pendingFocusRef.current = { itemId: id };
        notifyStateChange();
      },
      { itemId: id },
    );
  }, [pendingFocusRef]);

  const moveItemDown = useCallback((id: string, currentText?: string) => {
    withUndo(
      { itemId: id },
      () => {
        if (currentText !== undefined) {
          window.EventLog.emitFieldChanged(id, 'text', sanitizeHTML(currentText).trim());
          const timers = saveTimersRef.current;
          if (timers.has(id)) {
            clearTimeout(timers.get(id)!.timer);
            timers.delete(id);
          }
        }

        const todos = loadTodos();
        const item = todos.find(t => t.id === id);
        if (!item) return;

        const parentId = item.parentId || null;
        const now = window.getVirtualNow();
        const siblings = getSiblings(todos, parentId).filter(t => !isHiddenFromActive(t, now));
        const idx = siblings.findIndex(t => t.id === id);
        if (idx === -1 || idx >= siblings.length - 1) return;

        const nextSibling = siblings[idx + 1];
        const afterNext = idx < siblings.length - 2 ? siblings[idx + 2].position : null;
        const newPosition = generatePositionBetween(nextSibling.position, afterNext);

        window.EventLog.emitFieldChanged(id, 'position', newPosition);
        syncAndEmit();
        pendingFocusRef.current = { itemId: id };
        notifyStateChange();
      },
      { itemId: id },
    );
  }, [pendingFocusRef]);

  // Auto-fade: the one destructive thing done without user action, and it
  // syncs everywhere, so only on state that has caught up with the server
  // (#226). Offline, items still render faded; archiving waits until synced.
  // Rule changes here must bump MIN_CLIENT_VERSION (lib/client-version.ts).
  const archiveOldItems = useCallback(() => {
    if (!window.ToDoSync.isCaughtUp()) return;
    const todos = loadTodos();
    const now = window.getVirtualNow();
    const { fadePauses } = loadSettings();
    const toArchive = todos.filter(t => {
      if (t.type === 'section') return false;
      if (t.important || t.completed || t.archived || isSnoozed(t, now)) return false;
      const clockStart = getFadeClockStart(getClockStart(t), now, fadePauses);
      return (now - clockStart) / (1000 * 60 * 60 * 24) >= 14;
    });

    if (toArchive.length > 0) {
      window.EventLog.emitFieldsChanged(toArchive.map(t => ({ itemId: t.id, field: 'archived', value: true })));
      notifyStateChange();
    }
  }, []);

  const archiveTodo = useCallback((id: string) => {
    withUndo(
      { itemId: id },
      () => {
        const todo = loadTodos().find(t => t.id === id);
        if (!todo || todo.archived || !todo.completed) return;
        window.EventLog.emitFieldsChanged([{ itemId: id, field: 'archived', value: true }]);
        notifyStateChange();
      },
      { itemId: id },
    );
  }, []);

  // Hide an item until `until`; when it returns, its clock restarts from then
  const snoozeTodo = useCallback((id: string, until: number) => {
    withUndo(
      { itemId: id },
      () => {
        const todo = loadTodos().find(t => t.id === id);
        if (!todo || todo.type === 'section' || todo.completed) return;
        const events: Array<{ itemId: string; field: string; value: unknown }> = [
          { itemId: id, field: 'snoozedUntil', value: until },
          { itemId: id, field: 'snoozeCount', value: (todo.snoozeCount || 0) + 1 },
        ];
        if (todo.archived) events.push({ itemId: id, field: 'archived', value: false });
        window.EventLog.emitFieldsChanged(events);
        notifyStateChange();
      },
      null,
    );
  }, []);

  // Return a snoozed item now, restarting its clock
  const unsnoozeTodo = useCallback((id: string) => {
    withUndo(
      null,
      () => {
        const todo = loadTodos().find(t => t.id === id);
        const now = window.getVirtualNow();
        if (!todo || !isSnoozed(todo, now)) return;
        window.EventLog.emitFieldChanged(id, 'snoozedUntil', now);
        notifyStateChange();
      },
      null,
    );
  }, []);

  const archiveCompleted = useCallback(() => {
    withUndo(
      null,
      () => {
        const todos = loadTodos();
        const toArchive = todos.filter(t => t.completed && !t.archived);
        if (toArchive.length > 0) {
          window.EventLog.emitFieldsChanged(toArchive.map(t => ({ itemId: t.id, field: 'archived', value: true })));
          notifyStateChange();
        }
      },
    );
  }, []);

  // Not undoable: the button toggles it back
  const toggleFadePause = useCallback(() => {
    const { fadePauses } = loadSettings();
    const now = window.getVirtualNow();
    const next = isFadePaused(fadePauses) ? resumeFading(fadePauses, now) : pauseFading(fadePauses, now);
    window.EventLog.emitFieldChanged(SETTINGS_ITEM_ID, 'fadePauses', next);
    notifyStateChange();
  }, []);

  const reorderTodo = useCallback((draggedId: string, targetId: string) => {
    withUndo(
      { itemId: draggedId },
      () => {
        const todos = loadTodos();
        const dragged = todos.find(t => t.id === draggedId);
        const target = todos.find(t => t.id === targetId);
        if (!dragged || !target) return;

        const newParentId = target.parentId || null;
        const siblings = getSiblings(todos, newParentId).filter(t => t.id !== draggedId);
        const targetIdx = siblings.findIndex(t => t.id === targetId);

        const before = targetIdx > 0 ? siblings[targetIdx - 1].position : null;
        const after = target.position;
        const newPos = generatePositionBetween(before, after);

        const events: Array<{ itemId: string; field: string; value: unknown }> = [
          { itemId: draggedId, field: 'position', value: newPos },
        ];

        if ((dragged.parentId || null) !== newParentId) {
          events.push({ itemId: draggedId, field: 'parentId', value: newParentId });
        }

        window.EventLog.emitFieldsChanged(events);
        syncAndEmit();
        notifyStateChange();
      },
      { itemId: draggedId },
    );
  }, []);

  return {
    debouncedSave,
    updateTodoText,
    flushPendingSaves,
    addTodo,
    deleteTodo,
    deleteSection,
    toggleComplete,
    markDoneYesterday,
    toggleImportant,
    insertTodoAfter,
    insertLineBefore,
    splitLineAt,
    backspaceOnLine,
    convertToSection,
    promoteItemToSection,
    convertSectionToItem,
    setTodoIndent,
    setSectionLevel,
    moveItemUp,
    moveItemDown,
    archiveOldItems,
    archiveCompleted,
    archiveTodo,
    snoozeTodo,
    unsnoozeTodo,
    reorderTodo,
    toggleFadePause,
  };
}

export type TodoActions = ReturnType<typeof useTodoActions>;
