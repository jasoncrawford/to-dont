# Dependency & Toolchain Refresh

## Goal

Bring the Node runtime, npm dependencies, GitHub Actions, and devcontainer up to date after several months of paused work, leave CI green, and clear the backlog of open Dependabot PRs. Done when: `main` runs Node 26 everywhere, `npm test` and the CI `test` check pass, no stale Dependabot PRs remain open, and `npm outdated` shows only deliberately deferred majors.

Related existing issues: #115 (update Node), #116 (Playwright hangs on Node 26).

## Approach / decisions

- **Target Node 26.** It is now LTS, Vercel supports it (GA, and the default for new projects), and the devcontainer base image is already on it. Node 20 is EOL and is no longer in Vercel's listed runtimes. Pin it in `.nvmrc`, `.github/workflows/test.yml`, and `package.json` `engines` (`26.x`) so Vercel picks it up deterministically. Check the Vercel project's Node setting too.
- **Node version vs. npm versions.** Node does not choose which dependency versions npm installs. It only matters because (a) newer majors raise their minimum Node (vite 8, recent vitest, etc.), (b) `@types/node` should match the runtime major, and (c) native/binary tooling such as Playwright's browser installer can break on a new Node (see #116).
- **Fix the CI gate first.** The `test` check currently fails on trivial Dependabot PRs (e.g. a `tar` patch bump), so nothing can merge. The `test` workflow only triggers on `pull_request`, so `main` itself is never exercised. Root cause is unknown (logs expired). Until `test` passes on a baseline branch, we can't distinguish real breakage from existing breakage.
- **Playwright before Node.** Playwright 1.57 hangs on Node 26 (#116). Upgrade Playwright to ^1.66 while still on Node 20, then move Node.
- **Lockfile conflicts.** Dependabot PRs all touch `package-lock.json`. Merge them one at a time, using `@dependabot rebase` between merges. Prefer doing the manual upgrade in a PR that supersedes the stale Dependabot PRs, then closing those.
- **No auto-merge on user-facing changes.** The Supabase client (sync path) and the Vite 8 build change affect user-facing behavior, so a human reviews and merges those PRs (and does UAT).
- **Supersession:** the Node/types PR supersedes Dependabot #90 (`@types/node` 25) — we want 26. The Vite PR supersedes #106 and #110.

## Data flow / ripple notes

- `.nvmrc`, `test.yml` `node-version`, `package.json` `engines`, Vercel project setting, devcontainer base image: all must agree on Node major.
- `actions/setup-node@v6`, `actions/checkout@v6`, `actions/upload-artifact@v7` run their own Node runtime on the runner; independent of the project's Node, but the workflow YAML has to stay valid.
- `dependabot-automerge.yml` uses `dependabot/fetch-metadata@v2`; bump to v3 (#101) must be verified not to break `update-type` outputs, or auto-merge silently stops.
- Vite 6 → 8 pulls in plugin-react 6 (requires Vite 8, drops Babel) and may need `vite-plugin-pwa` ≥ 1.3 / peer range checks. `vite.config.js` injects sync config via `define` and proxies `/api/*`; the PWA plugin generates the service worker. All must be re-verified in a production build, not just dev.
- Supabase client is on the critical path (sync + realtime); verify with the live-sync Playwright tests plus manual two-device check.

## Issue breakdown

Milestone: Dependency & toolchain refresh.

| # | Title | Depends on |
|---|-------|-----------|
| #117 | Diagnose and fix failing CI `test` check | — |
| #118 | Upgrade Playwright to ^1.66 (fixes #116) | #117 |
| #119 | Upgrade to Node 26 (`.nvmrc`, CI, engines, `@types/node`; fixes #115) | #117, #118 |
| #120 | Merge GitHub Actions bumps (#84, #85, #86, #94, #101) | #117, #119 |
| #121 | Merge security/patch bumps (#112, #114, #107, #100, #96, #109) and vitest (#91) | #117 |
| #122 | Upgrade `@supabase/supabase-js` (#88) with manual sync UAT | #119 |
| #123 | Upgrade Vite 6 → 8 with plugin-react 6 and vite-plugin-pwa (#106, #110) | #119, #121 |
| #124 | Update remaining in-range deps (React 19.3, `@types/react*`, `@vercel/node`, etc.) | #119, #121, #122, #123 |
| #125 | Evaluate deferred majors (TypeScript 7, env-cmd 11, vite-plugin-pwa 2) | #124 |
| #126 | Reduce Dependabot noise (monthly cadence, grouped minor/patch) | #124 |

Parallelism: after #117, #118 and #121 can run concurrently. After #119, #120 and #122 can run concurrently with each other. #123 needs #119 and #121. #124–#126 are the tail.

## Open questions

- What is actually failing in the `test` check? (#117 answers this; may force changes to the plan.)
- Is the Vercel project's Node setting overridden in the dashboard? (`engines` in `package.json` should win, but verify on a preview deploy.)
- ~~Whether to adopt TypeScript 7 now or defer (#125).~~ Deferred; see decisions below.

## Deferred-majors decisions (#125)

- **TypeScript 7 — deferred.** Root `tsconfig.json` type-checks cleanly under 7.1, but `api/tsconfig.json` uses `moduleResolution: node` (node10), which TS 7 removes (`TS5108`). Vercel compiles `api/` itself, so changing that config can't be verified without a preview deploy. There is also no type-check script or CI step, so upgrading gains nothing yet. Revisit by migrating `api/tsconfig.json` (and adding a `tsc --noEmit` step) in a dedicated change. Note `api/` already has 2 pre-existing type errors (handler return type vs `@vercel/node` `Handler`).
- **env-cmd 11 — upgraded.** Only used in `playwright.config.ts` (`env-cmd -f .env.test`); Playwright suite passes.
- **vite-plugin-pwa 2 — upgraded.** Peers on Vite 8 are satisfied; `workbox-build` and `workbox-window` are now peer deps, so they were added as devDependencies (`^7.4.1`). Production build generates the service worker and precache correctly.
- **@vercel/node 42 — upgraded.** Used only for `VercelRequest`/`VercelResponse` types; type-check output is unchanged (same 2 pre-existing errors). The Vercel runtime builder is separate.
- **vitest 5** is also available (not in this issue's scope); left on 4.x.
- The `sync-e2e-api` Playwright tests need a local Supabase and fail without one (same on main); not related to these upgrades.

## Dev-dependency security alerts (#160)

- `npm audit` reported 39 vulnerabilities, all dev-scope (`npm audit --omit=dev` is 0), nearly all transitive inside `vercel` / `@vercel/node` plus `workbox-build` -> `glob` -> `minimatch`. The newest `vercel` (69.5.1) and `@vercel/node` (42.0.0) still pull in vulnerable versions, so bumping alone does not clear them.
- Fixed with `overrides` in `package.json` (tar, undici, path-to-regexp, @fastify/busboy, ajv, semver, smol-toml, js-yaml, zod, minimatch, glob). `npm audit` now reports 0.
- Verified: `npm run build`, vitest, and the Playwright suite pass; `vercel dev` starts and serves `/api/*` with the overrides (tar 8, etc.). The `sync-e2e-api` test still needs a local Supabase (unchanged).
- Revisit the overrides when `vercel` / `@vercel/node` ship fixed ranges; remove any that become redundant.

## TypeScript 7 adoption (#159)

- `api/tsconfig.json` moved from `module: CommonJS` / `moduleResolution: node` (removed in TS 7) to `Node16`/`Node16`. The root `package.json` has no `"type"`, so files remain CommonJS. TS 7 also defaults `rootDir` to the tsconfig directory, so `rootDir: ".."` is set so the shared `../lib` sources are in scope.
- `withLogging`'s `Handler` type now returns `Promise<unknown>`, fixing the 2 pre-existing `api/` type errors.
- Added `npm run typecheck` (root + api `tsc --noEmit`) and a CI step in `test.yml`.
- `typescript` bumped to `^7.1.2`.

## Install-script allowlist (#166)

- Newer npm skips dependency install scripts unless listed in `allowScripts` and warns about unlisted ones. Recorded name-only `false` (deny) entries for both packages via `npm install-scripts deny esbuild fsevents`; `npm ci` no longer warns.
- **esbuild** (via `@vercel/node`, `vite`): the postinstall only validates/optimizes the binary; the native binary comes from `@esbuild/<platform>`. `npx esbuild --version` -> 0.27.0 and `npm run build` works without it.
- **fsevents** (optional macOS-only dep of vite/rollup): ships a prebuilt `fsevents.node` that loads without the script. Not installed on Linux (CI, devcontainer).
- If a future dependency adds an install script, decide explicitly with `npm install-scripts approve|deny <pkg>` rather than leaving the warning.
