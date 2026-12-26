import { useSyncExternalStore, useEffect, useState } from 'react';
import type { TodoItem, ViewMode } from './types';
import type { SyncState, SyncStatus } from './lib/sync-status';
import { getSupabaseClient } from './lib/supabase-client';
import { claimAccountData, clearAccountData } from './lib/account-data';
import type { Session } from '@supabase/supabase-js';
import type { Settings } from '../lib/settings';

// In-memory cache for parsed todos
let _todosCacheJson: string | null = null;
let _todosCacheParsed: TodoItem[] | null = null;

let _listeners: Set<() => void> = new Set();
let _stateVersion = 0;

export function loadTodos(): TodoItem[] {
  const data = localStorage.getItem('decay-todos');
  if (!data) {
    _todosCacheJson = null;
    _todosCacheParsed = null;
    return [];
  }
  if (_todosCacheJson !== null && data === _todosCacheJson && _todosCacheParsed !== null) {
    return _todosCacheParsed.slice();
  }
  _todosCacheJson = data;
  _todosCacheParsed = JSON.parse(data);
  return _todosCacheParsed!.slice();
}

// Account settings, materialized by event-log.js from the event log
let _settingsCacheJson: string | null = null;
let _settingsCache: Settings = { fadePauses: [] };

export function loadSettings(): Settings {
  const data = localStorage.getItem('decay-settings');
  if (!data) return { fadePauses: [] };
  if (data !== _settingsCacheJson) {
    _settingsCacheJson = data;
    _settingsCache = JSON.parse(data);
  }
  return _settingsCache;
}

export function saveTodos(todos: TodoItem[]): void {
  const json = JSON.stringify(todos);
  localStorage.setItem('decay-todos', json);
  _todosCacheJson = json;
  _todosCacheParsed = todos;
}

export function invalidateTodoCache(): void {
  _todosCacheJson = null;
  _todosCacheParsed = null;
}

export function notifyStateChange(): void {
  _stateVersion++;
  _listeners.forEach(cb => cb());
}

function subscribe(callback: () => void): () => void {
  _listeners.add(callback);
  return () => { _listeners.delete(callback); };
}

function getSnapshot(): number {
  return _stateVersion;
}

export function useStateVersion(): number {
  return useSyncExternalStore(subscribe, getSnapshot);
}

// View mode store
let _viewMode: ViewMode = (localStorage.getItem('decay-todos-view-mode') as ViewMode) || 'important';
// Migration
if (_viewMode === 'custom' as string || _viewMode === 'auto' as string) {
  _viewMode = 'active';
  localStorage.setItem('decay-todos-view-mode', _viewMode);
}

let _viewListeners: Set<() => void> = new Set();
let _viewVersion = 0;

export function getViewMode(): ViewMode {
  return _viewMode;
}

export function setViewMode(mode: ViewMode): void {
  _viewMode = mode;
  localStorage.setItem('decay-todos-view-mode', mode);
  _viewVersion++;
  _viewListeners.forEach(cb => cb());
}

export function useViewMode(): ViewMode {
  useSyncExternalStore(
    (cb) => { _viewListeners.add(cb); return () => { _viewListeners.delete(cb); }; },
    () => _viewVersion,
  );
  return _viewMode;
}

// Sync status store
export type { SyncState, SyncStatus } from './lib/sync-status';

let _syncStatus: SyncStatus = { state: 'error' };
let _syncListeners: Set<() => void> = new Set();
let _syncVersion = 0;

export function initSyncStatusListener(): void {
  if (window.ToDoSync && window.ToDoSync.onStatusChange) {
    window.ToDoSync.onStatusChange((status: SyncStatus) => {
      _syncStatus = status;
      _syncVersion++;
      _syncListeners.forEach(cb => cb());
    });
    // Read initial status
    if (window.ToDoSync.getStatus) {
      _syncStatus = window.ToDoSync.getStatus() as SyncStatus;
    }
  }
}

export function useSyncStatus(): SyncStatus {
  useSyncExternalStore(
    (cb) => { _syncListeners.add(cb); return () => { _syncListeners.delete(cb); }; },
    () => _syncVersion,
  );
  return _syncStatus;
}

// Auth state store
export type AuthState = 'loading' | 'authenticated' | 'unauthenticated';

let _authState: AuthState = 'loading';
let _authEmail: string | null = null;
let _authListeners: Set<() => void> = new Set();
let _authVersion = 0;

function setAuthState(state: AuthState, email?: string | null): void {
  _authState = state;
  _authEmail = email ?? null;
  _authVersion++;
  _authListeners.forEach(cb => cb());
}

export function useAuthState(): AuthState {
  useSyncExternalStore(
    (cb) => { _authListeners.add(cb); return () => { _authListeners.delete(cb); }; },
    () => _authVersion,
  );
  return _authState;
}

export function useAuthEmail(): string | null {
  useSyncExternalStore(
    (cb) => { _authListeners.add(cb); return () => { _authListeners.delete(cb); }; },
    () => _authVersion,
  );
  return _authEmail;
}

/**
 * Initialize auth listener. Checks existing session and listens for changes.
 * On auth change: enable/disable sync via window.ToDoSync.
 */
export async function initAuthListener(): Promise<void> {
  const client = getSupabaseClient();
  if (!client) {
    // Sync not configured — no auth needed
    setAuthState('unauthenticated');
    return;
  }

  // Check existing session
  try {
    const { data: { session } } = await client.auth.getSession();
    handleSession(session);
  } catch (err) {
    console.error('[Auth] getSession failed:', err);
    setAuthState('unauthenticated');
  }

  // Listen for auth changes
  client.auth.onAuthStateChange((_event, session) => {
    handleSession(session);
  });
}

function handleSession(session: Session | null): void {
  if (!session) {
    setAuthState('unauthenticated');
    if (window.ToDoSync && window.ToDoSync.isEnabled()) {
      window.ToDoSync.disable();
    }
    return;
  }

  // A different user than the one who owns the local data: it was cleared,
  // so reload to rebuild in-memory state before anything can sync.
  if (claimAccountData(session.user.id)) {
    if (window.ToDoSync && window.ToDoSync.isEnabled()) {
      window.ToDoSync.disable();
    }
    window.location.reload();
    return;
  }

  setAuthState('authenticated', session.user?.email);
  if (window.ToDoSync && !window.ToDoSync.isEnabled()) {
    window.ToDoSync.enable();
  }
}

const SIGN_OUT_FLUSH_TIMEOUT_MS = 5000;

/**
 * Sign out: push any unsynced edits (best effort), clear the account's local
 * data, end the session, and reload so no in-memory state survives.
 */
export async function signOut(): Promise<void> {
  const client = getSupabaseClient();
  if (!client) return;

  if (window.ToDoSync && window.ToDoSync.isEnabled()) {
    await Promise.race([
      window.ToDoSync.flush().catch(err => console.error('[Auth] Final sync failed:', err)),
      new Promise(resolve => setTimeout(resolve, SIGN_OUT_FLUSH_TIMEOUT_MS)),
    ]);
    window.ToDoSync.disable();
  }

  clearAccountData();
  try {
    await client.auth.signOut();
  } catch (err) {
    console.error('[Auth] signOut failed:', err);
  }
  window.location.reload();
}
