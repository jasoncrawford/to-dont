# To-Don't - Product Specification

## Overview

To-Don't is a minimalist todo application where items naturally fade away over time. The core philosophy is that most tasks either get done or become irrelevant - items that linger without action gradually disappear, reducing mental clutter without requiring manual cleanup.

## Core Concepts

### Decay and Fading
- Items fade in opacity over 14 days from creation
- After 14 days, items are automatically archived (hidden from Active view)
- A device only auto-archives once it has synced with the server since it was opened (or last went offline or into the background), so a device that has been away can't archive something an up-to-date device wouldn't. While offline, items still fade but archiving waits until the device is back online and synced
- Archived items appear in the "Faded" view tab
- This creates gentle pressure to act on items while they're visible

### Pause Fading
- A stopgap for vacations: the "Pause fading" button (next to "Archive completed" in the Active view) stops the clock for every item until "Resume fading" is clicked
- While paused, items don't fade, important items don't escalate, and nothing auto-archives. Paused time doesn't count toward an item's age, so after resuming each item picks up where it left off (an item added during the pause starts its clock at resume)
- Snoozed items still return on schedule while paused; their clock starts at the later of their return time and the resume
- The pause is account-wide and syncs across devices

### Importance
- Items can be marked as "important" (urgent)
- Important items never fade or auto-archive
- Important items visually escalate over time (increasingly prominent styling)
- Escalation levels increase approximately every 3-4 days
- This makes neglected important items increasingly hard to ignore

### Snooze
- A todo can be snoozed to a future date/time from its context menu (Snooze ›): This afternoon (3pm, only before 3pm), Tomorrow, 2 days, 3 days, This weekend (Saturday; not offered on weekends), Next week (Monday), 1 week, 2 weeks — all at 8am — or Pick a date… (calendar popover). Each preset shows its target in a lavender hint ("Tue", "Dec 27"); the default 8 AM time is left out, other times are shown ("3 PM")
- The Pick a date… popover is a full month calendar (past days greyed out and disabled), a time field that accepts any typed time ("10:30", "3pm", "1430", "noon"; a bare 1–6 means PM), and quick-time buttons (8 AM, 12 PM, 3 PM, 6 PM) that fill the field. It opens on tomorrow at 8 AM; arrow keys move the day, Enter or double-clicking a day confirms, Escape cancels
- Snoozed items are hidden from the Active and Important views and listed in the Snoozed view, soonest first, showing when they'll return ("Tomorrow", "Sat, Dec 26", or with a time when it isn't 8 AM)
- When the time comes, the item reappears in its original place in the Active list. Its clock restarts: fading and importance escalation count from the return time, not from creation. The original creation date is kept and still shown
- Snoozed items can be unsnoozed from the context menu, which returns them immediately (with a fresh clock). They don't offer Snooze again; changing the return time is tracked separately (#180)
- Snoozed items are drawn in a mild purple (important ones keep their red)
- Snoozing a faded item takes it out of the Faded view; it returns like any other snoozed item
- Completed items and sections can't be snoozed; marking a snoozed item done also unsnoozes it
- Each item counts how many times it has been snoozed (`snoozeCount`, not yet displayed)

### Views
- **Active view**: Shows incomplete items in user-defined order, with completed items shown but struck through
- **Snoozed view**: Shows snoozed items, sorted by return time, with the return time in the date column
- **Faded view**: Shows archived (faded away) items that were never completed, sorted by archive date
- **Done view**: Shows completed items grouped by completion date (Today, Yesterday, or date), in reverse chronological order

### Sections
- Empty items can be converted to section headers by pressing Enter
- Sections group related items visually
- Two levels: Level 1 (prominent) and Level 2 (subtle, indented)
- Context menu: a ⋯ button appears on hover (hover-capable devices), and right-click opens the same menu. Entries: Delete header (removes only the header; its items keep their place in the list and join the preceding section, if any), Delete entire section (removes the header and everything nested under it, except archived items). Both can be undone. Touch devices keep the swipe-to-reveal tray.
- Sections and their children move together when reordered

### Indentation
- Todos can be indented with Tab for visual grouping
- Indented items appear nested under the item above them
- Unindent with Shift+Tab
- Dragging a todo brings its indented sub-items along as a block; a block can't be dropped between another todo and its sub-items
- Dragging an indented item moves only that item

### Sequences
- Items containing arrows (`->`, `-->`, `→`, etc.) represent sequential tasks
- When completed, the item splits: text before arrow is marked done, text after becomes a new item
- Example: "draft email -> send email" when checked becomes "[x] draft email" and "[ ] send email"

## User Interface

### Layout
- Tab bar at top: Important | Active | Snoozed | Faded | Done (on narrow screens the sync status shows only its colored dot)
- Todo list in the middle
- New item input at bottom (Active view only)
- "Archive completed" button (Active view only, enabled when completed items exist)
- "Pause fading" / "Resume fading" toggle next to it (Active view only)

### Item Display
- Checkbox on left
- Item text (editable)
- Creation date on right (in the Done view: the time the item was completed)
- Context menu: a ⋯ button appears on hover (hover-capable devices), and right-click opens the same menu (except on a link, where right-click shows the browser's native link menu; a plain click on a link opens it in a new tab). Entries: Mark [not] important, Mark [not] done, Mark done yesterday (only for items not yet done; same as Mark done, but records the done time as 6pm the previous day, so it appears under "Yesterday" in the Done view), Archive (enabled only for done items; the item stays done), Snooze › (submenu; not for done or already-snoozed items), Unsnooze (snoozed items only), Delete. Touch devices keep the swipe-to-reveal tray, which includes a snooze (moon) button that opens the Snooze submenu, or on snoozed items an unsnooze (sun) button.
- Drag handle on hover (Active view only)

### Done View Specifics
- Items grouped under day headers (Today, Yesterday, or "Jan 15" format)
- No strikethrough styling
- Checkboxes are disabled (read-only)
- No importance button
- No drag handles
- No new item input

## Keyboard Behavior

The application is designed to feel like editing a text file. All keyboard behaviors support this metaphor.

### Navigation
| Key | Behavior |
|-----|----------|
| ArrowUp | Move focus to previous item (with cursor) |
| ArrowDown | Move focus to next item (with cursor) |
| ArrowLeft (at start) | Move to end of previous item |
| ArrowRight (at end) | Move to start of next item |
| Cmd+ArrowUp | Jump to first item |
| Cmd+ArrowDown | Jump to last item |

### Editing
| Key | Behavior |
|-----|----------|
| Enter (at end) | Insert new item below, focus new item |
| Enter (at start) | Insert new item above, keep focus on current item |
| Enter (in middle) | Split item at cursor, focus second part |
| Enter (on empty item) | Convert to section header |
| Backspace (at start) | Merge with previous item, cursor at join point |
| Tab | Indent item (or demote section to level 2) |
| Shift+Tab | Unindent item (or promote section to level 1) |

### Reordering
| Key | Behavior |
|-----|----------|
| Cmd+Shift+ArrowUp | Move item/section up |
| Cmd+Shift+ArrowDown | Move item/section down |

Note: Sections move with all their children when reordered.

### Importance Shortcut
- Typing `!` in item text turns on the important flag
- Deleting the last `!` from item text turns off the important flag
- This is additive to the ! button (editing text with existing `!` doesn't re-trigger)

## Data Persistence

### Local Storage
- Primary storage in localStorage for offline-first experience
- Key: `decay-todos` (array of todo objects)
- Key: `decay-settings` (account settings projected from the event log, e.g. `fadePauses`)
- Key: `decay-todos-view-mode` (string: 'important', 'active', 'snoozed', 'faded', or 'done')
- Local data belongs to one account. Signing out pushes any unsynced edits (best effort, up to 5 seconds), then clears the account data (`decay-todos`, `decay-settings`, `decay-events`, `decay-event-cursor`, `decay-client-id`) and reloads. The owner's user id is kept in `decay-user-id`; if a different user signs in, the account data is cleared before sync starts. UI preferences (view mode) are kept
- Text auto-saves 300ms after typing stops (debounced)
- Also saves on blur as fallback

### Cross-Device Sync
- Syncs to Supabase
- CRDT-inspired conflict resolution with per-field timestamps
- Each field (text, important, completed, position, snoozedUntil, snoozeCount, etc.) has its own timestamp
- Conflicts resolved by Last-Write-Wins on a per-field basis
- Fractional indexing for ordering (allows insertions without reindexing)
- Realtime updates pushed to other connected devices
- Account settings (currently just fade pauses) sync through the same event log, as field changes on a reserved settings item id (`lib/settings.ts`)
- Sync status indicator: green "Synced" only while live updates are connected; grey "Reconnecting…" while the live connection is down (the app keeps catching up in the background and reconnects automatically); grey "Offline"; red "Sync error" on failures; blue "Reload to update" when the server no longer accepts changes from this version of the app (clicking it reloads; changes stay on the device and sync after the reload)
- If the server permanently rejects a change (e.g. text over the 32 KB limit), that change stays on this device but is set aside so later changes keep syncing. The indicator stays red with "N change(s) couldn't be saved to the server" until the next app load, which tries the set-aside changes again

## Test Mode

Adding `?test-mode=1` to the URL enables:
- Virtual time controls (+1 day button, reset button)
- Time offset persisted in `decay-todos-time-offset`
- Useful for testing decay/archive behavior

## Other Behaviors

- Paste strips formatting (plain text only)
- Empty items are allowed (not auto-deleted)
- Drag and drop for reordering (Active view only)
- Completed items in Active view show strikethrough
