import React, { useEffect, useRef, useState, useCallback } from 'react';
import { useSyncStatus, type SyncState } from '../store';

const SYNCING_DELAY_MS = 3000;
const LABEL_FADE_MS = 5000;

const DOT_COLORS: Record<SyncState, string> = {
  synced: '#4caf50',
  syncing: '#ffc107',
  error: '#f44336',
  reconnecting: '#9e9e9e',
  offline: '#9e9e9e',
  outdated: '#2196f3',
};

const LABELS: Record<SyncState, string> = {
  synced: 'Synced',
  syncing: 'Syncing\u2026',
  error: 'Sync error',
  reconnecting: 'Reconnecting\u2026',
  offline: 'Offline',
  outdated: 'Reload to update',
};

export function SyncStatus() {
  const status = useSyncStatus();
  const [displayState, setDisplayState] = useState<SyncState>(status.state);
  const [labelFaded, setLabelFaded] = useState(false);
  const syncingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fadeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (status.state === 'syncing' && displayState === 'synced') {
      // Delay showing yellow — only show if unsynced for >3s
      syncingTimer.current = setTimeout(() => {
        setDisplayState('syncing');
      }, SYNCING_DELAY_MS);
    } else if (status.state === 'synced') {
      // Clear any pending syncing timer and go straight to green
      if (syncingTimer.current) {
        clearTimeout(syncingTimer.current);
        syncingTimer.current = null;
      }
      setDisplayState('synced');
    } else {
      // Error, offline — show immediately
      if (syncingTimer.current) {
        clearTimeout(syncingTimer.current);
        syncingTimer.current = null;
      }
      setDisplayState(status.state);
    }

    return () => {
      if (syncingTimer.current) {
        clearTimeout(syncingTimer.current);
      }
    };
  }, [status.state, displayState]);

  useEffect(() => {
    if (displayState === 'synced') {
      fadeTimer.current = setTimeout(() => {
        setLabelFaded(true);
      }, LABEL_FADE_MS);
    } else {
      setLabelFaded(false);
    }
    return () => {
      if (fadeTimer.current) {
        clearTimeout(fadeTimer.current);
        fadeTimer.current = null;
      }
    };
  }, [displayState]);

  const dotColor = DOT_COLORS[displayState];
  const label = LABELS[displayState];

  let detail: string | null = null;
  if (displayState === 'outdated') {
    detail = 'A newer version is available. Your changes sync after you reload.';
  } else if (displayState === 'error') {
    if (status.retryCount != null && status.retryCount > 0) {
      detail = status.retryCount >= (status.maxRetries || 5)
        ? 'Retries exhausted'
        : `Retry ${status.retryCount}/${status.maxRetries} in ${Math.round((status.nextRetryMs || 0) / 1000)}s`;
    } else if (status.message) {
      detail = status.message;
    }
  }

  const [tooltipVisible, setTooltipVisible] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const handleClick = useCallback(() => {
    // The server won't take this code's changes; reloading fixes it (#228)
    if (displayState === 'outdated') {
      window.location.reload();
      return;
    }
    if (detail) setTooltipVisible(v => !v);
  }, [detail, displayState]);

  // Close tooltip when clicking outside
  useEffect(() => {
    if (!tooltipVisible) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setTooltipVisible(false);
      }
    };
    document.addEventListener('click', handleOutsideClick);
    return () => document.removeEventListener('click', handleOutsideClick);
  }, [tooltipVisible]);

  // Hide tooltip when state changes away from error
  useEffect(() => {
    if (displayState !== 'error') setTooltipVisible(false);
  }, [displayState]);

  return (
    <div ref={containerRef} className={`sync-status${displayState === 'outdated' ? ' outdated' : ''}`} title={label} onClick={handleClick}>
      <span className="sync-dot" style={{ backgroundColor: dotColor }} />
      <span className={`sync-label${labelFaded ? ' faded' : ''}`}>{label}</span>
      {detail && <span className={`sync-tooltip${tooltipVisible ? ' visible' : ''}`}>{detail}</span>}
    </div>
  );
}
