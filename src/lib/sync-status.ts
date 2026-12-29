// Pure sync status computation — no browser dependencies, easily unit testable.

export type SyncState = 'synced' | 'syncing' | 'error' | 'reconnecting' | 'offline' | 'outdated';

export interface SyncStatus {
  state: SyncState;
  retryCount?: number;
  maxRetries?: number;
  nextRetryMs?: number;
  message?: string;
}

export interface SyncStatusInput {
  isConfigured: boolean;
  isOnline: boolean;
  syncEnabled: boolean;
  realtimeConnected: boolean;
  isSyncing: boolean;
  syncPending: boolean;
  retryCount: number;
  maxRetries: number;
  baseRetryMs: number;
  maxRetryMs: number;
  // Local events the server permanently rejected (quarantined, not pushed)
  rejectedCount: number;
  // The server refused our pushes as coming from out-of-date code (426).
  // Retrying can't help; reloading into current code does (#228)
  clientOutdated: boolean;
}

export function computeSyncStatus(input: SyncStatusInput): SyncStatus {
  if (!input.isConfigured) return { state: 'error', message: 'Sync not configured' };
  if (!input.isOnline) return { state: 'offline' };
  if (input.clientOutdated) return { state: 'outdated' };
  if (input.retryCount > 0 && !input.isSyncing) {
    const delay = Math.min(input.baseRetryMs * Math.pow(2, input.retryCount - 1), input.maxRetryMs);
    return { state: 'error', retryCount: input.retryCount, maxRetries: input.maxRetries, nextRetryMs: delay };
  }
  // Persistent until the next app load retries the rejected events (#207)
  if (input.rejectedCount > 0) {
    const n = input.rejectedCount;
    return { state: 'error', message: `${n} change${n === 1 ? '' : 's'} couldn't be saved to the server` };
  }
  // Without a live realtime channel, remote changes stop arriving, so we can't
  // claim to be synced even if the last HTTP pull succeeded (see #78).
  if (input.syncEnabled && !input.realtimeConnected) return { state: 'reconnecting' };
  if (input.isSyncing || input.syncPending) return { state: 'syncing' };
  return { state: 'synced' };
}
