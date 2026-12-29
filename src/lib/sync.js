// Sync layer for To-Don't
// Event-based sync: pushes local events to server, pulls remote events.

import { getSupabaseClient, getAccessToken } from './supabase-client.ts';
import { computeSyncStatus } from './sync-status.ts';
import { CLIENT_VERSION, CLIENT_VERSION_HEADER } from '../../lib/client-version.ts';

// Configuration - reads from window.SYNC_* variables set by compat.ts
function getConfig() {
  return {
    supabaseUrl: window.SYNC_SUPABASE_URL || '',
    supabaseAnonKey: window.SYNC_SUPABASE_ANON_KEY || '',
    apiUrl: window.SYNC_API_URL || '',
    schema: window.SYNC_SUPABASE_SCHEMA || 'public',
  };
}

// Check for test mode - disable sync in test mode
const isTestMode = new URLSearchParams(window.location.search).get('test-mode') === '1';

// Sync state
let syncEnabled = false;
let supabaseClient = null;
let realtimeChannel = null;
let isSyncing = false;
let syncPending = false;

// Event cursor - persisted in localStorage
const CURSOR_KEY = 'decay-event-cursor';

function getLastSeq() {
  return parseInt(localStorage.getItem(CURSOR_KEY) || '0', 10);
}

function setLastSeq(seq) {
  localStorage.setItem(CURSOR_KEY, String(seq));
}

// Pull pagination constants
const PULL_PAGE_SIZE = 500;
const MAX_PULL_PAGES = 50;

// Debounce timer for server sync
let serverSyncTimer = null;
const SERVER_SYNC_DEBOUNCE_MS = 2000;

// Retry with exponential backoff
let retryTimer = null;
let retryCount = 0;
const MAX_RETRIES = 5;
const BASE_RETRY_MS = 5000;
const MAX_RETRY_MS = 60000;

// Realtime recovery: while the realtime channel is down, poll the server and
// try to resubscribe. The Supabase client does not resubscribe a channel the
// server closed (e.g. because the access token expired while token refresh
// was failing offline), so without this we'd silently stop receiving changes.
let realtimeRecoveryTimer = null;
let realtimeRecoveryMs = 30000;
let realtimeChannelCounter = 0;

// Pending remote events (queued while user is editing)
let pendingRemoteEvents = [];

// Test override for access token (set via _test.setAccessTokenOverride)
let _testAccessToken = null;

// Whether local state has caught up with the server, for auto-fading (#226).
// staleGeneration is bumped whenever this device may have missed remote
// events (page hidden, offline, realtime down, sync off); a pull that
// succeeds records the generation it started in.
let staleGeneration = 0;
let caughtUpGeneration = -1;

function markStale() {
  staleGeneration++;
}

// True if this device may act on its local state as current, i.e. auto-fade
// items. A syncing device must have completed a pull since it last may have
// missed events, and have no remote events waiting to be applied. A device
// that doesn't sync (not configured, or test mode with sync off) always may.
function isCaughtUp() {
  if (!syncEnabled) return isTestMode || !isSyncConfigured();
  return caughtUpGeneration === staleGeneration && pendingRemoteEvents.length === 0;
}

// Status notification callback
let _statusCallback = null;
let realtimeConnected = false;
// Count of quarantined events (see markEventRejected in event-log.js)
let rejectedCount = 0;
// Set when the server refuses our pushes with 426 (code older than
// MIN_CLIENT_VERSION). Cleared by the next successful sync cycle.
let clientOutdated = false;

function notifyStatus() {
  if (!_statusCallback) return;
  _statusCallback(getSyncStatus());
}

function getSyncStatus() {
  return computeSyncStatus({
    isConfigured: isSyncConfigured(),
    isOnline: navigator.onLine,
    syncEnabled,
    realtimeConnected,
    isSyncing,
    syncPending,
    retryCount,
    maxRetries: MAX_RETRIES,
    baseRetryMs: BASE_RETRY_MS,
    maxRetryMs: MAX_RETRY_MS,
    rejectedCount,
    clientOutdated,
  });
}

// Check if sync is properly configured (no longer requires bearer token)
function isSyncConfigured() {
  const config = getConfig();
  return !!(config.supabaseUrl &&
            config.supabaseAnonKey &&
            config.apiUrl);
}

// Initialize Supabase client (use shared singleton)
function initSupabase() {
  if (!isSyncConfigured()) return null;
  return getSupabaseClient();
}

// Make API request with auth (JWT from Supabase session)
async function apiRequest(endpoint, options = {}) {
  const config = getConfig();
  const url = `${config.apiUrl}${endpoint}`;

  // Get JWT from current auth session (or test override)
  const token = _testAccessToken || await getAccessToken();
  if (!token) {
    throw new Error('No auth session — not signed in');
  }

  const headers = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${token}`,
    ...options.headers,
  };

  const response = await fetch(url, { ...options, headers });

  if (!response.ok) {
    const body = await response.json().catch(() => ({ error: 'Unknown error' }));
    const error = new Error(body.error || `HTTP ${response.status}`);
    error.status = response.status;
    error.body = body;
    throw error;
  }

  if (response.status === 204) return null;
  return response.json();
}

// Check if user is actively editing
function isUserEditing() {
  const activeElement = document.activeElement;
  if (!activeElement) return false;
  return activeElement.isContentEditable ||
         activeElement.tagName === 'INPUT' ||
         activeElement.tagName === 'TEXTAREA';
}

// ============================================
// Event-based sync
// ============================================

// Must not exceed MAX_EVENTS_PER_REQUEST in lib/event-validation.ts
const PUSH_BATCH_SIZE = 500;

async function pushEvents() {
  if (!window.EventLog) return;

  const unpushed = window.EventLog.getUnpushedEvents();
  if (unpushed.length === 0) return;

  console.log('[Sync] Pushing', unpushed.length, 'events');

  for (let i = 0; i < unpushed.length; i += PUSH_BATCH_SIZE) {
    await pushBatch(unpushed.slice(i, i + PUSH_BATCH_SIZE));
  }
}

// Index of the event the server permanently rejected, or null if the failure
// is not about one event (network, 5xx, or a 400 for the whole request).
function rejectedEventIndex(err, batchLength) {
  if (err.status !== 400 || !err.body) return null;
  const index = err.body.index;
  return Number.isInteger(index) && index >= 0 && index < batchLength ? index : null;
}

// Push one batch. If the server rejects one of its events (400 naming the
// event), quarantine that event and push the rest, so one bad event does not
// block everything after it (#207). Other failures are thrown for retry.
async function pushBatch(batch) {
  let pending = batch;
  while (pending.length > 0) {
    const payload = pending.map(e => ({
      id: e.id,
      itemId: e.itemId,
      type: e.type,
      field: e.field,
      value: e.value,
      timestamp: e.timestamp,
      clientId: e.clientId,
    }));

    let result;
    try {
      result = await apiRequest('/api/events', {
        method: 'POST',
        headers: { [CLIENT_VERSION_HEADER]: String(CLIENT_VERSION) },
        body: JSON.stringify({ events: payload }),
      });
    } catch (err) {
      const index = rejectedEventIndex(err, pending.length);
      if (index === null) throw err;
      const rejected = pending[index];
      console.error('[Sync] Server rejected event', rejected.id, '- quarantined:', err.message);
      window.EventLog.markEventRejected(rejected.id, err.message);
      pending = pending.filter((_, j) => j !== index);
      continue;
    }

    if (result && result.events) {
      const seqMap = {};
      for (const e of result.events) {
        seqMap[e.id] = e.seq;
      }
      window.EventLog.markEventsPushed(seqMap);

      console.log('[Sync] Pushed', result.events.length, 'events');
    }
    return;
  }
}

async function pullEvents() {
  if (!window.EventLog) return;

  const myClientId = window.EventLog.getClientId();
  let allRemoteEvents = [];
  let pageCount = 0;
  let hasMore = true;

  while (hasMore && pageCount < MAX_PULL_PAGES) {
    const since = getLastSeq();
    const result = await apiRequest(`/api/events?since=${since}&limit=${PULL_PAGE_SIZE}`);

    if (!result || !result.events || result.events.length === 0) break;

    const remoteEvents = result.events.filter(e => e.clientId !== myClientId);
    if (remoteEvents.length > 0) {
      allRemoteEvents = allRemoteEvents.concat(remoteEvents);
    }

    const maxSeq = Math.max(...result.events.map(e => e.seq));
    if (maxSeq > getLastSeq()) {
      setLastSeq(maxSeq);
    }

    pageCount++;
    hasMore = result.events.length >= PULL_PAGE_SIZE;
  }

  if (allRemoteEvents.length > 0) {
    console.log('[Sync] Pulled', allRemoteEvents.length, 'remote events in', pageCount, 'page(s)');
    window.EventLog.appendRemoteEvents(allRemoteEvents);

    if (typeof window.render === 'function' && !isUserEditing()) {
      window.render();
    }
  }
}

// Clear any pending retry timer
function clearRetryTimer() {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

// Schedule a retry with exponential backoff
function scheduleRetry() {
  if (retryCount >= MAX_RETRIES) {
    console.warn('[Sync] Max retries reached (' + MAX_RETRIES + '), giving up until next trigger');
    return;
  }

  const delay = Math.min(BASE_RETRY_MS * Math.pow(2, retryCount), MAX_RETRY_MS);
  retryCount++;
  console.log('[Sync] Scheduling retry ' + retryCount + '/' + MAX_RETRIES + ' in ' + delay + 'ms');

  clearRetryTimer();
  retryTimer = setTimeout(() => {
    retryTimer = null;
    syncCycle();
  }, delay);
}

// Full sync cycle: push then pull
async function syncCycle() {
  if (!syncEnabled) return;

  if (isSyncing) {
    syncPending = true;
    return;
  }

  isSyncing = true;
  notifyStatus();
  const generation = staleGeneration;
  try {
    await pushEvents();
    await pullEvents();

    // Now caught up: re-render so the archive pass (run after each render)
    // can auto-fade with current state
    const wasCaughtUp = isCaughtUp();
    caughtUpGeneration = generation;
    if (!wasCaughtUp && isCaughtUp() && typeof window.render === 'function' && !isUserEditing()) {
      window.render();
    }

    retryCount = 0;
    clearRetryTimer();
    clientOutdated = false;

    if (window.EventLog) {
      const unpushed = window.EventLog.getUnpushedEvents();
      if (unpushed.length === 0) {
        window.EventLog.compactEvents();
      }
    }
  } catch (err) {
    if (err.status === 426) {
      // Retrying can't succeed until this tab reloads into current code, so
      // don't spend retries; events stay unpushed and the status asks the
      // user to reload (#228). Later triggers (edits, tab visible) try again.
      console.warn('[Sync] Server refused push from out-of-date client; reload to update');
      clientOutdated = true;
      retryCount = 0;
      clearRetryTimer();
    } else {
      console.error('[Sync] Sync failed:', err);
      scheduleRetry();
    }
  } finally {
    if (window.EventLog) {
      rejectedCount = window.EventLog.getRejectedEvents().length;
    }
    isSyncing = false;
    notifyStatus();

    if (syncPending) {
      syncPending = false;
      syncCycle();
    }
  }
}

// Run a sync cycle now and wait for it, even if one is already in flight
// (that one may have started before the latest local edits). Rejects if the
// push fails, so callers can tell whether local edits reached the server.
async function flush() {
  if (!syncEnabled) return;
  if (serverSyncTimer) {
    clearTimeout(serverSyncTimer);
    serverSyncTimer = null;
  }
  while (isSyncing) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  await syncCycle();
  if (window.EventLog && window.EventLog.getUnpushedEvents().length > 0) {
    throw new Error('Unpushed events remain after sync');
  }
}

// Debounced sync trigger
function queueServerSync() {
  if (serverSyncTimer) {
    clearTimeout(serverSyncTimer);
  }

  clearRetryTimer();

  serverSyncTimer = setTimeout(() => {
    serverSyncTimer = null;
    syncCycle();
  }, SERVER_SYNC_DEBOUNCE_MS);
  notifyStatus();
}

// Handle realtime INSERT on events table
function handleRealtimeEvent(payload) {
  if (!window.EventLog) return;
  if (payload.eventType !== 'INSERT') return;

  const dbEvent = payload.new;
  if (!dbEvent) return;

  const myClientId = window.EventLog.getClientId();
  if (dbEvent.client_id === myClientId) return;

  const event = {
    id: dbEvent.id,
    itemId: dbEvent.item_id,
    type: dbEvent.type,
    field: dbEvent.field,
    value: dbEvent.value,
    timestamp: dbEvent.timestamp,
    clientId: dbEvent.client_id,
    seq: dbEvent.seq,
  };

  console.log('[Sync] Realtime event:', event.type, event.field || '', event.itemId?.substring(0, 8));

  if (isUserEditing()) {
    pendingRemoteEvents.push(event);
    return;
  }

  window.EventLog.appendRemoteEvents([event]);
  if (event.seq > getLastSeq()) {
    setLastSeq(event.seq);
  }
  if (typeof window.render === 'function') {
    window.render();
  }
}

// Apply all pending remote events
function applyPendingEvents() {
  if (pendingRemoteEvents.length === 0) return;

  console.log('[Sync] Applying', pendingRemoteEvents.length, 'queued events');
  const events = pendingRemoteEvents.slice();
  pendingRemoteEvents = [];

  window.EventLog.appendRemoteEvents(events);

  const maxSeq = Math.max(...events.map(e => e.seq).filter(s => s != null));
  if (maxSeq > getLastSeq()) {
    setLastSeq(maxSeq);
  }

  if (typeof window.render === 'function') {
    window.render();
  }
}

// Handle a status change from the realtime channel subscription
function handleChannelStatus(status) {
  console.log('[Sync] Realtime status:', status);
  const wasConnected = realtimeConnected;
  realtimeConnected = (status === 'SUBSCRIBED');

  if (realtimeConnected) {
    stopRealtimeRecovery();
    // Realtime only delivers events inserted while subscribed. Pull anything
    // we missed while the channel was down.
    if (!wasConnected) queueServerSync();
  } else {
    markStale();
    startRealtimeRecovery();
  }

  if (realtimeConnected !== wasConnected) notifyStatus();
}

// Subscribe to realtime changes on events table
function subscribeToRealtime() {
  if (!supabaseClient || !syncEnabled) return;

  // Listen for socket-level disconnects. (Connection is tracked via the
  // channel's SUBSCRIBED status, not socket open, since the socket can be
  // open while our channel is closed.)
  const rt = supabaseClient.realtime;
  if (rt && !rt._syncStatusHooked) {
    rt._syncStatusHooked = true;
    const onDown = () => {
      if (!syncEnabled) return;
      realtimeConnected = false;
      startRealtimeRecovery();
      notifyStatus();
    };
    if (typeof rt.onClose === 'function') rt.onClose(onDown);
    if (typeof rt.onError === 'function') rt.onError(onDown);
  }

  const config = getConfig();
  // Unique topic per subscription so we never get handed back a stale,
  // errored channel from the client's channel list.
  realtimeChannelCounter++;
  const channel = supabaseClient
    .channel('events-changes-' + realtimeChannelCounter)
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: config.schema, table: 'events' },
      handleRealtimeEvent
    );
  realtimeChannel = channel;
  channel.subscribe((status) => {
    // Ignore late callbacks from a channel we've already replaced
    if (channel !== realtimeChannel || !syncEnabled) return;
    handleChannelStatus(status);
  });
}

// Unsubscribe from realtime
function unsubscribeFromRealtime() {
  if (realtimeChannel) {
    const channel = realtimeChannel;
    realtimeChannel = null;
    Promise.resolve(supabaseClient.removeChannel(channel)).catch((err) => {
      console.warn('[Sync] removeChannel failed:', err);
    });
  }
}

function resubscribeToRealtime() {
  if (!supabaseClient || !syncEnabled) return;
  console.log('[Sync] Resubscribing to realtime');
  unsubscribeFromRealtime();
  subscribeToRealtime();
}

// One recovery attempt: catch up via HTTP and try to re-establish realtime
function realtimeRecoveryTick() {
  if (!syncEnabled || realtimeConnected) {
    stopRealtimeRecovery();
    return;
  }
  if (!navigator.onLine) return;
  syncCycle();
  resubscribeToRealtime();
}

function startRealtimeRecovery() {
  if (!syncEnabled || realtimeRecoveryTimer) return;
  realtimeRecoveryTimer = setInterval(realtimeRecoveryTick, realtimeRecoveryMs);
}

function stopRealtimeRecovery() {
  if (realtimeRecoveryTimer) {
    clearInterval(realtimeRecoveryTimer);
    realtimeRecoveryTimer = null;
  }
}

// ============================================
// Enable/Disable
// ============================================

async function enableSync() {
  if (isTestMode) {
    console.log('[Sync] Disabled in test mode');
    return false;
  }

  if (!isSyncConfigured()) {
    console.warn('[Sync] Not configured');
    return false;
  }

  try {
    supabaseClient = initSupabase();
    if (!supabaseClient) {
      throw new Error('Failed to initialize Supabase');
    }

    syncEnabled = true;
    notifyStatus();
    subscribeToRealtime();
    await syncCycle();

    console.log('[Sync] ✓ Enabled');
    return true;

  } catch (err) {
    console.error('[Sync] Enable failed:', err);
    syncEnabled = false;
    notifyStatus();
    return false;
  }
}

function disableSync() {
  syncEnabled = false;
  markStale();
  realtimeConnected = false;
  stopRealtimeRecovery();
  clearRetryTimer();
  retryCount = 0;
  unsubscribeFromRealtime();
  notifyStatus();
  console.log('[Sync] Disabled');
}

// Apply pending updates when user stops editing
function setupBlurHandler() {
  document.addEventListener('focusout', () => {
    setTimeout(() => {
      if (!isUserEditing()) {
        if (pendingRemoteEvents.length > 0) applyPendingEvents();
      }
    }, 100);
  });
}

// Re-sync when connectivity returns
function handleOnline() {
  if (!syncEnabled) return;
  console.log('[Sync] Online - re-syncing');
  queueServerSync();
  if (!realtimeConnected) resubscribeToRealtime();
}

// Catch up when the user returns to the tab. Background tabs and sleeping
// laptops can miss realtime events without any error being surfaced.
function handleVisibilityChange() {
  if (document.visibilityState !== 'visible') {
    markStale();
    return;
  }
  if (!syncEnabled) return;
  console.log('[Sync] Tab visible - re-syncing');
  queueServerSync();
  if (!realtimeConnected) resubscribeToRealtime();
}

// Initialize — no longer auto-enables (auth listener handles that)
function init() {
  if (isTestMode) {
    console.log('[Sync] Test mode - disabled');
    return;
  }

  setupBlurHandler();
  window.addEventListener('online', () => { handleOnline(); notifyStatus(); });
  window.addEventListener('offline', () => { markStale(); notifyStatus(); });
  document.addEventListener('visibilitychange', handleVisibilityChange);

  // Don't auto-enable here — initAuthListener() in store.ts handles
  // enabling sync after authentication is confirmed.
}

// Public API
const ToDoSync = {
  enable: enableSync,
  disable: disableSync,
  isEnabled: () => syncEnabled,
  isCaughtUp: isCaughtUp,
  isConfigured: isSyncConfigured,
  refresh: function() {
    return syncCycle();
  },
  flush: flush,
  getConfig: () => ({ ...getConfig() }),
  onEventsAppended: function(newEvents) {
    if (syncEnabled) {
      queueServerSync();
    }
  },
  getStatus: getSyncStatus,
  onStatusChange: function(cb) { _statusCallback = cb; },
};

// Expose internals for testing
if (isTestMode) {
  ToDoSync._test = {
    setSyncEnabled: (val) => { syncEnabled = val; },
    setAccessTokenOverride: (token) => { _testAccessToken = token; },
    setIsSyncing: (val) => { isSyncing = val; },
    setRetryCount: (val) => { retryCount = val; },
    setRealtimeConnected: (val) => { realtimeConnected = val; },
    setClientOutdated: (val) => { clientOutdated = val; },
    handleChannelStatus: handleChannelStatus,
    setSupabaseClient: (client) => { supabaseClient = client; },
    setRealtimeRecoveryMs: (ms) => { realtimeRecoveryMs = ms; },
    isRecoveringRealtime: () => realtimeRecoveryTimer !== null,
    stopRealtimeRecovery: stopRealtimeRecovery,
    notifyStatus: notifyStatus,
    triggerEventSync: () => syncCycle(),
    handleOnline: handleOnline,
    handleVisibilityChange: handleVisibilityChange,
    isSyncing: () => isSyncing,
    isSyncPending: () => syncPending,
    pullEvents: pullEvents,
    PULL_PAGE_SIZE: PULL_PAGE_SIZE,
    MAX_PULL_PAGES: MAX_PULL_PAGES,
    retryCount: () => retryCount,
    retryTimer: () => retryTimer,
    clearRetryTimer: clearRetryTimer,
    MAX_RETRIES: MAX_RETRIES,
    BASE_RETRY_MS: BASE_RETRY_MS,
    MAX_RETRY_MS: MAX_RETRY_MS,
  };
}

// Window global for backward compat (tests use window.ToDoSync)
window.ToDoSync = ToDoSync;

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

export default ToDoSync;
