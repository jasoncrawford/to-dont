# Development Practices

## Technology Stack

- **Frontend**: React 19 with TypeScript, built with Vite
- **State**: `useSyncExternalStore` over localStorage (event-sourced)
- **Storage**: Browser localStorage + Supabase sync
- **Backend**: Vercel serverless functions (TypeScript)
- **Database**: Supabase (PostgreSQL) with event sourcing
- **Testing**: Playwright (end-to-end browser tests)

## Project Structure

```
to-dont/
├── index.html              # Shell HTML with <div id="root">
├── styles.css              # All styling
├── vite.config.mjs         # Vite config (React, PWA, static assets, API proxy)
├── .env.example            # Required env vars template
├── src/
│   ├── main.tsx            # Entry point, renders <App />
│   ├── App.tsx             # Top-level layout and view routing
│   ├── store.ts            # useSyncExternalStore wrappers (todos, view mode, sync status)
│   ├── types.ts            # TodoItem type, ViewMode, window globals
│   ├── utils.ts            # Pure functions (fade, dates, positioning)
│   ├── compat.ts           # Exposes globals on window for legacy script compat
│   ├── lib/
│   │   ├── event-log.js    # Event sourcing: local events → projected state
│   │   ├── snooze.ts       # Snooze presets, isSnoozed, clock start (fade/importance reset)
│   │   ├── fade-pause.ts   # Pause/resume fading; clock start adjusted for paused time
│   │   ├── sync.js         # Sync layer: push/pull events via Supabase
│   │   └── fractional-index.js  # Fractional indexing for ordering
│   ├── components/
│   │   ├── TodoItem.tsx    # Checkbox, contenteditable text, actions, drag handle
│   │   ├── ContextMenu.tsx # Item and section action menu (⋯ button / right-click) with submenus, portal-rendered
│   │   ├── LinkEditor.tsx  # Cmd+K URL popup, portal-rendered (escapes item fade opacity)
│   │   ├── SnoozePicker.tsx # "Pick a date…" calendar popover for snooze
│   │   ├── SectionItem.tsx # Section headers with levels
│   │   ├── TodoList.tsx    # Important/Active/Snoozed/Faded/Done views
│   │   ├── NewItemInput.tsx
│   │   ├── ArchiveSection.tsx
│   │   ├── ViewToggle.tsx  # View tabs + sync status
│   │   ├── SyncStatus.tsx  # Colored dot + label indicator
│   │   └── TestModePanel.tsx
│   └── hooks/
│       ├── useContentEditable.ts  # Blur save, paste, exclamation tracking
│       ├── useDragAndDrop.ts      # Mouse/touch reordering (sections and parent todos drag as blocks)
│       ├── useFocusManager.ts     # Post-render focus via ref
│       ├── useKeyboardNav.ts      # Shared arrow/cmd key handlers
│       └── useTodoActions.ts      # All mutation functions via EventLog
├── api/                    # Vercel serverless functions
│   ├── events/             # Push/pull/delete events
│   └── state/              # Server-side state projection
├── lib/                    # Shared backend utilities
│   ├── auth.ts             # JWT auth + admin bearer token (tests only)
│   ├── client-version.ts   # Client version gate for pushes (shared with src/lib/sync.js)
│   └── supabase.ts         # Database client
├── tests/                  # Playwright tests
├── migrations/             # Database migrations
├── schema.sql              # Database schema (events table)
├── PRODUCT_SPEC.md         # Product specification
├── PRACTICES.md            # This file
└── CLAUDE.md               # Context for AI sessions
```

## Testing

### Philosophy
- Maintain comprehensive test coverage
- Tests verify user-visible behavior, not implementation details
- Add tests for new features
- Run tests before committing

### Running Tests
```bash
npm test
```

### Test Categories
- **Core**: CRUD, completion, deletion, importance
- **Decay**: Fading, opacity, importance escalation
- **Done view**: Display, grouping, restrictions
- **Keyboard**: Navigation, editing, reordering
- **Sections**: Creation, levels, grouping
- **Sync status**: State machine, UI indicator, transitions
- **Sync**: Local integration, E2E cross-browser sync

### Sync Test Environment
The sync e2e projects (`sync-e2e-api`, `sync-e2e`) need local Supabase running with migrations applied:

```bash
npx supabase start
npx supabase db push
```

Playwright starts `vercel dev` itself. A `sync-setup` project (`tests/sync-services.setup.ts`) runs first and checks that Supabase is reachable and that `GET /api/state` and `GET /api/events` on the test API succeed, retrying for up to 3 minutes. `vercel dev` compiles each function on its first request, which can take a minute on a loaded machine, so a single attempt may run up to 90s; the check also warms the functions up for the tests. If not, it fails once with the cause (e.g. "Local Supabase is not running") and the sync projects don't run, instead of every sync test failing on its own.

All checkouts on a machine share the one local Supabase (and its `test` schema), so concurrent runs keep their data apart by user (#217). Each run gets an id (`SYNC_TEST_RUN_ID`, generated in `playwright.config.ts`) and the sync tests sign in as users named after it (`sync-run-<id>-<role>@to-dont.local`, created by `ensureRunUser` in `tests/sync-test-users.ts`). They read the API with those users' tokens and clear only those users' events (`clearUserEvents`, via Supabase REST with the service key), so several runs can be in the sync projects at once. Use `ensureRunUser` for any new sync test user; tests that check cross-user isolation take a second role (e.g. `'b'`). Don't add anything that reads or clears every user's data: the API has no bulk delete, and the admin bearer token sees all runs' events. The `sync-teardown` project deletes the run's users and their events, plus any `sync-run-*` users more than 6 hours old, which a killed run left behind. Runs on code from before #217 still clear every user's events (their own `vercel dev` still has the old admin `DELETE /api/events`), so a checkout on an older main can make your sync tests fail with items missing from the database until it is rebased. Those older runs also wait on the lock file `to-dont-sync-e2e.lock` in the OS temp dir, which current runs no longer take.

#### If `npx supabase start` fails on an existing local database

`supabase start` reuses the project's Docker volume (`supabase_db_to-dont`) when one exists; that's what "Starting database from backup..." means. It isn't restoring a dump file. A volume created by an older Supabase CLI (before the CLI was pinned in `devDependencies` in 2026-12) can stop the current CLI from starting, e.g.:

```
must be owner of extension pg_net
```

The CLI's start-up step for an existing volume runs `drop extension if exists pg_net` as the `postgres` role whenever database webhooks are off (as they are here). That fails on some old volumes (#194). Starting the old volume with the CLI that created it won't help either, because the old global CLI rejects the current `config.toml`.

The local database only holds test data, so recreate it:

```bash
npx supabase stop --no-backup   # deletes this project's local volumes, including all local data
npx supabase start              # fresh volume; applies supabase/migrations
```

`--no-backup` only removes this project's volumes (named `..._to-dont`), not those of other local Supabase projects. The sync tests create the users and data they need, so nothing else needs restoring.

The same recovery applies to the CLI's own "The local database was initialized by Postgres N" error after a `major_version` change.

`vercel dev`'s output (request lines, function errors) is written to `$VERCEL_DEV_LOG`: `/tmp/vercel-dev.log` in CI, uploaded with the `test-results` artifact when the job fails, and a per-run file in the OS temp dir locally. The preflight quotes its tail when the API is unhealthy.

### Test Server Ports
Playwright starts four web servers. Their ports come from env vars. A port whose var is unset gets a free port picked at startup, so concurrent `npm test` runs in separate checkouts don't collide:

| Env var | Server |
|---------|--------|
| `TEST_APP_PORT` | Vite dev server for the main e2e tests (`chromium` project) |
| `TEST_API_PORT` | `vercel dev`, the API for the sync projects |
| `TEST_PREVIEW_PORT` | `vite preview` of the production build (`security-headers` project) |
| `TEST_SYNC_UI_PORT` | Vite dev server for `sync-e2e`, proxying `/api` to `vercel dev` (`API_PROXY_TARGET`) |

Set one to pin that server's port, e.g. to keep it stable while debugging (`TEST_APP_PORT=8173 npx playwright test --headed`). `playwright.config.ts` assigns the ports once (`assignTestPorts` in `tests/test-ports.ts`) and writes them to `process.env`, where workers inherit them. Don't hardcode ports in tests: use a relative URL (resolved against the project's `baseURL`, as `APP_URL` in `tests/helpers.ts` does) or `testServerUrl('api')`. `tests/unit/test-ports.test.ts` fails if a test file contains `localhost:<port>`.

### Tests on a Loaded Machine
Several checkouts can run `npm test` at once, so tests must not assume the machine is fast (#218):

- **No fixed sleeps before an assertion.** Instead of `waitForTimeout(400)` then reading state once, use an auto-retrying assertion: `await expect(locator).toHaveText(...)`, or `await expect.poll(() => getStoredText(page)).toContain(...)` for localStorage. Poll for a positive result first; a negative check like `not.toContain('<a')` can pass before the change it tests has happened.
- **Remaining `waitForTimeout` calls are deliberate.** They are steps inside a touch gesture, or *negative waits* that give something time to (wrongly) happen before checking it didn't. Mark a new negative wait with a `// Deliberate negative wait: ...` comment so it isn't mistaken for a sleep to replace (#222).
- **Timers in the app (`setTimeout` delays, fades): use a fake clock.** `page.clock.install()` before the page loads, pause it, then advance it explicitly, as `tests/sync-status.spec.ts` does. The assertion then doesn't depend on how long real time took.
- **Web servers** get 3 minutes to start (`WEB_SERVER_TIMEOUT_MS` in `playwright.config.ts`).
- **Workers:** Playwright uses half the cores locally by default, so several concurrent runs can overcommit the machine. Cap it with `TEST_WORKERS`, e.g. `TEST_WORKERS=2 npm test`. CI uses 4.

### Test Mode
Tests run with `?test-mode=1` which enables virtual time manipulation for testing decay without waiting 14 days.

## Development Workflow

1. **Understand the change** - Read relevant code first
2. **Make the change** - Keep changes focused
3. **Test manually** - `npm run dev` and open localhost:3000
4. **Run automated tests** - `npm test`
5. **Commit** - Clear message explaining what and why

### Running Locally
```bash
# Frontend only (no API server)
npm run dev

# Full stack (two terminals)
npm run dev        # Vite dev server on :3000
npm run dev:api    # Vercel dev on :3001 (proxied via Vite)

# Build for production
npm run build
```

`vercel dev` must be linked to the existing `to-dont` Vercel project. The e2e tests get this from `VERCEL_ORG_ID`/`VERCEL_PROJECT_ID` in `.env.test`; for `npm run dev:api`, run `vercel link` once (or export the same two variables). Don't pass `--yes`: in an unlinked checkout it auto-creates a Vercel project named after the directory, which gets Git-connected and adds a second preview deployment to every PR, blocking merges on the required `to-dont` Preview check.

Local Supabase (`npx supabase start`) uses its own port block, 544xx (API on `127.0.0.1:54421`, DB on 54422, Studio on 54423), not the CLI default 543xx, so it can run alongside other local Supabase projects. If you change a port in `supabase/config.toml`, update `SUPABASE_URL` in `.env`, `.env.test`, `.env.example` and the fallback in `tests/sync-e2e.spec.ts`; `tests/unit/supabase-ports.test.ts` checks that these match. Playwright loads `.env.test` over any inherited environment variables, so a `SUPABASE_URL` exported for another project doesn't redirect the tests.

Accounts are invite-only: `supabase/config.toml` disables self-service signup (`[auth] enable_signup = false`), requires passwords of 12+ characters with letters and digits, and the login screen has no sign-up option. Create users in the Supabase dashboard (Authentication > Users > Add user) or with the admin API, as `ensureTestUser` in `tests/sync-e2e.spec.ts` does. Keep `[auth.email] enabled = true`: the deprecated `[auth.email] enable_signup = false` turns off email sign-in as well as signup. SMS signup is closed with `[auth.sms] enabled = false` (the phone provider is off); don't use `[auth.sms] enable_signup`, which is deprecated and removed in Supabase CLI v4. `config.toml` is the record of the production auth settings, but nothing deploys it automatically; after changing `[auth]`, update the production project to match in the dashboard (Authentication > Sign In / Providers and Policies). Don't run `npx supabase config push` against production as-is: it uploads the whole file, including the local `site_url` and redirect URLs. `tests/unit/auth-config.test.ts` guards these settings. Local Supabase reads `config.toml` only at startup, so run `npx supabase stop && npx supabase start` after editing it.

Security headers (Content-Security-Policy, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`) are set for every path in the `headers` block of `vercel.json`. The CSP allows only same-origin scripts, styles and connections plus the production Supabase project (https and wss), so:
- No inline `<script>`/`<style>` elements, `style="..."` attributes in markup, `eval`, or third-party scripts, fonts or CDNs. Setting styles from JS (`el.style.x = ...`, React's `style` prop) is fine.
- If the app needs a new external origin, or the production Supabase project changes, update the CSP in `vercel.json`.
- `vercel dev` applies these headers to every response (it ignores `has`/`missing` conditions), which breaks Vite's dev scripts and the local Supabase. So load the app from the Vite dev server (`npm run dev`), which proxies `/api` to `vercel dev`, not from `vercel dev` directly. The sync e2e tests do the same: the app comes from a Vite dev server, which proxies `/api` to `vercel dev` (`API_PROXY_TARGET`); see "Test Server Ports".
- Violations are reported to `POST /api/csp-report` (`report-uri` for Firefox/Safari; `report-to csp` plus the `Reporting-Endpoints` header for Chrome), which logs one `CSP violation {...}` line per report to the Vercel function logs. Search the logs for `CSP violation` after changing the policy or the Supabase project. The endpoint is unauthenticated, caps bodies at 64 KB and 20 reports, and logs only a few truncated fields (`lib/csp-report.ts`). It uses the Web-standard `export function POST(request)` signature because the `(req, res)` helpers discard `application/csp-report` and `application/reports+json` bodies. Chrome delivers reports about a minute after the violation.
- `tests/security-headers.spec.ts` builds the app and serves it with `vite preview`, which reads the headers from `vercel.json`, then fails on any CSP violation. Extend it when adding features that might load new resources. `tests/unit/security-headers.test.ts` guards the policy itself.

Environment variables are read from `.env` (tracked) and `.env.local` (gitignored overrides). Sync config is injected at build time via Vite `define` and read by `compat.ts`.

`SYNC_BEARER_TOKEN` is an admin token that bypasses per-user scoping (reads all users' events, writes as any user). It exists for the e2e tests and is deliberately not committed: `playwright.config.ts` generates a random one per run. `lib/auth.ts` refuses it when `VERCEL_ENV=production` and ignores it unless it is at least 32 characters. To call the API by hand in dev, export a token of your own (e.g. `SYNC_BEARER_TOKEN=$(openssl rand -hex 32) npm run dev:api`); the e2e tests use an exported token instead of generating one.

## Sync Architecture

### Event Sourcing
All mutations emit events (`item_created`, `field_changed`, `item_deleted`) via EventLog. The projected state in `decay-todos` is derived from the event log in `decay-events`.

### Sync Flow
1. Client emits events locally via EventLog
2. Sync layer pushes unpushed events to `/api/events`, in batches of at most 500, with an `X-Client-Version` header (see "Auto-Fade and Stale Devices")
3. Server assigns sequence numbers, stores in `events` table
4. Client pulls remote events since last cursor
5. Realtime subscription provides instant notification of remote changes

### Event Validation
`POST /api/events` validates every event (`lib/event-validation.ts`) and returns 400 for a malformed body: at most 500 events per request, UUID `id`/`itemId`, a known `type`, a `field` from the allow-list of fields `projectState` handles (`lib/project-state.ts`), an integer `timestamp`, and a `value` of at most 32 KB of JSON. **When adding a new item field, add it to `FIELDS` in `lib/event-validation.ts`**, or the server will reject its events. Account settings are events on `SETTINGS_ITEM_ID` (`lib/settings.ts`); the server accepts only field changes to `SETTINGS_FIELDS` there, with a value-shape check per field, so a new setting needs both. `projectState` ignores the settings item (no `item_created` is ever emitted for it), and log compaction keeps the latest synced event per setting. When a single event is invalid, the 400 body includes its `index`; the sync client quarantines that event (`rejected` on the local event, never pushed again until the next app load) and pushes the rest of the batch. A 400 without `index` is treated as a transient failure and retried. `PUSH_BATCH_SIZE` in `src/lib/sync.js` must not exceed the server's per-request maximum.

### Auto-Fade and Stale Devices
Auto-archiving (`archiveOldItems` in `src/hooks/useTodoActions.ts`) is the one destructive thing the app does on its own, and its result syncs to every device, so it only runs on current code and state (#226):

- **Stale state.** It runs only when `ToDoSync.isCaughtUp()` (`src/lib/sync.js`): a pull has succeeded since the device last may have missed remote events (page load, page hidden, offline, realtime down, sync off), and no remote events are queued. Devices that don't sync (sync not configured, or test mode with sync off) are always caught up. When a sync makes the device caught up, it re-renders so the archive pass runs.
- **Stale code.** Pushes carry `X-Client-Version` (`CLIENT_VERSION` in `lib/client-version.ts`), and `POST /api/events` returns 426 for clients older than `MIN_CLIENT_VERSION`, including clients from before the gate, which send no version. The client keeps its events but doesn't retry (retrying can't succeed until the code changes): the sync status shows a blue **Reload to update**, and clicking it reloads (#228). Later triggers (edits, the tab becoming visible) try the push again, and the next successful sync clears the state. An installed PWA reloads on its own once its new service worker activates. On load, `event-log.js` drops unpushed auto-fades (`archived: true` on an uncompleted todo) before anything can push them, since auto-fading is derived and the archive pass redoes it with current rules. **When changing the fading rules, or anything else that makes older clients' writes wrong, bump `CLIENT_VERSION` and `MIN_CLIENT_VERSION` together.** Every older client then stops writing until it updates.

### Realtime Health
The realtime channel can die silently — e.g. the server closes it when the access token expires while token refresh is failing offline, and the Supabase client does not resubscribe a server-closed channel. So:
- Whenever the channel (re)reaches `SUBSCRIBED`, the client pulls to catch up on events missed while it was down
- While the channel is down, a recovery timer (every 30s) pulls via HTTP and resubscribes on a fresh channel
- Going online or the tab becoming visible also triggers a pull (and a resubscribe if realtime is down)
- The status indicator shows **Synced** only while the realtime channel is subscribed; otherwise it shows **Reconnecting…**, even if the last HTTP pull succeeded

### Conflict Resolution
Uses Last-Write-Wins (LWW) with per-field timestamps. Each field (`text`, `important`, `completed`, `position`, etc.) has its own `*UpdatedAt` timestamp. Events are applied in timestamp order; later timestamps win.

### Ordering
Uses fractional indexing for position:
- Positions are strings like "a", "n", "z" that sort lexicographically
- Inserting between "a" and "b" creates "an" (midpoint)
- Allows unlimited insertions without reindexing existing items
- Positions are scoped to a parent: an item's `position` only orders it among siblings with the same `parentId`. Changing an item's `parentId` without also assigning a position in the new parent's sibling space puts it in an arbitrary place. When a change alters the hierarchy (e.g. deleting a section header), compute the intended flat visual order and use `syncHierarchyFromLinearOrder` (`src/utils.ts`) to derive the `parentId` and `position` changes from it

## Code Patterns

### Mutations (Frontend)
```typescript
// All mutations go through EventLog
window.EventLog.emitFieldChanged(itemId, 'text', newText, now);
notifyStateChange(); // Triggers React re-render via useSyncExternalStore
```

### View-Specific Behavior
```typescript
if (viewMode === 'done') {
  // Done view specific behavior
}
```

### Parsing Item HTML
Item text is untrusted (it can arrive via sync). Never assign it to `innerHTML` of an element created with `document.createElement`: the browser acts on the markup immediately (e.g. `<img onerror>` fires even if the element is never attached). Use the helpers in `src/lib/sanitize.ts` (`sanitizeHTML`, `plainTextOfHTML`, `textLengthOfHTML`), which parse in an inert `<template>`. Only sanitized output may be written to a live element's `innerHTML`.

## Known Limitations

- No keyboard shortcuts help in UI
- Single-user (no collaboration features)

## CI toolchain pins

`.github/workflows/test.yml` pins the runner (`ubuntu-26.04`) rather than using `latest`. Unpinned versions broke every PR in 2026-12 (Supabase CLI 3.x rejected the old `[inbucket]` config section, now `[local_smtp]`; `ubuntu-latest` moved to 26.04, which Playwright 1.57 did not support; 1.66+ does). The Vercel and Supabase CLIs are `devDependencies` (versions controlled by the lockfile, bumped by Dependabot) and are run via `npx vercel` / `npx supabase`, so local and CI versions match; don't rely on a global install (an old global Supabase CLI rejects `[local_smtp]`). Bump pins deliberately, together with any config or Playwright upgrade they require. E2E tests need a valid `VERCEL_TOKEN` in both the Actions and Dependabot secrets. The Vercel CLI reads it from the environment; never pass it as `--token`, where it shows up in the process list.

## Dependabot cadence

`.github/dependabot.yml` runs weekly (npm and GitHub Actions). To keep the PR count down, the `vite`, `react`, `supabase` and `types` groups are kept; all other minor/patch npm updates arrive in one `minor-and-patch` PR, and minor/patch Action bumps in one `actions` PR. Major versions are deliberately not ignored: we want to know when they're available. They arrive as separate PRs (or inside their package group); review them on their own schedule and close or leave open any that aren't worth adopting yet.

## CI hardening

Every Dependabot update runs dev tooling in CI with `VERCEL_TOKEN` in reach, so CI is set up to limit what a compromised release can do (issue #188). `tests/unit/ci-hardening.test.ts` enforces these:

- **Actions are pinned to commit SHAs**, with the version in a trailing comment (`uses: actions/checkout@<sha> # v7.0.1`). Dependabot updates both. Pin new actions the same way.
- **Every workflow declares `permissions:`**; `test.yml` gets `contents: read` only.
- **Dependabot waits 7 days** (`cooldown`) before proposing a new release, so a malicious version is likely yanked first. Security updates are not delayed.
- **Auto-merge is narrow**: the PR must be opened by `dependabot[bot]` (checked via the PR author, not `github.actor`), and every updated dependency must be a minor/patch bump of a direct dev dependency or a GitHub Action, with no maintainer changes. Everything else, including production and transitive dependencies, needs a human merge.
- `main` requires the `test` check to pass before merge.
