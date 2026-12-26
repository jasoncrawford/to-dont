// Account-wide settings, stored in the event log so they sync like items.
//
// Settings are field_changed events on a reserved item id. No item_created
// event is ever emitted for it, so projectState (which ignores field_changed
// for unknown items) never turns it into an item. Each field is
// last-write-wins by event timestamp.

// Per-user: events are scoped by user_id, so every account shares this id.
export const SETTINGS_ITEM_ID = '00000000-0000-4000-8000-000000000000';

// A period when fading was paused. end is null while the pause is ongoing.
export interface FadePause {
  start: number;
  end: number | null;
}

export interface Settings {
  fadePauses: FadePause[];
}

// Settings fields, for event validation
export const SETTINGS_FIELDS = new Set(['fadePauses']);

interface SettingsEvent {
  itemId: string;
  type: string;
  field: string | null;
  value: any;
  timestamp: number;
}

export function isValidFadePauses(value: unknown): value is FadePause[] {
  return Array.isArray(value) && value.every(p =>
    typeof p === 'object' && p !== null &&
    typeof p.start === 'number' &&
    (p.end === null || typeof p.end === 'number'));
}

export function isSettingsEvent(event: SettingsEvent): boolean {
  return event.itemId === SETTINGS_ITEM_ID && event.type === 'field_changed';
}

export function projectSettings(events: SettingsEvent[]): Settings {
  const settings: Settings = { fadePauses: [] };
  let fadePausesUpdatedAt = -Infinity;
  for (const event of events) {
    if (!isSettingsEvent(event)) continue;
    if (event.field === 'fadePauses' && event.timestamp >= fadePausesUpdatedAt &&
        isValidFadePauses(event.value)) {
      settings.fadePauses = event.value;
      fadePausesUpdatedAt = event.timestamp;
    }
  }
  return settings;
}

// The events that determine the current settings (one per field), for log
// compaction.
export function latestSettingsEvents<E extends SettingsEvent>(events: E[]): E[] {
  const latest = new Map<string, E>();
  for (const event of events) {
    if (!isSettingsEvent(event) || event.field === null) continue;
    const prev = latest.get(event.field);
    if (!prev || event.timestamp >= prev.timestamp) latest.set(event.field, event);
  }
  return [...latest.values()];
}
