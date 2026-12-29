# Claude Session Context

This file contains context for AI assistant sessions working on this project.

## Project Summary

To-Don't is a minimalist todo app where items fade away over 14 days. The core idea is that undone tasks either get done or become irrelevant - the app handles this naturally through visual decay and auto-archiving.

## Key Design Principles

1. **Text-file feeling**: The app should feel like editing a plain text file. Keyboard navigation, Enter/Backspace behavior, and cursor movement all follow text editor conventions.

2. **Lightweight interaction**: Features like typing `!` to mark important reduce friction. No modals or confirmations.

3. **Visual feedback over UI chrome**: Fading opacity, escalating importance colors, and strikethrough communicate state without buttons.

## Architecture

### Frontend
- **React 19 SPA** - ES module entry point (`src/main.tsx`), components in `src/components/`
- **All scripts are ES modules** - `src/lib/fractional-index.js`, `src/lib/event-log.js`, `src/lib/sync.js` imported in `main.tsx`
- **State via `useSyncExternalStore`** - React reads from localStorage via `loadTodos()`, notified via `window.render()` / `notifyStateChange()`
- **Uncontrolled contenteditable** - Text set via `useLayoutEffect` ref, never as React children. Preserves cursor/focus during re-renders
- **Vite dev server** with `@vitejs/plugin-react` - Serves frontend, injects sync config via `define`, proxies `/api/*` to Vercel dev
- **Supabase client** imported from npm (`@supabase/supabase-js`), no CDN script tag

### Data & Sync
- **localStorage** for immediate persistence
- **Supabase** for cross-device sync
- **CRDT-inspired sync** with per-field Last-Write-Wins timestamps
- **Fractional indexing** for conflict-free ordering
- Realtime updates via Supabase subscriptions
- **Per-account local data**: localStorage account data belongs to the user in `decay-user-id`. Sign-out (`signOut()` in `src/store.ts`) flushes, clears it and reloads; signing in as a different user clears it before sync is enabled (`src/lib/account-data.ts`). Any new localStorage key holding account data must be added to `ACCOUNT_DATA_KEYS` there, or it will leak to the next user
- **Invite-only accounts**: signup is disabled in `supabase/config.toml` and the login screen only signs in; users are created by an admin (see PRACTICES.md)

### API (Vercel serverless)
- `api/events/` - Event push/pull endpoint
- `api/state/` - Materialized state endpoint
- `lib/` - Shared utilities (auth, Supabase client, fractional indexing)
- **Event validation**: `POST /api/events` rejects malformed events with 400 (`lib/event-validation.ts`). A new item field must be added to its `FIELDS` allow-list; see PRACTICES.md. The 400 names the rejected event's `index`; the client quarantines it (`markEventRejected` in `src/lib/event-log.js`) so later events still sync, and retries it on the next app load
- **Security headers** (CSP etc.) live in `vercel.json`. No inline scripts/styles or third-party origins; see PRACTICES.md
- **Client version gate**: pushes send `X-Client-Version`; `POST /api/events` returns 426 below `MIN_CLIENT_VERSION` (`lib/client-version.ts`), so out-of-date code (e.g. a PWA starting from its cached bundle) can't write. The client doesn't retry a 426; it shows "Reload to update" in the sync status. Bump both constants when changing fading rules; see PRACTICES.md, "Auto-Fade and Stale Devices"
- `api/csp-report/` - Logs CSP violation reports (no auth) to the Vercel function logs

### Testing
- **Playwright** for end-to-end browser tests
- Tests cover both offline behavior and live sync scenarios
- Sync tests need local Supabase (`npx supabase start`); a `sync-setup` preflight fails with a clear message if it or the `vercel dev` test API is down. See PRACTICES.md, "Sync Test Environment"
- **Test server ports** come from `TEST_*_PORT` env vars, or free ports are picked, so parallel runs in separate checkouts don't collide. Tests use relative URLs or `testServerUrl()` (`tests/test-ports.ts`), never hardcoded ports. See PRACTICES.md, "Test Server Ports"
- **Sync test users are per run**: all checkouts share local Supabase, so sync tests use users from `ensureRunUser()` (`tests/sync-test-users.ts`) and clear only those users' events. Never clear or assert on every user's data. See PRACTICES.md, "Sync Test Environment"
- **Load-tolerant tests**: no fixed sleeps before assertions (poll with `expect`/`expect.poll`); app timers are tested with `page.clock`; any remaining `waitForTimeout` is a gesture step or a commented "deliberate negative wait". `TEST_WORKERS` caps local Playwright workers when several runs share a machine. See PRACTICES.md, "Tests on a Loaded Machine"
- **All tests must pass with zero skipped.** If any test is failing or skipped, investigate and fix it — don't leave broken or disabled tests behind. Run `npm test` to verify before finishing work.

## Key Concepts

### Items
- **Todos**: Regular items with checkbox, text, optional importance
- **Sections**: Headers that group items (level 1 or 2)
- Both use the same data structure, differentiated by `type` field

### CRDT Fields
Each item tracks per-field timestamps for conflict resolution:
- `textUpdatedAt`, `importantUpdatedAt`, `completedUpdatedAt`, `positionUpdatedAt`, `snoozedUntilUpdatedAt`, `snoozeCountUpdatedAt`, etc.
- Sync merges by taking the newer value for each field independently
- `completedAt` normally comes from the `completed` event's timestamp. A `completedAt` field_changed event (emitted in the same batch as `completed: true`, e.g. by "Mark done yesterday") overrides it; it has no timestamp of its own and is ignored if a newer `completed` change exists

### Snooze
- `snoozedUntil` (timestamp) hides an item until that time; `isSnoozed(item, now)` in `src/lib/snooze.ts` is derived, so no event fires when an item wakes
- Fade/importance use `getClockStart(item)` = max(`createdAt`, `snoozedUntil`), so a returning item's clock restarts while `createdAt` is preserved. Unsnooze sets `snoozedUntil` to now
- Code that walks the flat list for neighbors (Backspace merge, move up/down) must skip items hidden from Active (archived or snoozed)

### Pause Fading
- Account-wide `fadePauses` setting (list of `{start, end}`; `end: null` while paused), toggled by the button next to "Archive completed"
- Settings live in the event log as field changes on the reserved `SETTINGS_ITEM_ID` (`lib/settings.ts`), so they sync, work offline and merge LWW like items. Materialized to `decay-settings`, read via `loadSettings()` in `src/store.ts`
- Auto-archiving runs only when `ToDoSync.isCaughtUp()` (a pull has succeeded since the device may last have missed events), so a stale device never fades based on old settings; offline, archiving waits. Unpushed auto-fades are dropped on load and redone
- Anything that measures an item's age for fading, escalation or auto-archive must use `getFadeClockStart(getClockStart(item), now, fadePauses)` (`src/lib/fade-pause.ts`), which excludes paused time

### Views
- **Important**: Important items (with their section headers)
- **Active**: Working items, user-defined order, drag-and-drop enabled
- **Snoozed**: Snoozed items, soonest return first
- **Faded**: Auto-archived items that were never completed
- **Done**: Completed items grouped by date, read-only

## Running the App

```bash
# Start Vite dev server (frontend only)
npm run dev

# Start Vite + API server (full stack)
npm run dev        # Terminal 1: Vite on :3000
npm run dev:api    # Terminal 2: Vercel dev on :3001 (proxied via Vite)

# Build for production
npm run build

# Run tests
npm test

# Type-check root + api (also runs in CI)
npm run typecheck
```

## Files to Read First

1. `PRODUCT_SPEC.md` - Full product specification
2. `PRACTICES.md` - Development workflow and patterns
3. `src/App.tsx` - React app shell, state management, component composition
4. `src/hooks/useTodoActions.ts` - All mutation functions (add, delete, toggle, merge, split, reorder, etc.)
5. `src/lib/sync.js` - Sync layer implementation
6. `src/lib/event-log.js` - Event sourcing layer
