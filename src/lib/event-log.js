// Event Log for To-Don't
// Client-side event sourcing: all mutations are recorded as events.
// Current state is derived by projecting (replaying) the event log.
// The materialized state is cached in localStorage 'decay-todos' for
// backward compatibility with existing code that reads it.

import { projectState } from '../../lib/project-state';
import { projectSettings, latestSettingsEvents } from '../../lib/settings';

const EVENTS_KEY = 'decay-events';
const TODOS_KEY = 'decay-todos';
const SETTINGS_KEY = 'decay-settings';
const CLIENT_ID_KEY = 'decay-client-id';

// In-memory cache for the event log JSON string
let _eventsCacheJson = null;
let _eventsCache = null;

// Capture mechanism for undo: null = not capturing, [] = capturing
let _capturedEvents = null;
let _captureDepth = 0;

// ============================================
// Client ID
// ============================================

function getOrCreateClientId() {
  let clientId = localStorage.getItem(CLIENT_ID_KEY);
  if (!clientId) {
    clientId = crypto.randomUUID();
    localStorage.setItem(CLIENT_ID_KEY, clientId);
  }
  return clientId;
}

const clientId = getOrCreateClientId();

// ============================================
// Event Log Storage
// ============================================

function loadEvents() {
  const data = localStorage.getItem(EVENTS_KEY);
  if (!data) {
    _eventsCacheJson = null;
    _eventsCache = null;
    return [];
  }
  if (_eventsCacheJson !== null && data === _eventsCacheJson) {
    return structuredClone(_eventsCache);
  }
  _eventsCacheJson = data;
  _eventsCache = JSON.parse(data);
  return structuredClone(_eventsCache);
}

function saveEvents(events) {
  const json = JSON.stringify(events);
  localStorage.setItem(EVENTS_KEY, json);
  _eventsCacheJson = json;
  _eventsCache = events;
}

// ============================================
// Event Creation
// ============================================

function createEvent(type, itemId, field, value) {
  const now = (typeof window.getVirtualNow === 'function')
    ? window.getVirtualNow()
    : Date.now();

  return {
    id: crypto.randomUUID(),
    itemId: itemId,
    type: type,
    field: field || null,
    value: value,
    timestamp: now,
    clientId: clientId,
    seq: null, // Assigned by server on push
  };
}

// ============================================
// Core Append
// ============================================

function appendEvents(newEvents) {
  const events = loadEvents();
  events.push(...newEvents);
  saveEvents(events);

  // Capture for undo if active
  if (_capturedEvents !== null) {
    _capturedEvents.push(...newEvents.map(e => ({ id: e.id, event: structuredClone(e) })));
  }

  // Re-project and materialize state
  rematerialize(events);

  // Notify sync layer
  if (window.ToDoSync && window.ToDoSync.onEventsAppended) {
    window.ToDoSync.onEventsAppended(newEvents);
  }
}

// Project the log into items and settings and cache both in localStorage
function rematerialize(events) {
  materializeSettings(events);
  materializeState(projectState(events));
}

function materializeSettings(events) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(projectSettings(events)));
}

function materializeState(state) {
  // Preserve serverUuid from existing stored state
  const existing = localStorage.getItem(TODOS_KEY);
  if (existing) {
    const existingTodos = JSON.parse(existing);
    const uuidMap = new Map();
    for (const t of existingTodos) {
      if (t.serverUuid) uuidMap.set(t.id, t.serverUuid);
    }
    for (const item of state) {
      if (!item.serverUuid && uuidMap.has(item.id)) {
        item.serverUuid = uuidMap.get(item.id);
      }
    }
  }
  const json = JSON.stringify(state);
  localStorage.setItem(TODOS_KEY, json);
  // Invalidate the store cache so React sees fresh data
  if (typeof window.invalidateTodoCache === 'function') {
    window.invalidateTodoCache();
  }
}

// ============================================
// High-level Mutation API
// ============================================

function emitItemCreated(itemId, initialState) {
  const event = createEvent('item_created', itemId, null, initialState);
  appendEvents([event]);
}

function emitFieldChanged(itemId, field, value) {
  const event = createEvent('field_changed', itemId, field, value);
  appendEvents([event]);
}

function emitFieldsChanged(changes) {
  const events = changes.map(c => createEvent('field_changed', c.itemId, c.field, c.value));
  appendEvents(events);
}

function emitItemDeleted(itemId) {
  const event = createEvent('item_deleted', itemId, null, null);
  appendEvents([event]);
}

function emitBatch(eventSpecs) {
  const events = eventSpecs.map(s => createEvent(s.type, s.itemId, s.field || null, s.value));
  appendEvents(events);
}

// ============================================
// Undo/Redo Capture
// ============================================

function beginCapture() {
  _captureDepth++;
  if (_captureDepth === 1) {
    _capturedEvents = [];
  }
}

function endCapture() {
  _captureDepth--;
  if (_captureDepth === 0) {
    const result = _capturedEvents;
    _capturedEvents = null;
    return result;
  }
  // Nested capture: return null to indicate "still capturing"
  return null;
}

function removeEventsByIds(eventIds) {
  const idSet = new Set(eventIds);
  const events = loadEvents().filter(e => !idSet.has(e.id));
  saveEvents(events);
  rematerialize(events);
}

function reappendEvents(eventsToAdd) {
  const events = loadEvents();
  events.push(...eventsToAdd);
  saveEvents(events);
  rematerialize(events);
}

// ============================================
// Sync Helpers
// ============================================

// Events not yet on the server and not quarantined
function getUnpushedEvents() {
  return loadEvents().filter(e => e.seq === null && !e.rejected);
}

// Quarantine: the server permanently rejected this event (400). Keep it so the
// local view is unchanged, but stop pushing it so later events still sync.
// `rejected` holds the server's reason; it is never sent to the server.
function markEventRejected(eventId, reason) {
  const events = loadEvents();
  const event = events.find(e => e.id === eventId);
  if (!event) return;
  event.rejected = reason || 'rejected';
  saveEvents(events);
}

function getRejectedEvents() {
  return loadEvents().filter(e => e.seq === null && e.rejected);
}

// Lift the quarantine so rejected events are pushed again. Runs once per app
// load, so a rejection caused by a client/server version mismatch during a
// deploy recovers on its own.
function clearRejections() {
  const events = loadEvents();
  let changed = false;
  for (const event of events) {
    if (event.rejected) {
      delete event.rejected;
      changed = true;
    }
  }
  if (changed) saveEvents(events);
}

function markEventsPushed(seqMap) {
  const events = loadEvents();
  let changed = false;
  for (const event of events) {
    if (seqMap[event.id] !== undefined) {
      event.seq = seqMap[event.id];
      changed = true;
    }
  }
  if (changed) saveEvents(events);
}

function appendRemoteEvents(remoteEvents) {
  const events = loadEvents();
  const existingIds = new Set(events.map(e => e.id));
  const newEvents = remoteEvents.filter(e => !existingIds.has(e.id));
  if (newEvents.length === 0) return;

  events.push(...newEvents);
  saveEvents(events);

  // Re-project and materialize
  rematerialize(events);
}

// ============================================
// Log Compaction
// ============================================

function compactEvents() {
  const events = loadEvents();
  if (events.length === 0) return;

  const unsynced = events.filter(e => e.seq === null);
  const state = projectState(events);

  const syntheticEvents = state.map(item => ({
    id: crypto.randomUUID(),
    itemId: item.id,
    type: 'item_created',
    field: null,
    value: {
      text: item.text,
      createdAt: item.createdAt,
      important: item.important,
      completed: item.completed,
      completedAt: item.completedAt,
      archived: item.archived,
      archivedAt: item.archivedAt,
      position: item.position,
      type: item.type,
      level: item.level,
      indented: item.indented,
      textUpdatedAt: item.textUpdatedAt,
      importantUpdatedAt: item.importantUpdatedAt,
      completedUpdatedAt: item.completedUpdatedAt,
      positionUpdatedAt: item.positionUpdatedAt,
      typeUpdatedAt: item.typeUpdatedAt,
      levelUpdatedAt: item.levelUpdatedAt,
      indentedUpdatedAt: item.indentedUpdatedAt,
      archivedUpdatedAt: item.archivedUpdatedAt,
      parentId: item.parentId || null,
      parentIdUpdatedAt: item.parentIdUpdatedAt,
      snoozedUntil: item.snoozedUntil,
      snoozedUntilUpdatedAt: item.snoozedUntilUpdatedAt,
      snoozeCount: item.snoozeCount,
      snoozeCountUpdatedAt: item.snoozeCountUpdatedAt,
    },
    timestamp: item.createdAt,
    clientId: clientId,
    seq: 0, // Marks as already synced
  }));

  // Settings aren't items, so keep the synced events that determine them
  const settingsEvents = latestSettingsEvents(events.filter(e => e.seq !== null));

  const compacted = syntheticEvents.concat(settingsEvents, unsynced);
  saveEvents(compacted);

  console.log('[EventLog] Compacted', events.length, 'events to', compacted.length,
    '(' + syntheticEvents.length, 'snapshots +', settingsEvents.length, 'settings +',
    unsynced.length, 'unsynced)');
}

// ============================================
// Migration from existing state
// ============================================

function migrateFromState() {
  const existingEvents = localStorage.getItem(EVENTS_KEY);
  if (existingEvents && JSON.parse(existingEvents).length > 0) return false;

  const existingTodos = localStorage.getItem(TODOS_KEY);
  if (!existingTodos) return false;

  const todos = JSON.parse(existingTodos);
  if (todos.length === 0) return false;

  const events = [];

  for (const todo of todos) {
    const itemId = todo.id;

    events.push({
      id: crypto.randomUUID(),
      itemId: itemId,
      type: 'item_created',
      field: null,
      value: {
        text: todo.text || '',
        position: todo.position || 'n',
        type: todo.type || undefined,
        level: todo.level || undefined,
        indented: todo.indented || false,
        important: todo.important || false,
        archived: todo.archived || false,
      },
      timestamp: todo.createdAt || Date.now(),
      clientId: clientId,
      seq: null,
    });

    if (todo.completed) {
      events.push({
        id: crypto.randomUUID(),
        itemId: itemId,
        type: 'field_changed',
        field: 'completed',
        value: true,
        timestamp: todo.completedUpdatedAt || todo.completedAt || Date.now(),
        clientId: clientId,
        seq: null,
      });
    }
  }

  saveEvents(events);

  const projected = projectState(events);
  const originalById = new Map(todos.map(t => [t.id, t]));
  for (const item of projected) {
    const orig = originalById.get(item.id);
    if (orig && orig.serverUuid) {
      item.serverUuid = orig.serverUuid;
    }
  }
  materializeState(projected);
  return true;
}

// ============================================
// Parent ID Migration
// ============================================

function migrateToParentIds() {
  const events = loadEvents();
  if (events.length === 0) return false;

  const state = projectState(events);
  if (state.length === 0) return false;

  // Check if migration is needed: sections exist but no items have parentId
  const hasSections = state.some(item => item.type === 'section');
  if (!hasSections) return false;

  const hasParentIds = state.some(item => item.parentId != null);
  if (hasParentIds) return false;

  // Walk items in position order (flat, since all parentId are null).
  // Track current L1 and L2 sections, assign parentId to each item.
  let currentL1 = null;
  let currentL2 = null;
  const changes = [];

  for (const item of state) {
    if (item.type === 'section') {
      const level = item.level || 2;
      if (level === 1) {
        currentL1 = item.id;
        currentL2 = null;
        // L1 section is top-level, parentId stays null
      } else {
        // L2 section belongs under current L1 section
        currentL2 = item.id;
        if (currentL1) {
          changes.push({ itemId: item.id, field: 'parentId', value: currentL1 });
        }
      }
    } else {
      // Regular item belongs under the most specific enclosing section
      const parentId = currentL2 || currentL1 || null;
      if (parentId) {
        changes.push({ itemId: item.id, field: 'parentId', value: parentId });
      }
    }
  }

  if (changes.length === 0) return false;

  const newEvents = changes.map(c => createEvent('field_changed', c.itemId, c.field, c.value));
  appendEvents(newEvents);

  console.log('[EventLog] Migrated', changes.length, 'items to parentId tree structure');
  return true;
}

// ============================================
// Initialization
// ============================================

// Drop auto-fades (archived: true on an uncompleted todo) that haven't been
// pushed. Auto-fading is derived from the rules, so this loses nothing: the
// archive pass works them out again once this device has caught up (#226).
// This undoes fades made by out-of-date code whose pushes the server refused
// (lib/client-version.ts), before this code can push them.
function discardUnpushedAutoFades() {
  const events = loadEvents();
  const items = new Map(projectState(events).map(item => [item.id, item]));
  const isUnpushedAutoFade = (e) => {
    if (e.seq != null || e.type !== 'field_changed' || e.field !== 'archived' || e.value !== true) return false;
    const item = items.get(e.itemId);
    return !!item && item.type !== 'section' && !item.completed;
  };
  if (!events.some(isUnpushedAutoFade)) return;
  saveEvents(events.filter(e => !isUnpushedAutoFade(e)));
}

discardUnpushedAutoFades();

const migrated = migrateFromState();

if (!migrated) {
  const initEvents = loadEvents();
  if (initEvents.length > 0) {
    const state = projectState(initEvents);
    const existingTodos = localStorage.getItem(TODOS_KEY);
    if (existingTodos) {
      const existing = JSON.parse(existingTodos);
      const uuidById = new Map();
      for (const t of existing) {
        if (t.serverUuid) uuidById.set(t.id, t.serverUuid);
      }
      for (const item of state) {
        if (uuidById.has(item.id)) {
          item.serverUuid = uuidById.get(item.id);
        }
      }
    }
    materializeState(state);
  }
  materializeSettings(initEvents);
}

// Migrate to parentId tree structure if needed
migrateToParentIds();

clearRejections();

// ============================================
// Public API
// ============================================

const EventLog = {
  // Mutation API
  emitItemCreated,
  emitFieldChanged,
  emitFieldsChanged,
  emitItemDeleted,
  emitBatch,

  // State access
  projectState,

  // Undo/redo capture
  beginCapture,
  endCapture,
  removeEventsByIds,
  reappendEvents,

  // Sync helpers
  getClientId: function() { return clientId; },
  loadEvents,
  getUnpushedEvents,
  markEventsPushed,
  markEventRejected,
  getRejectedEvents,
  appendRemoteEvents,
  compactEvents,
};

// Window global for backward compat (tests and sync.js use window.EventLog)
window.EventLog = EventLog;

export default EventLog;
