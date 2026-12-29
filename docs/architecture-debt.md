---
kind: living
status: current
---

# Architecture debt ledger

Persistent record of architecture-debt audit findings for revalidation across runs.
Maintained per `.agents/skills/audit-architecture-debt/references/debt-ledger.md`.

| Field                    | Value                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------ |
| **First audit**          | 2026-08-11 @ `eb9becbee1f9c77d914fa6d113fa6084dba587b5` (`main`)                                       |
| **Last full audit**      | 2026-12-29 @ `8e2b798b1` (`main`)                                                                      |
| **Targeted review base** | 2026-08-24 @ `87b613a` ([issue caxri#165](https://github.com/tjx666/caxri/issues/165))                 |
| **Full-audit scope**     | Every prior OPEN entry plus all dimensions over the complete tracked tree at `8e2b798b1`               |
| **Maintenance**          | Revalidate after ownership/path refactors and at least quarterly; refresh semantic evidence, not paths |

Targeted maintenance corrects affected evidence and records reviewed tradeoffs; it does not move
the full-audit watermark or imply a repository-wide debt sweep. Quarterly or ownership-refactor
revalidation may inspect workflow clauses, contract tests, and guard scripts for current owners,
consumers, and trigger evidence. Record “checked, no change” when appropriate; absence of failures
alone does not prove a guard is stale, and a separate reverse-knip job or ceremony requires a
concrete failure mode.

Statuses: `OPEN` · `RESOLVED` · `STALE`. Effort: S / M / L per the audit report format.
Category labels match the audit skill: Confirmed defect, Architecture debt, Contract drift,
Coverage or observability gap, Modernization opportunity, Intentional tradeoff.

---

## OPEN

Full audit 2026-10-21 @ `d0e5f01fc` revalidated every prior entry. The fix batch in [PR caxri#2264](https://github.com/tjx666/caxri/pull/2264)
resolved most of them, and the fix batch of [issue caxri#2332](https://github.com/tjx666/caxri/issues/2332) resolved the later audit's findings; the entries below keep the part that still needs a product decision or its own design.
Full audit 2026-10-26 @ `c23b63b9d` revalidated all seven as still present; its new findings were fixed by the batch of [issue caxri#2601](https://github.com/tjx666/caxri/issues/2601).
Full audit 2026-10-31 @ `b1226a6dc` found `AD-persist-delegation-collected-answers` resolved; the owner closed the issues behind three other entries as not planned on 2026-10-29, so they moved to the intentional tradeoffs table. The batch of [issue caxri#3176](https://github.com/tjx666/caxri/issues/3176) fixed that audit's new findings and the two remaining entries.

Full audit 2026-11-01 @ `39856632e` found no prior OPEN entry; the batch of [issue caxri#3405](https://github.com/tjx666/caxri/issues/3405) fixed twelve new findings, and its one entry needing measurement was resolved by [issue caxri#3409](https://github.com/tjx666/caxri/issues/3409).

Full audit 2026-11-05 @ `e1aae87d2` found no prior OPEN entry; the batch of [issue caxri#3659](https://github.com/tjx666/caxri/issues/3659) fixed four new findings; a fifth turned out to be an intentional tradeoff with a misleading JSDoc (`IT-ssh-offline-host-records`), [issue caxri#3658](https://github.com/tjx666/caxri/issues/3658) added the tree-wide flat-family guard, and [issue caxri#3657](https://github.com/tjx666/caxri/issues/3657) made the SSH composed refresh's cost measurable. No entry remains open.

Full audit 2026-11-06 @ `71661dad1` found no prior OPEN entry; the batch of [issue caxri#3702](https://github.com/tjx666/caxri/issues/3702) fixed its thirteen confirmed findings and one coverage gap. The updater poll candidate was a false positive: it runs only in packaged builds and backs off on rate limits.

Full audit 2026-11-08 @ `d2b1d1f4d` found no prior OPEN entry; the batch of [issue caxri#3862](https://github.com/tjx666/caxri/issues/3862) fixed its seven confirmed findings. The Mobile Session row's icon-only status was rechecked and stays an intentional design choice.

Full audit 2026-11-18 @ `d535e2a29` found no prior OPEN entry; the batch of [issue caxri#4024](https://github.com/tjx666/caxri/issues/4024) fixed its ten findings. The "unused build-freshness module" candidate was a false positive (a promo-images skill script imports it), the Git manual-controls exceptions were a documentation gap closed by a `DESIGN.md` cross-link, and provider literal branches stay `IT-provider-literal-comparisons`. Splitting Mobile `features/agent-chat` and moving Server composition glue into its own directory are tracked by [issue caxri#4029](https://github.com/tjx666/caxri/issues/4029) and [issue caxri#4030](https://github.com/tjx666/caxri/issues/4030); loading remote held messages at window start is [issue caxri#4031](https://github.com/tjx666/caxri/issues/4031); the density guard now holds both at their current counts.

Full audit 2026-11-24 @ `2e20304a2` found no prior OPEN entry; the batch of [issue caxri#4166](https://github.com/tjx666/caxri/issues/4166) fixed its confirmed findings and gaps below. The HTML preview's open network and grant-wide reads are recorded as `IT-html-preview-open-network`. Two candidates need measurement before a fix and are tracked instead of listed: the Mobile home's per-page dashboard recomputation ([issue caxri#4167](https://github.com/tjx666/caxri/issues/4167)) and the synchronous Antigravity conversation copy ([issue caxri#4168](https://github.com/tjx666/caxri/issues/4168)). The Mobile bottom sheet's focus return needs a device run and stays an open hypothesis.

Full audit 2026-11-29 @ `f51adedd7` found no prior OPEN entry; the batch of [issue caxri#4212](https://github.com/tjx666/caxri/issues/4212) fixed its three confirmed defects and three gaps below. Hook bridge provider literals stay `IT-provider-literal-comparisons`; Mobile watch counts reset when a Terminal is forgotten is not debt, because Terminal ids are never reused. Unprobed this run: the Main dispatch table against the IPC schema per method, the CSP definition, Mobile private JSON stores, Terminal Host buffer caps, Renderer store races on Session switch, and the egress-scan roots excluding `apps/cli`, `apps/relay`, and `extensions`.

Full audit 2026-12-07 @ `70bc71ca2` found no prior OPEN entry; the batch of [issue caxri#4278](https://github.com/tjx666/caxri/issues/4278) fixed its four findings and four gaps below. The Renderer's grant-free `project.add` is recorded as `IT-renderer-project-add`. Provider literal branches stay `IT-provider-literal-comparisons`; Antigravity treating a single warning reply as a failed turn is documented behavior (`docs/antigravity.md`); Knip entry-export exemptions were rechecked and remain intended.

Full audit 2026-12-26 @ `92a85f67e` confirmed sixteen runtime, contract, coverage, and documentation items fixed by the batch of [issue caxri#4417](https://github.com/tjx666/caxri/issues/4417) (entries below). Broader `agent-chat` dependency governance between shared orchestration modules and `providers/<id>/` adapters is tracked by [issue caxri#4418](https://github.com/tjx666/caxri/issues/4418), and splitting Mobile `features/agent-chat` remains tracked by [issue caxri#4029](https://github.com/tjx666/caxri/issues/4029). `IT-electron-vite-beta` is retired (electron-vite 6.0 is stable) and `IT-guards-density-ratchet-subset` is refreshed to reflect the expanded `guards.yml` checks.

Full audit 2026-12-29 @ `8e2b798b1` confirmed fifteen runtime, contract, coverage, tooling, and documentation items fixed by the batch of [issue caxri#4484](https://github.com/tjx666/caxri/issues/4484) (entries below). Replacing `ProjectStatusSummaryErrorMessage` and `GitPullRequestErrorMessage` with structured error kinds across `@caxri/protocol`, `packages/extension-api`, `apps/server/src/extension-host`, `extensions/git`, and `extensions/status` is scoped out as [issue caxri#4483](https://github.com/tjx666/caxri/issues/4483). Splitting Mobile `features/agent-chat` remains tracked by [issue caxri#4029](https://github.com/tjx666/caxri/issues/4029), and `agent-chat` dependency governance remains tracked by [issue caxri#4418](https://github.com/tjx666/caxri/issues/4418).

---

## RESOLVED

### AD-terminal-screen-overflow-text-tail: [RESOLVED · Confirmed defect · S]

- **Summary:** `resetOverflowedQueue()` retained only `snapshot` barriers on parser overflow and dropped queued `text-tail` operations without settling them, leaving callers such as `output-recovery.ts` hanging indefinitely.
- **Evidence:** `apps/server/src/terminal-host/engine/screen.ts` retains both `'snapshot'` and `'text-tail'` barriers in order behind `{ droppedBytes, type: 'reset' }`; `apps/server/src/terminal-host/engine/__tests__/screen.test.ts` verifies both settle after overflow.
- **First seen:** 2026-12-29 @ 8e2b798b1 · **Last verified:** 2026-12-29 with the fix batch
- **Resolved:** 2026-12-29 via [issue caxri#4484](https://github.com/tjx666/caxri/issues/4484).

### AD-terminal-screen-drain-recursion: [RESOLVED · Architecture debt · S]

- **Summary:** `drain()` recursively returned `this.drain()` after each awaited `write` or `reset`, chaining O(N) promises under burst terminal output.
- **Evidence:** `apps/server/src/terminal-host/engine/screen.ts` replaces both recursive returns with `continue;` inside `while (!this.disposed)`; `apps/server/src/terminal-host/engine/__tests__/screen.test.ts` exercises burst sequential writes.
- **First seen:** 2026-12-29 @ 8e2b798b1 · **Last verified:** 2026-12-29 with the fix batch
- **Resolved:** 2026-12-29 via [issue caxri#4484](https://github.com/tjx666/caxri/issues/4484).

### AD-git-review-orphan-comments: [RESOLVED · Confirmed defect · S]

- **Summary:** `GitReviewCommentStore` had no Session cleanup method, so comments owned by deleted Sessions or Projects kept triggering quit warnings, Mobile update warnings, and pending-comment jumps.
- **Evidence:** `apps/server/src/domains/git-review/comments.ts` adds `forgetSessions(sessionIds)` emitting `gitReview.changed` once per affected scope; `apps/server/src/domains/session/runtime-teardown.ts` and `apps/server/src/domains/create-domain-services.ts` invoke it on deletion while leaving archive (`parkSessions`) untouched; covered by `comments.test.ts` and `runtime-teardown.test.ts`.
- **First seen:** 2026-12-29 @ 8e2b798b1 · **Last verified:** 2026-12-29 with the fix batch
- **Resolved:** 2026-12-29 via [issue caxri#4484](https://github.com/tjx666/caxri/issues/4484).

### AD-bot-window-chat-render-guards: [RESOLVED · Contract drift · S]

- **Summary:** `CaxriBotWindowController` admitted `htmlPreview.chatRenderUrl` without the `will-frame-navigate` lock or window-close render eviction applied to Workbench windows.
- **Evidence:** `apps/desktop/src/main/workbench-renderer-guards.ts` exports `installChatRenderWindowGuards(window)` called by both Workbench and `apps/desktop/src/main/caxri-bot-window.ts`; `caxri-bot-window.test.ts` covers blocked navigation, hash updates, and close eviction; `security.md` updated.
- **First seen:** 2026-12-29 @ 8e2b798b1 · **Last verified:** 2026-12-29 with the fix batch
- **Resolved:** 2026-12-29 via [issue caxri#4484](https://github.com/tjx666/caxri/issues/4484).

### AD-desktop-update-electron-network: [RESOLVED · Architecture debt · M]

- **Summary:** `DesktopUpdateService` omitted `options.fetch`, falling back to Node `globalThis.fetch` and bypassing the system proxy for update checks and DMG downloads.
- **Evidence:** `apps/desktop/src/main/public-https-fetch.ts` and `net-request-fetch.ts` accept `method?: 'GET' | 'HEAD'`; `apps/desktop/src/main/updates/desktop-update-service.ts` exports and wires `createDesktopUpdateFetch()` (Electron `net.fetch` for normal/ranged calls and `netRequestFetch` for manual-redirect `HEAD` fallback); covered by `desktop-update-service.test.ts`, `network-egress-inventory.test.ts`, and `security.md`.
- **First seen:** 2026-12-29 @ 8e2b798b1 · **Last verified:** 2026-12-29 with the fix batch
- **Resolved:** 2026-12-29 via [issue caxri#4484](https://github.com/tjx666/caxri/issues/4484).

### AD-mobile-chat-reader-backoff: [RESOLVED · Architecture debt · M]

- **Summary:** Mobile `startAgentChatReader` retried permanent gateway errors forever, used a fixed 2.5 s delay for transient failures, and drained queued reads recursively.
- **Evidence:** `apps/mobile/src/features/agent-chat/agent-chat-sync.ts` drains reads iteratively with `MAX_CONSECUTIVE_REREADS`, backs off transient retries from 2.5 s to 30 s (reset on success), stops polling/retrying on permanent error codes while passing the error to `onError(error)`; covered by `agent-chat-sync.test.ts`.
- **First seen:** 2026-12-29 @ 8e2b798b1 · **Last verified:** 2026-12-29 with the fix batch
- **Resolved:** 2026-12-29 via [issue caxri#4484](https://github.com/tjx666/caxri/issues/4484).

### AD-mobile-feature-structure-lint: [RESOLVED · Coverage or observability gap · M]

- **Summary:** `caxri/feature-directory-structure` did not cover `apps/mobile/src/features`, leaving flat hook clusters in `connection` (4) and `conversation` (5) unguarded.
- **Evidence:** Hooks moved into `hooks/` in both Mobile features, `scripts/directory-density-baseline.ts` caps lowered (`connection` 39 -> 35, `conversation` 39 -> 34), and `eslint.config.ts` covers `apps/mobile/src/features/**/*.{ts,tsx}` while ignoring only `apps/mobile/src/features/agent-chat/*.{ts,tsx}` (tracked by [issue caxri#4029](https://github.com/tjx666/caxri/issues/4029)).
- **First seen:** 2026-12-29 @ 8e2b798b1 · **Last verified:** 2026-12-29 with the fix batch
- **Resolved:** 2026-12-29 via [issue caxri#4484](https://github.com/tjx666/caxri/issues/4484).

### AD-main-external-open-parent-window: [RESOLVED · Confirmed defect · S]

- **Summary:** `external.open` attached its untrusted-link confirmation dialog to `mainWindow` instead of the requesting window.
- **Evidence:** `apps/desktop/src/main/main-methods.ts` passes `requestWindowOr(mainWindow)`; covered by `main-methods-request-window.test.ts`.
- **First seen:** 2026-12-29 @ 8e2b798b1 · **Last verified:** 2026-12-29 with the fix batch
- **Resolved:** 2026-12-29 via [issue caxri#4484](https://github.com/tjx666/caxri/issues/4484).

### AD-auxiliary-window-quit-crash-guard: [RESOLVED · Confirmed defect · S]

- **Summary:** `createAuxiliaryWindow` lacked an `isQuitting` guard in `render-process-gone`, so auxiliary windows exiting during shutdown could log crash warnings or schedule reloads.
- **Evidence:** `apps/desktop/src/main/auxiliary-window/auxiliary-window.ts` accepts `isQuitting?: () => boolean` and checks it both before recovery and inside the retry timer; threaded from `apps/desktop/src/main/index.ts` through `on-demand-windows.ts` and `desktop-notifications.ts` to all five auxiliary windows; covered by `auxiliary-window.test.ts`.
- **First seen:** 2026-12-29 @ 8e2b798b1 · **Last verified:** 2026-12-29 with the fix batch
- **Resolved:** 2026-12-29 via [issue caxri#4484](https://github.com/tjx666/caxri/issues/4484).

### AD-ssh-chat-render-eviction: [RESOLVED · Contract drift · S]

- **Summary:** `evictChatRendersForEnvironment` had no production callers, leaving SSH Host HTML render snapshots cached after disconnect or detach-all.
- **Evidence:** `apps/desktop/src/main/ssh/environments/host-environments.ts` invokes `evictChatRendersForEnvironment` in both `disconnect(id)` and `detachAll()`; covered by `host-environments.test.ts`.
- **First seen:** 2026-12-29 @ 8e2b798b1 · **Last verified:** 2026-12-29 with the fix batch
- **Resolved:** 2026-12-29 via [issue caxri#4484](https://github.com/tjx666/caxri/issues/4484).

### AD-session-context-telemetry-flush: [RESOLVED · Coverage or observability gap · S]

- **Summary:** `SessionContextService` never exposed telemetry flushing on Session eviction or Server shutdown.
- **Evidence:** `apps/server/src/domains/session/context.ts` adds `evictSessions(sessionIds)` and `close()`; `apps/server/src/domains/create-domain-services.ts` wires both into `evictSessionCaches` and `closeEach`; covered by `context.test.ts`.
- **First seen:** 2026-12-29 @ 8e2b798b1 · **Last verified:** 2026-12-29 with the fix batch
- **Resolved:** 2026-12-29 via [issue caxri#4484](https://github.com/tjx666/caxri/issues/4484).

### AD-db-usage-agent-session-index: [RESOLVED · Architecture debt · S]

- **Summary:** `agent_session_usage` indexed `session_id` but lacked a single-column index on `agent_session_id` for lookup queries without `provider`.
- **Evidence:** `apps/server/src/domains/db/schema/usage.ts` adds `agent_session_usage_agent_session`; Drizzle migration `0022_agent_session_usage_agent_session.sql` registered in `manifest.ts`; `agent-session-usage-index-migration.integration.test.ts` verifies upgrade preservation and `EXPLAIN QUERY PLAN` index usage.
- **First seen:** 2026-12-29 @ 8e2b798b1 · **Last verified:** 2026-12-29 with the fix batch
- **Resolved:** 2026-12-29 via [issue caxri#4484](https://github.com/tjx666/caxri/issues/4484).

### AD-process-explorer-initial-theme: [RESOLVED · Confirmed defect · S]

- **Summary:** Process Explorer mounted React before loading the effective theme, unlike Performance Monitor, risking a default-theme flash on first paint.
- **Evidence:** `apps/desktop/src/renderer/src/process-explorer-main.tsx` awaits `Promise.all([applyInitialLanguage(), applyInitialTheme()])` before `render()` and subscribes `onThemeChanged`; duplicate post-paint sync removed from `process-explorer-app.tsx`.
- **First seen:** 2026-12-29 @ 8e2b798b1 · **Last verified:** 2026-12-29 with the fix batch
- **Resolved:** 2026-12-29 via [issue caxri#4484](https://github.com/tjx666/caxri/issues/4484).

### AD-pnpm-patch-key-pin: [RESOLVED · Architecture debt · S]

- **Summary:** `pnpm-workspace.yaml` applied `patches/app-builder-lib.patch` via an unpinned package key without rationale comment.
- **Evidence:** `pnpm-workspace.yaml` pins `app-builder-lib@26.18.0: patches/app-builder-lib.patch` with rationale comment, synced via `ni`, and asserted by `scripts/__tests__/workspace-dependency-contract.test.ts`.
- **First seen:** 2026-12-29 @ 8e2b798b1 · **Last verified:** 2026-12-29 with the fix batch
- **Resolved:** 2026-12-29 via [issue caxri#4484](https://github.com/tjx666/caxri/issues/4484).

### AD-flat-allowlist-doc-drift: [RESOLVED · Contract drift · S]

- **Summary:** `packages.md` and `structure.test.ts` still described historical flat-placement exemptions after the allowlist was already emptied.
- **Evidence:** `.agents/skills/project-architecture/references/packages.md` and `apps/server/src/domains/__tests__/structure.test.ts` now document that all historical exceptions are retired and allowlists stay empty.
- **First seen:** 2026-12-29 @ 8e2b798b1 · **Last verified:** 2026-12-29 with the fix batch
- **Resolved:** 2026-12-29 via [issue caxri#4484](https://github.com/tjx666/caxri/issues/4484).

### AD-ipc-renderer-events-ready-throw: [RESOLVED · Confirmed defect · S]

- **Summary:** The fire-and-forget `caxri:renderer-events-ready` IPC listener called `assertSender`, which threw on an untrusted sender instead of ignoring it quietly like neighboring listeners.
- **Evidence:** `apps/desktop/src/main/workbench-ipc.ts` now uses `senderRole(event.sender)` and returns early when undefined; `workbench-ipc.test.ts` asserts untrusted calls do not throw and do not invoke `onEventsReady`.
- **First seen:** 2026-12-26 @ 92a85f67e · **Last verified:** 2026-12-26 with the fix batch
- **Resolved:** 2026-12-26 via [issue caxri#4417](https://github.com/tjx666/caxri/issues/4417).

### AD-protocol-owner-principal-dispatcher: [RESOLVED · Confirmed defect · M]

- **Summary:** `principal: 'owner'` was enforced only inside Server Core rather than in `@caxri/protocol`'s shared welcome, `admit`, and `execute` boundaries, leaving non-owner callers able to see owner-only methods in welcome or hit receipt lookup first.
- **Evidence:** `packages/protocol/src/transport/principal.ts` exports `isOwnerPrincipal` and `hasRequiredPrincipal`; `dispatcher.ts` enforces `assertAuthorized` in `createProtocolWelcome`, `admit` (before receipt lookup/reuse), and `execute`; `apps/server/src/core/principal-project-scope.ts` delegates to `hasRequiredPrincipal`.
- **First seen:** 2026-12-26 @ 92a85f67e · **Last verified:** 2026-12-26 with the fix batch
- **Resolved:** 2026-12-26 via [issue caxri#4417](https://github.com/tjx666/caxri/issues/4417).

### AD-lifecycle-session-delete-chat-cleanup: [RESOLVED · Confirmed defect · M]

- **Summary:** Deleting a Session called `agentChat.closeSession`, which skipped already-stopped Chats whose Terminal rows remained and left revision floors behind; closing a Chat also did not cancel `ChatUsageLimitWaits` or clear its `observed` / `resetDuringRead` sets when no active record existed.
- **Evidence:** `chat-exit.ts` adds `forgetChatSession` (called via `AgentChatService.forgetSession` from `session/runtime-teardown.ts`); `chat-states.ts` adds `dropRevisionFloor` and cancels `usageLimitWaits` on `closed`; `chat-usage-limit-waits.ts` clears `observed` and `resetDuringRead` on `closed` before checking `record` and on `close()`.
- **First seen:** 2026-12-26 @ 92a85f67e · **Last verified:** 2026-12-26 with the fix batch
- **Resolved:** 2026-12-26 via [issue caxri#4417](https://github.com/tjx666/caxri/issues/4417).

### AD-sec-egress-inventory-roots: [RESOLVED · Coverage or observability gap · S]

- **Summary:** The network egress inventory skipped CLI, Mobile, Relay, Extensions, Client, and mobile-transport sources, leaving four outbound call sites undocumented in `security.md`.
- **Evidence:** `scripts/network-egress-inventory-scope.ts` now scans all nine non-Renderer source roots; `network-egress-inventory.test.ts` adds `File.downloadFileAsync` detection and allowlists the four Mobile and Client call sites documented under `Mobile and Client outbound requests` in `security.md`.
- **First seen:** 2026-12-26 @ 92a85f67e · **Last verified:** 2026-12-26 with the fix batch
- **Resolved:** 2026-12-26 via [issue caxri#4417](https://github.com/tjx666/caxri/issues/4417).

### AD-ci-test-placement-gate: [RESOLVED · Coverage or observability gap · S]

- **Summary:** `scripts/__tests__/test-placement-contract.test.ts` was not run in `guards.yml` or selected by changed-file and focused CI test selectors for test-file edits.
- **Evidence:** `.github/workflows/guards.yml`, `.agents/skills/quality-check/scripts/contract-test-candidates.ts`, and `scripts/run-ci-focused-checks.ts` now run `test-placement-contract.test.ts` for repository checks and test-file changes outside docs/e2e scopes.
- **First seen:** 2026-12-26 @ 92a85f67e · **Last verified:** 2026-12-26 with the fix batch
- **Resolved:** 2026-12-26 via [issue caxri#4417](https://github.com/tjx666/caxri/issues/4417).

### AD-arch-standing-plan-limits-provider-hook: [RESOLVED · Architecture debt · S]

- **Summary:** `agent-chat/service.ts` imported Antigravity's `providers/antigravity/standing-plan-limits.ts` directly for universal plan-limit dispatch.
- **Evidence:** `AgentChatDriver` declares optional `readStandingPlanLimits?` typed in `providers/standing-plan-limits.ts` (avoiding cycles); `antigravityChatDriver` wires `readAntigravityStandingPlanLimits`; `chat-launch.ts` exports `readStandingChatPlanLimits` which `AgentChatService.readPlanLimits` calls; `chat-drivers.test.ts` asserts `service.ts` has no `./providers/` import. Broader governance stays on [issue caxri#4418](https://github.com/tjx666/caxri/issues/4418).
- **First seen:** 2026-12-26 @ 92a85f67e · **Last verified:** 2026-12-26 with the fix batch
- **Resolved:** 2026-12-26 via [issue caxri#4417](https://github.com/tjx666/caxri/issues/4417).

### AD-ui-browser-auth-hud-theme: [RESOLVED · Contract drift · M]

- **Summary:** Browser Auth HUD hardcoded dark charcoal literal colors, used `!important` transparency overrides, lacked live theme IPC, and sat outside the theme/design stylesheet contract tests along with `performance-monitor.css`.
- **Evidence:** Shared `effectiveTheme`/`systemScheme` moved to `apps/desktop/src/main/auxiliary-window/effective-theme.ts`; Browser Auth HUD now syncs live theme updates over IPC (including `nativeTheme` updates and disposal cleanup), uses semantic `theme.css` tokens without literal colors or `!important`, and both `browser-auth-hud.css` and `performance-monitor.css` are enforced by `renderer-theme-contract.test.ts` and `renderer-design-contract.test.ts`.
- **First seen:** 2026-12-26 @ 92a85f67e · **Last verified:** 2026-12-26 with the fix batch
- **Resolved:** 2026-12-26 via [issue caxri#4417](https://github.com/tjx666/caxri/issues/4417).

### AD-sec-session-search-sqlite-modes: [RESOLVED · Confirmed defect · S]

- **Summary:** `SessionSearchStore.open` did not apply the owner-only directory (`0o700`) and SQLite file/sidecar (`0o600`) permission helper used by the primary Caxri database, even though the index stores conversation text.
- **Evidence:** `apps/server/src/domains/db/connection.ts` exports `restrictSqliteDirectory` and `restrictSqliteFiles` through `db/index.ts`; `agents/session-search/store.ts` restricts the directory before recovery and restricts DB/`-wal`/`-shm` after open (closing on chmod error). Verified on initial open and corruption rebuild in `session-search-store.test.ts`.
- **First seen:** 2026-12-26 @ 92a85f67e · **Last verified:** 2026-12-26 with the fix batch
- **Resolved:** 2026-12-26 via [issue caxri#4417](https://github.com/tjx666/caxri/issues/4417).

### AD-arch-window-locale-helper: [RESOLVED · Architecture debt · S]

- **Summary:** Three auxiliary windows imported `processExplorerLocaleFromSearch` from the `process-explorer` feature directory.
- **Evidence:** Moved to `windowLocaleFromSearch` in `apps/desktop/src/renderer/src/i18n/locale.ts` (re-exported via `i18n/index.ts`), migrated tests to `i18n.test.ts`, removed the old files, and tightened the `features/process-explorer` directory-density cap from 13 to 12.
- **First seen:** 2026-12-26 @ 92a85f67e · **Last verified:** 2026-12-26 with the fix batch
- **Resolved:** 2026-12-26 via [issue caxri#4417](https://github.com/tjx666/caxri/issues/4417).

### AD-arch-relative-time-locale: [RESOLVED · Architecture debt · S]

- **Summary:** Renderer `lib/relative-time.ts` duplicated unit thresholds and formatter caching from `@caxri/utils/relative-time.ts` for non-English locales.
- **Evidence:** `packages/utils/src/relative-time.ts` now accepts an optional `locale = 'en'` argument and caches by `${locale}:${style}` (keeping the English Hermes fallback); Renderer `lib/relative-time.ts` delegates directly and applies Han-number spacing only for non-English locales.
- **First seen:** 2026-12-26 @ 92a85f67e · **Last verified:** 2026-12-26 with the fix batch
- **Resolved:** 2026-12-26 via [issue caxri#4417](https://github.com/tjx666/caxri/issues/4417).

### AD-docs-toolchain-and-comment-drift: [RESOLVED · Contract drift · S]

- **Summary:** Several stale configs, comments, and architecture references lingered: stale `electron-vite 6 beta` `await babel(...)` workaround, inaccurate `vscode-icons` bundling note, incomplete `@caxri/markdown` subpath list in `packages.md`, and stale "Settings dialog" comments around the toaster `z-index: 80` and Settings files.
- **Evidence:** Inlined `babel(...)` in `electron.vite.config.ts`; updated `editor-and-search.md`, `packages.md`, `settings-and-themes.md`, `styles.css` (keeping `z-index: 80`), `config-edit.ts`, and `settings-client.ts`. The Knip `expo-updates` ignore entry turned out to be live (`IT-knip-expo-updates`).
- **First seen:** 2026-12-26 @ 92a85f67e · **Last verified:** 2026-12-26 with the fix batch
- **Resolved:** 2026-12-26 via [issue caxri#4417](https://github.com/tjx666/caxri/issues/4417).

### AD-ext-core-only-method-set: [RESOLVED · Architecture debt · M]

- **Summary:** A method Server Core answers itself had to be registered three times: in `CoreHandledMethod`, in a hand-written domain stub list, and as a `FORBIDDEN` or `coreRouted` stub in the owning domain (about fifty stubs, mostly `mobile.*` and `agent.delegation.*`).
- **Evidence:** `apps/server/src/domains/core-answered-methods.ts` (moved from `core/core-methods.ts` so the domain layer may import it) derives `CoreOnlyMethod` from `CoreHandledMethod` (minus `terminal.preview`, which Core still forwards) plus the two Desktop operations Core applies; `apps/server/src/domains/domain-services.ts` excludes it from `DomainOperation`. `core-routed.ts` and every stub are gone; a non-paired caller still gets `FORBIDDEN` from Core's paired principal guard. `operation-dispatcher.test.ts` asserts the table carries no Core-only key, at runtime and by type.
- **First seen:** 2026-12-07 @ 70bc71ca2 · **Last verified:** 2026-12-07 with the fix batch
- **Resolved:** 2026-12-07 via [issue caxri#4278](https://github.com/tjx666/caxri/issues/4278).
- **Remediation target / Acceptance:** Adding a Core-answered method needs no domain handler or stub, and one inside a Core-owned family needs no edit to the method set either.

### AD-sec-chat-path-open-resolved: [RESOLVED · Confirmed defect · S]

- **Summary:** Clicking a folder chip in a sent Chat message judged the symlink's resolved target but opened the link, so a link swapped to an `.app` between the check and the open would launch it.
- **Evidence:** `apps/desktop/src/main/agent-chat/path-picker.ts` now opens the realpath it judged; `path-picker.test.ts` covers a symlinked folder.
- **First seen:** 2026-12-07 @ 70bc71ca2 · **Last verified:** 2026-12-07 with the fix batch
- **Resolved:** 2026-12-07 via [issue caxri#4278](https://github.com/tjx666/caxri/issues/4278).
- **Remediation target / Acceptance:** `shell.openPath` only ever receives the resolved, checked folder.

### AD-ui-icon-button-focus: [RESOLVED · Contract drift · M]

- **Summary:** About twenty raw icon and link buttons (find bar, Project Search toggles, Source Control header, delegation links, dialogs) drew Chromium's default outline or nothing on keyboard focus instead of the one accent treatment DESIGN.md promises.
- **Evidence:** `apps/desktop/src/renderer/src/components/ui/button.tsx` exports `FOCUS_RING_CLASS_NAME` (and the Primary Sidebar's `NEUTRAL_FOCUS_RING_CLASS_NAME`), which `Button` and every raw button compose; `renderer-design-contract.test.ts` now scans `components/` and `features/` and fails a raw `<button>` with no focus treatment outside an exact allowlist of container-owned focus. Verified over CDP on the find bar and Project Search toggles.
- **First seen:** 2026-12-07 @ 70bc71ca2 · **Last verified:** 2026-12-07 with the fix batch
- **Resolved:** 2026-12-07 via [issue caxri#4278](https://github.com/tjx666/caxri/issues/4278).
- **Remediation target / Acceptance:** A new raw button without the shared focus treatment fails the design contract.

### AD-lifecycle-network-retry-observed-turn: [RESOLVED · Confirmed defect · S]

- **Summary:** The automatic network retry kept one duplicate-turn record per closed Chat for the rest of the Server Core lifetime.
- **Evidence:** `ChatNetworkRetries.cancel` in `apps/server/src/domains/agent-chat/continuation/chat-network-retries.ts` drops `observedTurn` on `closed` (archive keeps it); `chat-network-retries.test.ts` covers it.
- **First seen:** 2026-12-07 @ 70bc71ca2 · **Last verified:** 2026-12-07 with the fix batch
- **Resolved:** 2026-12-07 via [issue caxri#4278](https://github.com/tjx666/caxri/issues/4278).
- **Remediation target / Acceptance:** Closing a Chat leaves no per-Terminal retry state behind.

### AD-perf-bootstrap-archived-subagents: [RESOLVED · Architecture debt · S]

- **Summary:** Every `app.bootstrap` read the subagent rows of archived Sessions, which the snapshot never shows, so its cost grew with archive history.
- **Evidence:** `AgentChatSubagentsModel.listUnarchivedByTerminal` in `apps/server/src/domains/db/models/agent-chat-subagents.ts` joins Sessions and skips archived ones; `live-terminal-record.test.ts` covers it.
- **First seen:** 2026-12-07 @ 70bc71ca2 · **Last verified:** 2026-12-07 with the fix batch
- **Resolved:** 2026-12-07 via [issue caxri#4278](https://github.com/tjx666/caxri/issues/4278).
- **Remediation target / Acceptance:** The batched bootstrap read excludes archived Sessions while their rows stay for unarchive.

### AD-docs-avatar-egress: [RESOLVED · Contract drift · S]

- **Summary:** The security reference listed every outbound request except the Renderer's GitHub avatar images, which carry a commit author's email when `git.fetchGitHubAvatars` is on.
- **Evidence:** `.agents/skills/project-architecture/references/security.md` documents the request; `packages/protocol/src/domain/views.ts` pins `avatarUrl` to `avatars.githubusercontent.com`, covered by `views.test.ts`.
- **First seen:** 2026-12-07 @ 70bc71ca2 · **Last verified:** 2026-12-07 with the fix batch
- **Resolved:** 2026-12-07 via [issue caxri#4278](https://github.com/tjx666/caxri/issues/4278).
- **Remediation target / Acceptance:** The avatar egress is documented and an Extension cannot point it at another host.

### AD-docs-handler-placement: [RESOLVED · Contract drift · S]

- **Summary:** Nothing said when a domain handler file may sit at the `domains/` root, so single-domain handlers drifted there beside the cross-domain ones.
- **Evidence:** `.agents/skills/project-architecture/references/packages.md` now reserves root handler files for cross-domain composition.
- **First seen:** 2026-12-07 @ 70bc71ca2 · **Last verified:** 2026-12-07 with the fix batch
- **Resolved:** 2026-12-07 via [issue caxri#4278](https://github.com/tjx666/caxri/issues/4278).
- **Remediation target / Acceptance:** A handler whose namespace maps to one domain lives in that domain's directory.

### AD-contract-glossary-relay-copy: [RESOLVED · Contract drift · S]

- **Summary:** The Mobile settings row and the setting title called the Relay a "Relay server", an alias GLOSSARY.md lists to avoid.
- **Evidence:** `settings-catalog.ts` and `packages/protocol/src/configuration/settings-spec.ts` say "Relay"; `scripts/__tests__/relay-vocabulary.test.ts` denylists the alias in English product copy and CLI help.
- **First seen:** 2026-12-07 @ 70bc71ca2 · **Last verified:** 2026-12-07 with the fix batch
- **Resolved:** 2026-12-07 via [issue caxri#4278](https://github.com/tjx666/caxri/issues/4278).
- **Remediation target / Acceptance:** English product copy never says "relay server".

### AD-sec-open-in-browser-symlink: [RESOLVED · Confirmed defect · S]

- **Summary:** Open in Browser on a Terminal link outside every Project launched an HTML-named symlink's real target, such as an `.app` bundle or an executable script, through LaunchServices.
- **Evidence:** Server Core returns an external path unresolved, and `revealTerminalFileLink` judged only its name; `apps/desktop/src/main/html-preview/browser-page.ts` now requires the resolved target to be a regular HTML file and opens that realpath; `workbench-root-file-link-reveal.test.ts` covers the symlink, script, and missing cases.
- **First seen:** 2026-11-29 @ f51adedd7 · **Last verified:** 2026-11-29 @ f51adedd7
- **Resolved:** 2026-11-29 via [issue caxri#4212](https://github.com/tjx666/caxri/issues/4212).
- **Remediation target / Acceptance:** Only a regular HTML file reaches `shell.openPath`.

### AD-ext-hook-bridge-version-pin: [RESOLVED · Contract drift · S]

- **Summary:** Two commits changed the staged Agent hook bridge script without bumping `BRIDGE_VERSION`, so same-version builds rewrote each other's shared copy.
- **Evidence:** `apps/server/src/domains/agents/hooks/bridge.ts` bumps to 29; `__tests__/bridge-staging.test.ts` pins the staged wrapper and bridge digest to that version, so the next content change without a bump fails.
- **First seen:** 2026-11-29 @ f51adedd7 · **Last verified:** 2026-11-29 @ f51adedd7
- **Resolved:** 2026-11-29 via [issue caxri#4212](https://github.com/tjx666/caxri/issues/4212).
- **Remediation target / Acceptance:** Staged content and version change together.

### AD-lifecycle-auto-mark-done-forget: [RESOLVED · Confirmed defect · S]

- **Summary:** A deleted Session's first-closed sighting stayed in AutoMarkDone for the rest of the Server Core lifetime.
- **Evidence:** `SettlementWiring.forgetSession` now forwards to `AutoMarkDone.forgetSession`; `auto-mark-done.test.ts` and `settlement-wiring.test.ts` cover it.
- **First seen:** 2026-11-29 @ f51adedd7 · **Last verified:** 2026-11-29 @ f51adedd7
- **Resolved:** 2026-11-29 via [issue caxri#4212](https://github.com/tjx666/caxri/issues/4212).
- **Remediation target / Acceptance:** Forgetting a Session leaves no AutoMarkDone state behind.

### AD-ui-status-bar-boundary: [RESOLVED · Coverage or observability gap · S]

- **Summary:** A render throw in any status bar chip crashed the whole window, because the status bar sat outside every surface boundary.
- **Evidence:** `features/status-bar/status-bar.tsx` wraps its content in a `status-bar` `SurfaceErrorBoundary` with a one-line fallback and Retry; `e2e/surface-error-boundary.e2e.ts` covers the fallback, the usable Terminal, and Retry.
- **First seen:** 2026-11-29 @ f51adedd7 · **Last verified:** 2026-11-29 @ f51adedd7
- **Resolved:** 2026-11-29 via [issue caxri#4212](https://github.com/tjx666/caxri/issues/4212).
- **Remediation target / Acceptance:** A status bar throw stays inside the status bar.

### AD-lifecycle-replay-drain-write-failure: [RESOLVED · Coverage or observability gap · S]

- **Summary:** A rejected xterm write while draining buffered output stopped the Terminal from updating without requesting dropped-output recovery.
- **Evidence:** `features/terminal/terminal-replay.ts` counts the unwritten bytes as dropped, keeps draining, and rethrows; `terminal-replay.test.ts` covers recovery and the later writes.
- **First seen:** 2026-11-29 @ f51adedd7 · **Last verified:** 2026-11-29 @ f51adedd7
- **Resolved:** 2026-11-29 via [issue caxri#4212](https://github.com/tjx666/caxri/issues/4212).
- **Remediation target / Acceptance:** A failed drain write ends in recovery, not a frozen Terminal.

### AD-test-guards-design-contract: [RESOLVED · Coverage or observability gap · S]

- **Summary:** A "Renderer styling only" pull request fast-merges on `guards` alone, but the Renderer design contract ran only in the non-required `checks` job.
- **Evidence:** `.github/workflows/guards.yml` runs `renderer-design-contract.test.ts`; the `pull-request` skill's fast-merge section points at the workflow instead of a stale step list.
- **First seen:** 2026-11-29 @ f51adedd7 · **Last verified:** 2026-11-29 @ f51adedd7
- **Resolved:** 2026-11-29 via [issue caxri#4212](https://github.com/tjx666/caxri/issues/4212).
- **Remediation target / Acceptance:** A design-contract violation fails the required check.

### AD-state-pr-close-time-after-restart: [RESOLVED · Confirmed defect · S]

- **Summary:** After a Server Core restart, automatic Mark as Done settled a follow-up turn the user started after a pull request was closed without merging, because the close time was this process's first sighting.
- **Evidence:** `apps/server/src/domains/external-status/github.ts` requests `closedAt`; `project-status/session-pull-request-parse.ts` projects it onto `SessionPullRequest`; `session/attention/auto-mark-done.ts` judges `mergedAt ?? closedAt` and keeps first sighting only as a fallback; `auto-mark-done.test.ts` covers the restart case.
- **First seen:** 2026-11-24 @ 2e20304a2 · **Last verified:** 2026-11-24 @ 2e20304a2
- **Resolved:** 2026-11-24 via [issue caxri#4166](https://github.com/tjx666/caxri/issues/4166).
- **Remediation target / Acceptance:** A fresh AutoMarkDone keeps a turn started after GitHub's close time.

### AD-lifecycle-quit-restore-crash-window: [RESOLVED · Confirmed defect · S]

- **Summary:** A crash partway through restoring Sessions after Restart to Update lost every Session not yet relaunched, because the durable record was emptied before the loop.
- **Evidence:** `apps/server/src/domains/session/quit-restore.ts` keeps the record and drops each entry just before its relaunch, so only the in-flight Session is lost and a relaunch that kills Server Core cannot loop; `quit-restore.test.ts` covers a relaunch that never settles; `docs/session-quit-restore.md` describes it.
- **First seen:** 2026-11-24 @ 2e20304a2 · **Last verified:** 2026-11-24 @ 2e20304a2
- **Resolved:** 2026-11-24 via [issue caxri#4166](https://github.com/tjx666/caxri/issues/4166).
- **Remediation target / Acceptance:** Sessions after the in-flight one stay recorded for the next start or the launch notice.

### AD-lifecycle-project-delete-late-delegation: [RESOLVED · Architecture debt · S]

- **Summary:** Deleting a Project while an Agent delegation created a Session in it left that Session's delegation private files and pending questions and approvals behind, because the fence used the scope read before the waits.
- **Evidence:** `apps/server/src/domains/deletion-handlers.ts` re-reads the scope after the fence and queue waits and runs another bounded round for Sessions it did not cover; `session-discard-if-empty.integration.test.ts` covers a late Session.
- **First seen:** 2026-11-24 @ 2e20304a2 · **Last verified:** 2026-11-24 @ 2e20304a2
- **Resolved:** 2026-11-24 via [issue caxri#4166](https://github.com/tjx666/caxri/issues/4166).
- **Remediation target / Acceptance:** Every Session the cascade deletes was fenced, cleaned, and forgotten first.

### AD-diag-antigravity-store-read-reasons: [RESOLVED · Coverage or observability gap · M]

- **Summary:** Failed reads of Antigravity's private stores collapsed to an empty result with no cause, and cross-Session search stored a transient lock as a final exclusion, so the conversation stayed unsearchable until agy wrote it again.
- **Evidence:** `apps/server/src/domains/agents/providers/antigravity/conversation-database.ts` classifies `missing | locked | schema | corrupt | unreadable`; `providers/antigravity/diagnostics/store-read-failures.ts` logs `agent.antigravity_store_read_failed` per site and reason transition; `session-search/indexer.ts` leaves a locked read retry-eligible; the title and `/usage` readers report too.
- **First seen:** 2026-11-24 @ 2e20304a2 · **Last verified:** 2026-11-24 @ 2e20304a2
- **Resolved:** 2026-11-24 via [issue caxri#4166](https://github.com/tjx666/caxri/issues/4166).
- **Remediation target / Acceptance:** Distinct fixtures yield distinct reasons; a released lock is indexed on the next pass without a file change.

### AD-perf-usage-pr-failed-starvation: [RESOLVED · Confirmed defect · S]

- **Summary:** Permanently failing or unparsable pull request URLs took the front of every 40-URL usage pass, so newer pull requests never resolved and each report re-spent the GitHub quota.
- **Evidence:** `apps/server/src/domains/usage/pull-request-pass/pull-request-pass.ts` drops unparsable URLs, backs failed lookups off for an hour, and orders never-tried URLs first; `pull-request-pass.test.ts` covers 45 failing plus 5 good URLs.
- **First seen:** 2026-11-24 @ 2e20304a2 · **Last verified:** 2026-11-24 @ 2e20304a2
- **Resolved:** 2026-11-24 via [issue caxri#4166](https://github.com/tjx666/caxri/issues/4166).
- **Remediation target / Acceptance:** Good URLs resolve within a few passes; failed ones are not re-asked inside the backoff.

### AD-contract-html-preview-workspace-links: [RESOLVED · Contract drift · S]

- **Summary:** HTML Preview refused a Project page or asset reached through a workspace symbolic link to an outside target, though the editor opens it.
- **Evidence:** `apps/desktop/src/main/html-preview/protocol.ts` judges a Project grant lexically and follows links (still refusing `..`), keeping external grants canonical; `protocol.test.ts` covers a linked folder with a page and stylesheet; `docs/file-preview.md` and the security reference state both rules.
- **First seen:** 2026-11-24 @ 2e20304a2 · **Last verified:** 2026-11-24 @ 2e20304a2
- **Resolved:** 2026-11-24 via [issue caxri#4166](https://github.com/tjx666/caxri/issues/4166).
- **Remediation target / Acceptance:** A linked Project page previews with its assets.

### AD-dup-html-preview-media-types: [RESOLVED · Architecture debt · S]

- **Summary:** HTML Preview kept its own image and PDF media-type table, which missed apng and bmp, so those images broke in a page.
- **Evidence:** `apps/desktop/src/main/html-preview/protocol.ts` consults `previewAssetMediaType` first and keeps only web-only types; `protocol.test.ts` asserts every shared extension resolves identically.
- **First seen:** 2026-11-24 @ 2e20304a2 · **Last verified:** 2026-11-24 @ 2e20304a2
- **Resolved:** 2026-11-24 via [issue caxri#4166](https://github.com/tjx666/caxri/issues/4166).
- **Remediation target / Acceptance:** One owner for preview image and PDF types.

### AD-contract-external-html-confirmation: [RESOLVED · Contract drift · S]

- **Summary:** The confirmation for an HTML page outside every Project said it opens in the editor, while it opens as a live preview that runs scripts and can read its folder.
- **Evidence:** `apps/desktop/src/main/external-documents/open-confirmation.ts` uses `desktop.externalFile.htmlDetail` for HTML paths (en and zh-CN); `open-confirmation.test.ts` covers both variants.
- **First seen:** 2026-11-24 @ 2e20304a2 · **Last verified:** 2026-11-24 @ 2e20304a2
- **Resolved:** 2026-11-24 via [issue caxri#4166](https://github.com/tjx666/caxri/issues/4166).
- **Remediation target / Acceptance:** The dialog describes what opening an external HTML page does.

### AD-diag-acp-held-turn: [RESOLVED · Coverage or observability gap · S]

- **Summary:** An Antigravity turn held open while a foreground command ran left no trace of the hold or of why it ended.
- **Evidence:** `apps/server/src/domains/agent-chat/providers/acp/running-tools.ts` reports held and released events (closed release reason, hold duration) through a callback that `acp/session.ts` logs; a unit test covers each release path. No deadline was added: a long command is legitimate work.
- **First seen:** 2026-11-24 @ 2e20304a2 · **Last verified:** 2026-11-24 @ 2e20304a2
- **Resolved:** 2026-11-24 via [issue caxri#4166](https://github.com/tjx666/caxri/issues/4166).
- **Remediation target / Acceptance:** A held turn's start and end are visible in diagnostics.

### AD-lifecycle-terminal-replay-write-failure: [RESOLVED · Coverage or observability gap · S]

- **Summary:** A rejected Terminal snapshot write would leave the replay buffer closed and drop live output silently, freezing the pane; production writes do not reject today.
- **Evidence:** `apps/desktop/src/renderer/src/features/terminal/terminal-replay.ts` drains pending output in a `finally`, surfaces the error once, and reports drops through `onDroppedOutput`; `terminal-replay.test.ts` covers it.
- **First seen:** 2026-11-24 @ 2e20304a2 · **Last verified:** 2026-11-24 @ 2e20304a2
- **Resolved:** 2026-11-24 via [issue caxri#4166](https://github.com/tjx666/caxri/issues/4166).
- **Remediation target / Acceptance:** Output after a failed snapshot write still reaches the pane.

### AD-docs-comment-scope-drift-2026-11-24: [RESOLVED · Contract drift · S]

- **Summary:** The hook Shell parser called itself the one parser although Chat presentation parses commands its own way, and the folded host row's JSDoc promised a warning dot for every hidden child although background subagents only add to the count.
- **Evidence:** `apps/server/src/domains/agents/hooks/shell-command-source.ts` header; `apps/desktop/src/renderer/src/features/primary-sidebar/session-children/session-children-disclosure.tsx` `SessionChildrenCount` JSDoc.
- **First seen:** 2026-11-24 @ 2e20304a2 · **Last verified:** 2026-11-24 @ 2e20304a2
- **Resolved:** 2026-11-24 via [issue caxri#4166](https://github.com/tjx666/caxri/issues/4166).
- **Remediation target / Acceptance:** Comments describe the implemented scope.

### AD-state-remote-events-into-local-stores: [RESOLVED · Confirmed defect · M]

- **Summary:** With an SSH Host attached, a remote Agent's held message appeared in the local approval queue, but Approve or Deny went to the local Server; remote hook and `state.changed` events also overwrote local Settings and Bot state, because those consumers ignored the event's `environmentId`.
- **Evidence:** `apps/desktop/src/renderer/src/lib/caxri.ts` and `lib/environment-routing.ts` deliver only local events to local-only consumers; the approval store records each held message's environment and routes the decision through `caxri.in(environmentId)`; `features/agent-inbox/agent-message-approval-store.test.ts` and `lib/caxri.test.ts` cover both.
- **First seen:** 2026-11-18 @ d535e2a29 · **Last verified:** 2026-11-18 @ d535e2a29
- **Resolved:** 2026-11-18 via [issue caxri#4024](https://github.com/tjx666/caxri/issues/4024).
- **Remediation target / Acceptance:** A remote held message is decided on its own Host; local stores react only to local events.

### AD-lifecycle-window-close-terminate-failure: [RESOLVED · Confirmed defect · S]

- **Summary:** Closing the primary window with Terminate while Server Core was stuck logged one stage-less error and closed silently, so the user believed running Agents had stopped.
- **Evidence:** `apps/desktop/src/main/window-close.ts` logs `window.close_failed` with a closed `stage` enum and shows a stop-failure dialog for the `terminate` stage; `apps/desktop/src/main/__tests__/window-close.test.ts` covers every stage.
- **First seen:** 2026-11-18 @ d535e2a29 · **Last verified:** 2026-11-18 @ d535e2a29
- **Resolved:** 2026-11-18 via [issue caxri#4024](https://github.com/tjx666/caxri/issues/4024).
- **Remediation target / Acceptance:** A failed Terminate is visible to the user; other stage failures still fail open with a stage-tagged log.

### AD-perf-diagnostics-full-log-reads: [RESOLVED · Confirmed defect · M]

- **Summary:** Opening the bug report dialog, taking a diagnostics snapshot, or exporting read every rotated log of four processes into Server Core memory (up to about 320 MiB) to find at most five error IDs.
- **Evidence:** `apps/server/src/domains/diagnostics-logs.ts` bounds each read; `apps/server/src/domains/__tests__/diagnostics-log-bounds.integration.test.ts` asserts the bound.
- **First seen:** 2026-11-18 @ d535e2a29 · **Last verified:** 2026-11-18 @ d535e2a29
- **Resolved:** 2026-11-18 via [issue caxri#4024](https://github.com/tjx666/caxri/issues/4024).
- **Remediation target / Acceptance:** Diagnostic reads stay bounded regardless of retained log volume.

### AD-perf-usage-ledger-sync-per-read: [RESOLVED · Architecture debt · S]

- **Summary:** Every sidebar cost read, delegation-strip summary, and usage-limit read ran a full ledger sync over all historical rows, so its cost grew with history.
- **Evidence:** `apps/server/src/domains/usage/ledger-read-throttle.ts` skips a pass within 30 s of the last one unless a new binding grew the ledger; `usage.scan` logs slow passes and a per-lifetime `skippedByInterval`; `apps/server/src/domains/usage/__tests__/service.integration.test.ts` covers the interval, a fresh binding, and `report()`.
- **First seen:** 2026-11-18 @ d535e2a29 · **Last verified:** 2026-11-18 @ d535e2a29
- **Resolved:** 2026-11-18 via [issue caxri#4024](https://github.com/tjx666/caxri/issues/4024).
- **Remediation target / Acceptance:** Repeated reads within the interval cost one pass; the full report still syncs.

### AD-state-discard-if-empty-race: [RESOLVED · Confirmed defect · S]

- **Summary:** `session.discardIfEmpty` decided a Session was discardable before awaiting the delegation fence and mutation queue, so a first message from another connection in between was deleted with it; `project.delete` used the same stale Session list.
- **Evidence:** `apps/server/src/domains/deletion-handlers.ts` re-checks discardability and recomputes the Project deletion scope inside the final queued callback; `apps/server/src/domains/__tests__/session-discard-if-empty.integration.test.ts` interleaves a held fence with a new message.
- **First seen:** 2026-11-18 @ d535e2a29 · **Last verified:** 2026-11-18 @ d535e2a29
- **Resolved:** 2026-11-18 via [issue caxri#4024](https://github.com/tjx666/caxri/issues/4024).
- **Remediation target / Acceptance:** A Session that receives a message before deletion runs is kept.

### AD-sec-transfer-import-worktree-root: [RESOLVED · Confirmed defect · S]

- **Summary:** Importing a Projects and Sessions file registered any existing directory as a worktree Project after only a realpath and directory check, leaving extra hidden Project rows; `security.md` also omitted this Project registration entry.
- **Evidence:** `apps/server/src/domains/project/transfer.ts` registers the root only when `worktreePlacement` confirms it is a linked worktree of the Project; `apps/server/src/domains/project/__tests__/transfer.integration.test.ts` covers a non-worktree directory; `.agents/skills/project-architecture/references/security.md` lists the entry.
- **First seen:** 2026-11-18 @ d535e2a29 · **Last verified:** 2026-11-18 @ d535e2a29
- **Resolved:** 2026-11-18 via [issue caxri#4024](https://github.com/tjx666/caxri/issues/4024).
- **Remediation target / Acceptance:** Import registers only verified linked worktrees and reports the rest as missing.

### AD-dup-one-shot-child-termination: [RESOLVED · Confirmed defect · S]

- **Summary:** Title generation and the Codex app-server call carried two identical terminate routines that signalled only the direct child, so a native binary behind an npm shim survived a timeout or cancel.
- **Evidence:** `spawnOneShotInProcessGroup` in `apps/server/src/domains/process-group.ts` spawns detached and stops the whole group; `agents/__tests__/text-generation.test.ts` and `agents/providers/codex/__tests__/app-server-call.test.ts` assert the grandchild is gone.
- **First seen:** 2026-11-18 @ d535e2a29 · **Last verified:** 2026-11-18 @ d535e2a29
- **Resolved:** 2026-11-18 via [issue caxri#4024](https://github.com/tjx666/caxri/issues/4024).
- **Remediation target / Acceptance:** One helper owns one-shot child termination and reaches the whole tree.

### AD-layout-density-tree-wide-discovery: [RESOLVED · Coverage or observability gap · S]

- **Summary:** The directory-density guard covered only a hand-maintained owner list, so `apps/mobile/src/features/agent-chat` (158 flat modules), `apps/server/src/domains/agents`, `apps/server/src/core`, and others could grow without failing.
- **Evidence:** `scripts/directory-density-baseline.ts` discovers every dense directory tree-wide and fails on one without an owner entry; `scripts/__tests__/directory-density-ratchet.test.ts` covers discovery.
- **First seen:** 2026-11-18 @ d535e2a29 · **Last verified:** 2026-11-18 @ d535e2a29
- **Resolved:** 2026-11-18 via [issue caxri#4024](https://github.com/tjx666/caxri/issues/4024).
- **Remediation target / Acceptance:** No directory above the density threshold escapes the ratchet.

### AD-docs-design-md-path-check: [RESOLVED · Contract drift · S]

- **Summary:** `DESIGN.md` cited three moved theme test paths and the react skill one, and docs-check never read `DESIGN.md`.
- **Evidence:** `scripts/documentation-check.ts` adds `DESIGN.md` to the always-checked root files; `scripts/__tests__/documentation-check-skills.test.ts` covers it.
- **First seen:** 2026-11-18 @ d535e2a29 · **Last verified:** 2026-11-18 @ d535e2a29
- **Resolved:** 2026-11-18 via [issue caxri#4024](https://github.com/tjx666/caxri/issues/4024).
- **Remediation target / Acceptance:** A stale path in `DESIGN.md` fails docs-check.

### AD-ui-link-button-variant: [RESOLVED · Coverage or observability gap · S]

- **Summary:** Feature code hand-wrote link-style buttons with three different focus treatments because the shared `Button` had no link variant and no guard.
- **Evidence:** `apps/desktop/src/renderer/src/components/ui/button.tsx` adds the `link` variant; feature call sites migrated; the Renderer design-contract test rejects new hand-written link buttons.
- **First seen:** 2026-11-18 @ d535e2a29 · **Last verified:** 2026-11-18 @ d535e2a29
- **Resolved:** 2026-11-18 via [issue caxri#4024](https://github.com/tjx666/caxri/issues/4024).
- **Remediation target / Acceptance:** Link-style buttons share one keyboard focus style.

### AD-sec-raw-error-text-in-logs: [RESOLVED · Confirmed defect · M]

- **Summary:** About 75 Server Core and Desktop Main log sites wrote `error.message` or child-process stderr into log fields, so an exported diagnostics bundle could carry private repository names, branches, and paths.
- **Evidence:** Catch sites log `errorLogFields` (`packages/system/src/observability/error-fields.ts`: name, code, message length, and a message hash); the `caxri/no-raw-error-text-in-logs` ESLint rule (`scripts/eslint-rules/no-raw-error-text-in-logs.ts`) rejects raw error text in log fields; `apps/server/src/domains/__tests__/error-log-privacy.integration.test.ts` asserts a failed command leaves no synthetic private value in the log. The rule is written down in `.agents/skills/project-architecture/references/diagnostics.md`.
- **First seen:** 2026-11-08 @ d2b1d1f4d · **Last verified:** 2026-11-08 @ d2b1d1f4d
- **Resolved:** 2026-11-08 via [issue caxri#3862](https://github.com/tjx666/caxri/issues/3862).
- **Remediation target / Acceptance:** No log field carries error, stderr, or stack text; error text returned to clients is unaffected.

### AD-state-cross-window-local-storage: [RESOLVED · Confirmed defect · M]

- **Summary:** Every Workbench window shares one `localStorage`, but view-state stores read once and rewrote their whole value, so the last window to write erased another window's change; the Chat Portal pruned entries of Sessions this window could not see.
- **Evidence:** `createSharedLocalState` (`apps/desktop/src/renderer/src/lib/local-storage.ts`) is the one persistence primitive, merging at write time and following `storage` events; every store migrated, and the Portal keys entries by Session and prunes only Sessions on machines this window lists. The contract is in `docs/client-local-data.md`.
- **First seen:** 2026-11-08 @ d2b1d1f4d · **Last verified:** 2026-11-08 @ d2b1d1f4d
- **Resolved:** 2026-11-08 via [issue caxri#3862](https://github.com/tjx666/caxri/issues/3862).
- **Remediation target / Acceptance:** A change made in any window survives restart; single-window behavior is unchanged.

### AD-ui-composer-strip-boundary: [RESOLVED · Confirmed defect · S]

- **Summary:** A render throw in a composer strip section (plan, goal, background work, delegated Sessions, queue) replaced the whole Chat pane.
- **Evidence:** Each section of `agent-chat-composer-strip.tsx` sits in an inline `SurfaceErrorBoundary` with scope `chat-strip`; `e2e/surface-error-boundary.e2e.ts` throws in one section and asserts the transcript and message box stay mounted.
- **First seen:** 2026-11-08 @ d2b1d1f4d · **Last verified:** 2026-11-08 @ d2b1d1f4d
- **Resolved:** 2026-11-08 via [issue caxri#3862](https://github.com/tjx666/caxri/issues/3862).
- **Remediation target / Acceptance:** A strip section failure shows one inline fault row; transcript and composer stay usable.

### AD-state-mention-query-key: [RESOLVED · Confirmed defect · S]

- **Summary:** The Chat @ file mention query used a hand-written key that the `files.changed` invalidation arm never matched, so a repeated query showed a stale file list.
- **Evidence:** `agentChatMentionQueryKey` (`use-agent-chat-file-mentions.ts`) builds the key through `projectSearchQueryKey`; `invalidation-key-contract.test.ts` asserts `files.changed` invalidates it.
- **First seen:** 2026-11-08 @ d2b1d1f4d · **Last verified:** 2026-11-08 @ d2b1d1f4d
- **Resolved:** 2026-11-08 via [issue caxri#3862](https://github.com/tjx666/caxri/issues/3862).
- **Remediation target / Acceptance:** Every Renderer query key comes from the key factory and is covered by the invalidation contract.

### AD-test-skill-path-check: [RESOLVED · Coverage or observability gap · S]

- **Summary:** `documentation-check.ts` checked only `docs/`, `AGENTS.md`, and `GLOSSARY.md`, so a skill already cited a repository path that no longer existed.
- **Evidence:** `scripts/documentation-check.ts` now covers `.agents/skills/**/*.md` and `skills/**/*.md`, resolving paths relative to each skill; `scripts/__tests__/documentation-check-skills.test.ts` fails a wrong path inside a skill.
- **First seen:** 2026-11-08 @ d2b1d1f4d · **Last verified:** 2026-11-08 @ d2b1d1f4d
- **Resolved:** 2026-11-08 via [issue caxri#3862](https://github.com/tjx666/caxri/issues/3862).
- **Remediation target / Acceptance:** A stale repository path in any skill fails docs-check.

### AD-test-mobile-principal-guard: [RESOLVED · Coverage or observability gap · S]

- **Summary:** Each `mobile.*` handler checked the paired principal by hand, and some declared capabilities that a human CLI or an authorized Agent also holds, so a new method missing the check would fail no test.
- **Evidence:** `apps/server/src/core/mobile/__tests__/non-paired-principals.test.ts` calls every `mobile.*` method as non-paired principals and expects FORBIDDEN, with the owner-only and capability-pinned methods listed as explicit exceptions.
- **First seen:** 2026-11-08 @ d2b1d1f4d · **Last verified:** 2026-11-08 @ d2b1d1f4d
- **Resolved:** 2026-11-08 via [issue caxri#3862](https://github.com/tjx666/caxri/issues/3862).
- **Remediation target / Acceptance:** A new `mobile.*` method without the paired check fails the test.

### AD-state-departed-session-cleanup: [RESOLVED · Confirmed defect · S]

- **Summary:** Only this window's own delete commands released Renderer per-Session state, so a Session deleted from the phone, another window, or the CLI kept its documents, closed items, and cached queries until reload; the teardown JSDoc also claimed archive used it.
- **Evidence:** `useDepartedSessionCleanup` (`apps/desktop/src/renderer/src/features/session/departed-session-cleanup.ts`) releases state for Sessions that leave the bootstrap list, skipping Sessions of a disconnected SSH Host; command sites no longer clean up inline. `runtime-teardown.ts` JSDoc names delete and Project delete only.
- **First seen:** 2026-11-08 @ d2b1d1f4d · **Last verified:** 2026-11-08 @ d2b1d1f4d
- **Resolved:** 2026-11-08 via [issue caxri#3862](https://github.com/tjx666/caxri/issues/3862).
- **Remediation target / Acceptance:** Per-Session Renderer state is released whichever client deleted the Session.

### AD-sec-settings-write-claude-window: [RESOLVED · Confirmed defect · S]

- **Summary:** An Agent's `business:write` grant carries `settings.write`, which also opened `claudeWindow.update` and `claudeWindow.tick`; a tick can send a model request on the user's Claude account, outside the Settings patch allowlist.
- **Evidence:** Both methods now use `ownerOnlyCommandPolicy` (`packages/protocol/src/domain/claude-window/contract.ts`); `packages/protocol/src/domain/__tests__/settings-write-methods.test.ts` fails any `settings.write` method other than `settings.patch` that is not owner-only.
- **First seen:** 2026-11-06 @ 71661dad1 · **Last verified:** 2026-11-06 @ 71661dad1
- **Resolved:** 2026-11-06 via [issue caxri#3702](https://github.com/tjx666/caxri/issues/3702).
- **Remediation target / Acceptance:** No Agent-reachable capability reaches a method beyond its declared allowlist.

### AD-lifecycle-unarchive-during-park: [RESOLVED · Confirmed defect · S]

- **Summary:** Archiving awaited restore and suspension before closing the Chat, evicting resources, and scheduling worktree removal; an unarchive landing during those awaits still got all three.
- **Evidence:** `parkSessions` (`apps/server/src/domains/parking-handlers.ts`) re-reads `archivedAt` after every await for `session.archive` and skips the remaining steps; worktree removal is scheduled only while the Session is still archived. `parking-handlers.test.ts` gates `suspendSession` and unarchives mid-park.
- **First seen:** 2026-11-06 @ 71661dad1 · **Last verified:** 2026-11-06 @ 71661dad1
- **Resolved:** 2026-11-06 via [issue caxri#3702](https://github.com/tjx666/caxri/issues/3702).
- **Remediation target / Acceptance:** A Session visible again keeps its Chat, watchers, and folder.

### AD-ui-activity-portal-boundaries: [RESOLVED · Confirmed defect · S]

- **Summary:** The Activity view and the Chat portal editor had no `SurfaceErrorBoundary`, so one render throw reloaded the window, and window recovery left the sidebar in Activity mode to throw again.
- **Evidence:** `primary-sidebar.tsx` wraps `AgentActivityView` (scope `activity`, Retry plus Show Projects), `agent-chat-portal.tsx` wraps its editor (scope `portal`), and `render-crash-commands.ts` calls `leavePrimarySidebarActivityMode`. Covered by `chrome-layout.test.ts` and an activity case in `e2e/surface-error-boundary.e2e.ts`.
- **First seen:** 2026-11-06 @ 71661dad1 · **Last verified:** 2026-11-06 @ 71661dad1
- **Resolved:** 2026-11-06 via [issue caxri#3702](https://github.com/tjx666/caxri/issues/3702).
- **Remediation target / Acceptance:** A throw in either surface stays local and recoverable.

### AD-perf-delegation-keystroke-and-feed-reads: [RESOLVED · Architecture debt · M]

- **Summary:** Every human keystroke in any PTY Terminal read and parsed that Terminal's delegation records, and the delegated-Sessions feed parsed the same `record_json` rows three times per request.
- **Evidence:** Takeover marking now consults an in-memory per-Terminal owner, so steady-state keystrokes touch no SQLite; the feed reads and parses each record once per request. Both are asserted by call-counting tests under `apps/server/src/domains/agent-delegation/`.
- **First seen:** 2026-11-06 @ 71661dad1 · **Last verified:** 2026-11-06 @ 71661dad1
- **Resolved:** 2026-11-06 via [issue caxri#3702](https://github.com/tjx666/caxri/issues/3702).
- **Remediation target / Acceptance:** Zero database reads per keystroke once marks are settled; one record parse per feed request.

### AD-persist-migration-n1-coverage: [RESOLVED · Coverage or observability gap · S]

- **Summary:** `0009_delegation_notices` had no N-1 upgrade test, and nothing required one for a new migration.
- **Evidence:** `delegation-notices-migration.integration.test.ts` upgrades a pre-0009 database and checks cascade and the subject CHECK; `migration-manifest.test.ts` fails any post-baseline tag without a test declaring its `MIGRATION_TAG` (a backfill may name its predecessor's test).
- **First seen:** 2026-11-06 @ 71661dad1 · **Last verified:** 2026-11-06 @ 71661dad1
- **Resolved:** 2026-11-06 via [issue caxri#3702](https://github.com/tjx666/caxri/issues/3702).
- **Remediation target / Acceptance:** Every migration ships with its upgrade test.

### AD-docs-persistence-table-inventory: [RESOLVED · Contract drift · S]

- **Summary:** The persistence reference omitted the delegation notice, hand-back, benchmark, mobile receipt, and protocol tables with their cascade owners and retention caps, and `db/session-attention.ts` shared a file name with a model.
- **Evidence:** `persistence.md` lists them and states the top-level `db/` versus `db/models/` placement rule; `db/session-attention-marks.ts` is renamed; `persistence-reference.test.ts` fails a schema table missing from the reference or a duplicated file name.
- **First seen:** 2026-11-06 @ 71661dad1 · **Last verified:** 2026-11-06 @ 71661dad1
- **Resolved:** 2026-11-06 via [issue caxri#3702](https://github.com/tjx666/caxri/issues/3702).
- **Remediation target / Acceptance:** A new table cannot land without its reference entry.

### AD-docs-preload-environment-bridge: [RESOLVED · Contract drift · S]

- **Summary:** The IPC reference did not document the Preload `environments` bridge or the primary-window gate that Main enforces on it.
- **Evidence:** `.agents/skills/project-architecture/references/ipc.md` names `CaxriEnvironmentBridge` and `environment-method-policy.ts`.
- **First seen:** 2026-11-06 @ 71661dad1 · **Last verified:** 2026-11-06 @ 71661dad1
- **Resolved:** 2026-11-06 via [issue caxri#3702](https://github.com/tjx666/caxri/issues/3702).
- **Remediation target / Acceptance:** Every Preload bridge member appears in the reference.

### AD-ext-settlement-notice-kinds: [RESOLVED · Architecture debt · M]

- **Summary:** Each settlement notice kind's presentation, status, event, judge, and read-tracking behavior was spread across four files, so a new kind needed four coordinated edits.
- **Evidence:** `settlement-notice/kinds.ts` holds a `Record<DelegationNoticeKind, KindDescriptor>` consumed by text, delivery, service, and acknowledge; `settlement-notice-descriptors.test.ts` covers every kind.
- **First seen:** 2026-11-06 @ 71661dad1 · **Last verified:** 2026-11-06 @ 71661dad1
- **Resolved:** 2026-11-06 via [issue caxri#3702](https://github.com/tjx666/caxri/issues/3702).
- **Remediation target / Acceptance:** Adding a kind is one descriptor plus the schema union.

### AD-dup-agent-running-predicate: [RESOLVED · Confirmed defect · S]

- **Summary:** Desktop, the Server mobile dashboard, and Mobile each decided whether an Agent was running; the two mobile copies ignored compaction, so a compacting Session sorted as idle.
- **Evidence:** `isSessionAgentRunning` in `packages/protocol/src/domain/session/session-activity-group.ts` is the single predicate; dashboard and session-model tests assert compacting Sessions land in Working.
- **First seen:** 2026-11-06 @ 71661dad1 · **Last verified:** 2026-11-06 @ 71661dad1
- **Resolved:** 2026-11-06 via [issue caxri#3702](https://github.com/tjx666/caxri/issues/3702).
- **Remediation target / Acceptance:** Every client groups a Session by the same rule.

### AD-naming-delegated-session-hooks: [RESOLVED · Architecture debt · S]

- **Summary:** Two unrelated hooks, in the sidebar and in Chat, were both named `useDelegatedSessions`.
- **Evidence:** They are now `useDelegatedSessionNesting` and `useChatDelegatedSessions`.
- **First seen:** 2026-11-06 @ 71661dad1 · **Last verified:** 2026-11-06 @ 71661dad1
- **Resolved:** 2026-11-06 via [issue caxri#3702](https://github.com/tjx666/caxri/issues/3702).
- **Remediation target / Acceptance:** Each hook name identifies one owner.

### AD-dup-with-timeout: [RESOLVED · Architecture debt · S]

- **Summary:** Three `withTimeout` implementations with different timeout semantics coexisted.
- **Evidence:** `packages/utils/src/with-timeout.ts` is the only definition (resolve `undefined`, `fallback`, or `reject`) and always clears its timer; Claude callers pass `claudeTimeout`.
- **First seen:** 2026-11-06 @ 71661dad1 · **Last verified:** 2026-11-06 @ 71661dad1
- **Resolved:** 2026-11-06 via [issue caxri#3702](https://github.com/tjx666/caxri/issues/3702).
- **Remediation target / Acceptance:** One helper; inline `Promise.race` sites are out of scope.

### AD-toolchain-xterm-commit-pin: [RESOLVED · Coverage or observability gap · S]

- **Summary:** `@xterm/*` packages must be exact prereleases built from one upstream commit, but nothing enforced it.
- **Evidence:** `scripts/__tests__/workspace-dependency-contract.test.ts` requires exact versions across manifests and one installed `commit` value.
- **First seen:** 2026-11-06 @ 71661dad1 · **Last verified:** 2026-11-06 @ 71661dad1
- **Resolved:** 2026-11-06 via [issue caxri#3702](https://github.com/tjx666/caxri/issues/3702).
- **Remediation target / Acceptance:** A mixed-commit upgrade fails CI.

### AD-perf-ssh-records-full-bootstrap: [RESOLVED · Coverage or observability gap · M]

- **Summary:** Every SSH Host `state.changed` re-reads the composed snapshot, which runs a full `app.bootstrap` on this Mac and on each changed Host, while a local change uses the lighter `app.records`; the cost was unmeasured.
- **Evidence:** `readComposedSnapshot` now feeds `ComposedReadMeter` (`apps/desktop/src/renderer/src/stores/composed-read-diagnostics.ts`), which reports a `workbench-composed-read` diagnostic, logged by Main as `renderer.workbench_composed_read`, for every read at or above 250 ms and every 50th Host-triggered read, with the trigger, local and Host durations, and per-window counts. Refreshes are already coalesced to one in-flight read plus one queued, so a burst of Host events costs at most two composed reads.
- **First seen:** 2026-11-05 @ e1aae87d2 · **Last verified:** 2026-11-05 @ 575933450
- **Resolved:** 2026-11-05 via [issue caxri#3657](https://github.com/tjx666/caxri/issues/3657).
- **Remediation target / Acceptance:** The cost is now visible in the diagnostic log; reading only the changed Host is worth its design only once those records show slow `host-change` reads.

### AD-layout-density-owner-list: [RESOLVED · Coverage or observability gap · S]

- **Summary:** The directory density ratchet guarded only the hand-listed `DIRECTORY_DENSITY_OWNERS`, so a new flat filename family elsewhere grew unseen.
- **Evidence:** `scripts/__tests__/flat-family-ratchet.test.ts` scans every workspace `src` tree (`scripts/flat-family-scan.ts`) and fails a new family of six or more production modules sharing a prefix before the first hyphen (`use-` excluded). The 91 families that predate the guard are recorded in `scripts/flat-family-baseline.ts`, which only shrinks; freezing their sizes would block parallel Sessions on about 100 existing parent-name families. Local selection, CI focused scopes, the pre-commit hook, and the `guards` job run it.
- **First seen:** 2026-11-05 @ e1aae87d2 · **Last verified:** 2026-11-05 @ 575933450
- **Resolved:** 2026-11-05 via [issue caxri#3658](https://github.com/tjx666/caxri/issues/3658).
- **Remediation target / Acceptance:** A new unlisted flat family of six fails the ratchet; a recorded family that moved out or shrank must leave the list.

### AD-lifecycle-archive-worktree-restore-race: [RESOLVED · Confirmed defect · S]

- **Summary:** With `workbench.removeWorktreeOnArchive` on, restoring a Session inside the 10 s delay left its removal timer running, and a restore or another Session adopting the worktree while the removal's Git probes and backup commit ran did not stop the deletion.
- **Evidence:** `session.unarchive` withdraws the pending removal (`apps/server/src/domains/parking-handlers.ts`); `ArchivedWorktreeCleanup` re-checks archive state, binding, and other users before and during the removal, and `removeLinkedWorktree` re-proves `isStillWanted()` after the backup commit, refusing as `withdrawn`. Covered by `archive-worktree.test.ts` and `worktree-removal.integration.test.ts`.
- **First seen:** 2026-11-05 @ e1aae87d2 · **Last verified:** 2026-11-05 @ e1aae87d2
- **Resolved:** 2026-11-05 via [issue caxri#3659](https://github.com/tjx666/caxri/issues/3659).
- **Remediation target / Acceptance:** A restored or adopted worktree is never removed; the backup commit stays on its branch.

### AD-sec-ssh-seed-local-credentials: [RESOLVED · Confirmed defect · S]

- **Summary:** The first SSH Host connection copied this Mac's settings to the Host verbatim, including the Mihomo Controller secret in `environmentMonitor.mihomoRoutes`, which only this Mac uses.
- **Evidence:** `apps/desktop/src/main/ssh/seed-config.ts` strips `MAC_ONLY_CREDENTIAL_SETTINGS` with jsonc-parser edits that keep comments; `seed-config.test.ts` asserts it; `docs/ssh-host.md` states it.
- **First seen:** 2026-11-05 @ e1aae87d2 · **Last verified:** 2026-11-05 @ e1aae87d2
- **Resolved:** 2026-11-05 via [issue caxri#3659](https://github.com/tjx666/caxri/issues/3659).
- **Remediation target / Acceptance:** No Mac-only credential setting reaches the Host's seed.

### AD-test-tracked-backup-files: [RESOLVED · Coverage or observability gap · S]

- **Summary:** Three editor backup files (`db/index.ts.bak`, `agent-delegation/history/*.ts.bak`) were committed with [PR caxri#3654](https://github.com/tjx666/caxri/pull/3654), and nothing ignored such files.
- **Evidence:** The files are deleted and `.gitignore` ignores `*.bak`, `*.orig`, and `*.rej`.
- **First seen:** 2026-11-05 @ e1aae87d2 · **Last verified:** 2026-11-05 @ e1aae87d2
- **Resolved:** 2026-11-05 via [issue caxri#3659](https://github.com/tjx666/caxri/issues/3659).
- **Remediation target / Acceptance:** No tracked backup or merge-leftover file; new ones are ignored.

### AD-layout-agent-delegation-retry-family: [RESOLVED · Architecture debt · S]

- **Summary:** Eight `retry-*` modules and six tests sat flat at the `agent-delegation` domain root.
- **Evidence:** They moved into `apps/server/src/domains/agent-delegation/retry/` behind an `index.ts` barrel; `docs/agent-delegation.md` cites the new paths. The missing guard is `AD-layout-density-owner-list`.
- **First seen:** 2026-11-05 @ e1aae87d2 · **Last verified:** 2026-11-05 @ e1aae87d2
- **Resolved:** 2026-11-05 via [issue caxri#3659](https://github.com/tjx666/caxri/issues/3659).
- **Remediation target / Acceptance:** One `retry/` directory with a barrel; the domain service imports through it.

### AD-perf-renderer-hang-debugger-attach: [RESOLVED · Coverage or observability gap · S]

- **Summary:** The Renderer hang probe keeps `webContents.debugger` attached with the Debugger domain enabled for each window's lifetime; its steady-state cost and its interaction with a DevTools session were unmeasured.
- **Evidence:** Measured in a dev build: 120 s idle with the sampler attached cost Main 0.11 s and the Renderer 0.05 s of CPU, against 0.45 s and 0.06 s with it disabled, and the only steady event is one `Debugger.scriptParsed` per 2 s probe, so the lifetime attachment stays. The measurement found that a pause held by an external CDP client looked like a hang, and the timed-out capture made the sampler resume that client's next pause; `renderer-hang-stack.ts` now tracks a pause it did not request and `renderer-hang-observer.ts` skips probing while one holds.
- **First seen:** 2026-11-01 @ 39856632e · **Last verified:** 2026-11-02 @ 24375da62
- **Resolved:** 2026-11-02 via [issue caxri#3409](https://github.com/tjx666/caxri/issues/3409).
- **Remediation target / Acceptance:** Measure idle CPU and Main event volume with the probe attached, and confirm a DevTools or CDP client pause is not auto-resumed; keep or narrow the attachment from that evidence.

### AD-dup-tree-keyboard-navigation: [RESOLVED · Architecture debt · M]

- **Summary:** Each tree surface (Files, Source Control, extension tree views, the PrimarySidebar, Process Explorer, Activity) hand-rolled its own arrow-key movement, so a fix in one (ArrowRight on an empty expanded folder) did not reach the others.
- **Evidence:** `apps/desktop/src/renderer/src/lib/tree-navigation.ts` `treeNavigationTarget` resolves next, previous, first, last, parent, and firstChild over any flattened row model (`depthOf`, `isFocusable`); every tree above routes its keys through it, and `lib/tree-navigation.test.ts` covers empty folders, create fields, and truncated rows. The Editor breadcrumb picker and the path browser list one directory at a time and drill in or out by replacing the list, so they have no tree movement to share.
- **First seen:** 2026-11-01 @ 39856632e · **Last verified:** 2026-11-02 @ 3f2a6b37b
- **Resolved:** 2026-11-02 via [issue caxri#3406](https://github.com/tjx666/caxri/issues/3406).
- **Remediation target / Acceptance:** One shared navigation resolver over a flattened row model that every tree uses.

### AD-taxonomy-android-case-registration: [RESOLVED · Architecture debt · M]

- **Summary:** An Agent adding an Android Acceptance case found two registration paths, a central case table plus a dispatcher switch and the self-registration added in [PR caxri#3393](https://github.com/tjx666/caxri/pull/3393), and the self-registration directories carried Chat-era names.
- **Evidence:** Every case now lives in a group module under `scripts/mobile-android-case-definitions/`, with its handler in the same-named module under `e2e/support/mobile-android-case-handlers/`; `e2e/mobile-acceptance-scenarios.e2e.ts` only calls `executeMobileAndroidCase`. Covered by `e2e/support/mobile-android-case-registry.test.ts` and `scripts/__tests__/mobile-android-case-collector.test.ts`.
- **First seen:** 2026-11-01 @ 39856632e · **Last verified:** 2026-11-02 @ 93eec4b97
- **Resolved:** 2026-11-02 via [issue caxri#3407](https://github.com/tjx666/caxri/issues/3407).
- **Remediation target / Acceptance:** One registration path; the case table and switch are gone, and the directories and registry are named for Android cases.

### AD-perf-antigravity-sync-reads: [RESOLVED · Coverage or observability gap · M]

- **Summary:** Usage scanning and external-conversation discovery read an Antigravity conversation database through synchronous better-sqlite3 on the Server Core event loop, and the cost on a long conversation was unmeasured.
- **Evidence:** `bun run benchmark:antigravity-read` times each reader on a synthetic 50,000-step conversation (the read cap). Across three runs of 11 reads, the full read's median was 81 to 94 ms, the Usage scanner's `readAntigravityConversationUsage` 70 to 77 ms without selecting any `step_payload` (decoding every step's metadata is most of the cost), and discovery's `readAntigravityConversationHead` under 1 ms by stopping at the first prompt. A real conversation is far below the cap and the cost scales with its steps, so the remaining reads stay on the event loop; `conversation-database.test.ts` proves the narrow readers never select the columns they skip.
- **First seen:** 2026-11-01 @ 39856632e · **Last verified:** 2026-11-02 @ 67e7115a2
- **Resolved:** 2026-11-02 via [issue caxri#3408](https://github.com/tjx666/caxri/issues/3408).

### AD-perf-chat-history-transcript-cache: [RESOLVED · Confirmed defect · S]

- **Summary:** The parsed-transcript cache behind Chat history paging kept a closed Chat's full parse until its TTL, had no entry cap, and an older entry's expiry timer could drop a newer parse of the same Terminal.
- **Evidence:** `apps/server/src/domains/agent-chat/history/read.ts` caps entries at `MAX_PARSED_TRANSCRIPTS` in recency order, evicts by identity, and exports `forgetParsedTranscript`, which `ChatStates.forget` calls when a Chat closes. Covered by `history/__tests__/transcript-cache.test.ts`.
- **First seen:** 2026-11-01 @ 39856632e · **Last verified:** 2026-11-01 @ 39856632e
- **Resolved:** 2026-11-01 via [issue caxri#3405](https://github.com/tjx666/caxri/issues/3405).
- **Remediation target / Acceptance:** Close drops the parse at once, the cache stays bounded, and a stale timer never removes a newer entry.

### AD-persist-app-state-write-validation: [RESOLVED · Confirmed defect · S]

- **Summary:** `AppStateModel.set` stored values without the schema `get()` reads with, so an out-of-range write (1,001 `quitStoppedSessions`) made the cell unreadable on the next start.
- **Evidence:** `apps/server/src/domains/db/models/app-state.ts` `set()` parses with `appStateValueSchemas[key]` and throws `VALIDATION`, leaving the previous cell intact. Covered by `db/models/__tests__/app-state.test.ts`.
- **First seen:** 2026-11-01 @ 39856632e · **Last verified:** 2026-11-01 @ 39856632e
- **Resolved:** 2026-11-01 via [issue caxri#3405](https://github.com/tjx666/caxri/issues/3405).
- **Remediation target / Acceptance:** Every write passes the read schema.

### AD-ext-provider-list-copies: [RESOLVED · Architecture debt · S]

- **Summary:** The delegation provider schema, the fake development environment, and the hook-uninstall test each kept their own provider list, so adding a provider silently skipped them.
- **Evidence:** `packages/protocol/src/agent/delegation/agent-delegation-settings.ts` uses `z.enum(agentProviderIds)`; `.agents/skills/debug/scripts/fake-agent-development-environment.ts` keys a `Record<AgentProvider, ...>`; `scripts/__tests__/uninstall-agent-hooks.test.ts` iterates every provider with hooks.
- **First seen:** 2026-11-01 @ 39856632e · **Last verified:** 2026-11-01 @ 39856632e
- **Resolved:** 2026-11-01 via [issue caxri#3405](https://github.com/tjx666/caxri/issues/3405).
- **Remediation target / Acceptance:** A new provider ID fails typecheck or a test at each consumer until handled.

### AD-sec-link-preview-image-host: [RESOLVED · Confirmed defect · S]

- **Summary:** Link previews vetted the page fetch as public HTTPS but passed `og:image` through, so a public page could make the Renderer request a loopback or private host on hover.
- **Evidence:** `apps/desktop/src/main/link-previews.ts` `withPublicImage` drops an image whose host fails `isPublicHttpsUrl`. Covered by `apps/desktop/src/main/__tests__/link-previews.test.ts`; documented in `docs/agent-chat.md` and `references/security.md`.
- **First seen:** 2026-11-01 @ 39856632e · **Last verified:** 2026-11-01 @ 39856632e
- **Resolved:** 2026-11-01 via [issue caxri#3405](https://github.com/tjx666/caxri/issues/3405).
- **Remediation target / Acceptance:** No preview carries a non-public image URL.

### AD-docs-mobile-role-method-table: [RESOLVED · Contract drift · S]

- **Summary:** The mobile role method table in `docs/mobile/authorization.md` disagreed with `isMobileGatewayMethodAllowedForRole` and nothing checked it.
- **Evidence:** The table lists exact methods per role; `apps/server/src/core/mobile/__tests__/role-capabilities.test.ts` parses it and compares each role's added methods with the gateway policy.
- **First seen:** 2026-11-01 @ 39856632e · **Last verified:** 2026-11-01 @ 39856632e
- **Resolved:** 2026-11-01 via [issue caxri#3405](https://github.com/tjx666/caxri/issues/3405).
- **Remediation target / Acceptance:** A grant change without a doc change fails the parity test.

### AD-ui-popover-trigger-guard: [RESOLVED · Coverage or observability gap · S]

- **Summary:** The single-`PopoverTrigger` constraint that avoids the Base UI 1.8/1.9 `syncTriggerCount` loop lived only in `stack-baseline.md`.
- **Evidence:** `scripts/eslint-rules/single-popover-trigger.ts` (`caxri/single-popover-trigger`) reports a second or per-item trigger in Renderer `.tsx`; `scripts/__tests__/single-popover-trigger.test.ts`.
- **First seen:** 2026-11-01 @ 39856632e · **Last verified:** 2026-11-01 @ 39856632e
- **Resolved:** 2026-11-01 via [issue caxri#3405](https://github.com/tjx666/caxri/issues/3405).
- **Remediation target / Acceptance:** A second trigger under one Popover fails lint.

### AD-lifecycle-mobile-file-root-shared: [RESOLVED · Confirmed defect · S]

- **Summary:** Phone file uploads lived in one `tmpdir()` root per account, and each store sweeps entries it does not track, so a second Server (a dev worktree beside the installed app) deleted files the first Server's messages had cited.
- **Evidence:** `apps/server/src/domains/create-domain-services.ts` passes `fileDirectory: join(userDataPath, 'mobile-files')`, matching the image store. Covered by `domains/__tests__/mobile-upload-root.integration.test.ts`.
- **First seen:** 2026-11-01 @ 39856632e · **Last verified:** 2026-11-01 @ 39856632e
- **Resolved:** 2026-11-01 via [issue caxri#3405](https://github.com/tjx666/caxri/issues/3405).
- **Remediation target / Acceptance:** Upload roots are per profile.

### AD-sec-bot-memory-unbounded-read: [RESOLVED · Confirmed defect · S]

- **Summary:** Caxri Bot memory files were read whole with `readFile`, so a runaway file loaded entirely into Server Core and a FIFO at the path blocked the Bot's start; the bot domain sat outside `caxri/bounded-external-reads`.
- **Evidence:** `apps/server/src/domains/bot/workspace.ts` reads heads through `readBoundedRegularFileText(..., { oversize: 'truncate' })`; `eslint.config.ts` adds `apps/server/src/domains/bot/**`. Covered by `bot/__tests__/workspace.integration.test.ts` and `bounded-file-reader.test.ts`.
- **First seen:** 2026-11-01 @ 39856632e · **Last verified:** 2026-11-01 @ 39856632e
- **Resolved:** 2026-11-01 via [issue caxri#3405](https://github.com/tjx666/caxri/issues/3405).
- **Remediation target / Acceptance:** Reads are bounded, a non-regular file is skipped, and truncation is still noted.

### AD-lifecycle-snapshot-finalize-identity: [RESOLVED · Coverage or observability gap · S]

- **Summary:** Two finalizations of one Terminal let the first one's cleanup remove the second from `pending`, and the older capture could overwrite the newer snapshot.
- **Evidence:** `apps/server/src/domains/terminal/snapshot-persistence.ts` `finalize` chains per Terminal and deletes only its own entry. Covered by `terminal/__tests__/snapshot-persistence.integration.test.ts`.
- **First seen:** 2026-11-01 @ 39856632e · **Last verified:** 2026-11-01 @ 39856632e
- **Resolved:** 2026-11-01 via [issue caxri#3405](https://github.com/tjx666/caxri/issues/3405).
- **Remediation target / Acceptance:** Finalizations persist in call order and `pending` reports the newest.

### AD-ui-files-tree-right-empty-folder: [RESOLVED · Confirmed defect · S]

- **Summary:** ArrowRight on an expanded empty folder in the Files tree jumped to the next sibling instead of staying put.
- **Evidence:** `fileTreeNavigationTarget(..., 'firstChild')` in `resource-explorer/file-tree-rows.ts`, used by `hooks/use-file-tree-item-interactions.ts`. Covered by `file-tree-rows.test.ts` and `e2e/editor-dotfiles.e2e.ts`.
- **First seen:** 2026-11-01 @ 39856632e · **Last verified:** 2026-11-01 @ 39856632e
- **Resolved:** 2026-11-01 via [issue caxri#3405](https://github.com/tjx666/caxri/issues/3405). The shared helper across tree surfaces stays open as `AD-dup-tree-keyboard-navigation`.
- **Remediation target / Acceptance:** Focus stays on an expanded folder with no entry.

### AD-toolchain-manifest-range-drift: [RESOLVED · Coverage or observability gap · S]

- **Summary:** Nothing checked that a dependency used one range across workspace manifests; Desktop's `@tanstack/react-query` bypassed the catalog.
- **Evidence:** `scripts/__tests__/workspace-dependency-contract.test.ts` "gives each dependency one range across the workspace manifests", with the documented `apps/mobile` Expo exceptions; Desktop uses `catalog:`.
- **First seen:** 2026-11-01 @ 39856632e · **Last verified:** 2026-11-01 @ 39856632e
- **Resolved:** 2026-11-01 via [issue caxri#3405](https://github.com/tjx666/caxri/issues/3405).
- **Remediation target / Acceptance:** A divergent range or a literal for a catalog package fails the contract.

### AD-docs-context-menu-shortcut-scope: [RESOLVED · Contract drift · S]

- **Summary:** `DESIGN.md` required every context-menu shortcut hint to come from `readCommandShortcut`, although fixed row-local keys no keybinding owns stay literal.
- **Evidence:** `DESIGN.md` right-click menu rule now scopes `readCommandShortcut` to registered commands.
- **First seen:** 2026-11-01 @ 39856632e · **Last verified:** 2026-11-01 @ 39856632e
- **Resolved:** 2026-11-01 via [issue caxri#3405](https://github.com/tjx666/caxri/issues/3405).
- **Remediation target / Acceptance:** The rule matches the implementation.

### AD-lifecycle-server-stop-chain: [RESOLVED · Confirmed defect · M]

- **Summary:** One failing teardown step aborted Server Core's stop chain, so later steps (Terminal shutdown, Extension Host, lease release, log flush) never ran and the process waited on `stopped` forever.
- **Evidence:** `apps/server/src/core/server-core-stop-steps.ts` `runServerCoreStop` and `apps/server/src/domains/create-domain-services.ts` `close()` run every step through `createBestEffortTeardown` (`apps/server/src/domains/best-effort-teardown.ts`) and rethrow one `AggregateError`; `server-core.ts` rejects `stopped` on failure and `core/process.ts` finalizes the process either way. Covered by `server-core-stop-steps.integration.test.ts` and `domains/__tests__/domain-services-close.integration.test.ts`.
- **First seen:** 2026-10-31 @ b1226a6dc · **Last verified:** 2026-10-31 @ b1226a6dc
- **Resolved:** 2026-10-31 via [issue caxri#3176](https://github.com/tjx666/caxri/issues/3176).
- **Remediation target / Acceptance:** Every stop step runs even after an earlier failure, and `stopped` settles; a regression injects a failing step and asserts the later steps and the flush ran.

### AD-lifecycle-reconnect-recovery-result: [RESOLVED · Confirmed defect · M]

- **Summary:** After a Server Core restart, Desktop reported the connection as recovered even when event recovery had failed, so the window kept stale state without retrying.
- **Evidence:** `packages/client/src/state/event-client.ts` `start()` rejects when the recovery it started or joined fails; `apps/desktop/src/main/connection/server-connection.ts` drops the attachment and dispatches `reconnected` only after recovery succeeds (`apps/desktop/src/main/connection/event-recovery.ts`). Covered by the event-client and server-connection tests, including the backoff case.
- **First seen:** 2026-10-31 @ b1226a6dc · **Last verified:** 2026-10-31 @ b1226a6dc
- **Resolved:** 2026-10-31 via [issue caxri#3176](https://github.com/tjx666/caxri/issues/3176).
- **Remediation target / Acceptance:** A failed recovery surfaces as a failed connect and is retried; live-gap recoveries still never hot-loop.

### AD-lifecycle-relay-registration-deadline: [RESOLVED · Confirmed defect · S]

- **Summary:** A Relay that accepted the WebSocket but never answered registration left Mobile access stuck in "connecting" with no retry.
- **Evidence:** The Relay host connector applies `registrationTimeoutMs` (15 s) and reports the closed failure cause `registration-timeout`, added to `mobileRelayFailureSchema` in `packages/protocol/src/mobile/mobile-access-contract.ts` and to the Settings copy.
- **First seen:** 2026-10-31 @ b1226a6dc · **Last verified:** 2026-10-31 @ b1226a6dc
- **Resolved:** 2026-10-31 via [issue caxri#3176](https://github.com/tjx666/caxri/issues/3176).
- **Remediation target / Acceptance:** A silent Relay fails registration within the deadline and enters the normal reconnect backoff; covered by host-connector tests.

### AD-ui-surface-error-boundaries: [RESOLVED · Architecture debt · M]

- **Summary:** A render throw in one Chat entry, Terminal pane, Settings page, or extension view reloaded the whole window instead of failing locally.
- **Evidence:** `apps/desktop/src/renderer/src/components/surface-error-boundary.tsx` wraps the Chat pane and timeline entries, Terminal panes, Settings content, and view-container views; the editor boundary reuses it. `components/surface-fault.ts` is the accepted test seam (`security.md`); `e2e/surface-error-boundary.e2e.ts` covers containment.
- **First seen:** 2026-10-31 @ b1226a6dc · **Last verified:** 2026-10-31 @ b1226a6dc
- **Resolved:** 2026-10-31 via [issue caxri#3176](https://github.com/tjx666/caxri/issues/3176).
- **Remediation target / Acceptance:** A forced throw in each scope shows that surface's fallback while the rest of the window keeps working.

### AD-lifecycle-restore-currency-after-await: [RESOLVED · Confirmed defect · S]

- **Summary:** Terminal restore could resume work for a restore attempt that had already been superseded or aborted while it awaited the resumable Agent Session lookup.
- **Evidence:** The Terminal restore path rechecks `isCurrent()` and the abort signal after each await; covered by a new case in `restore.test.ts`.
- **First seen:** 2026-10-31 @ b1226a6dc · **Last verified:** 2026-10-31 @ b1226a6dc
- **Resolved:** 2026-10-31 via [issue caxri#3176](https://github.com/tjx666/caxri/issues/3176).
- **Remediation target / Acceptance:** A superseded restore stops at the next await boundary.

### AD-contract-request-lifetime-typing: [RESOLVED · Coverage or observability gap · S]

- **Summary:** The request-lifetime method sets were untyped strings, so a renamed or new effectful method silently fell into the wrong timeout class.
- **Evidence:** `request-lifetime.ts` builds both sets from `ServerOperation` names; `request-lifetime.test.ts` requires every durable effectful method to be either non-expiring or in an explicit short-lived allowlist.
- **First seen:** 2026-10-31 @ b1226a6dc · **Last verified:** 2026-10-31 @ b1226a6dc
- **Resolved:** 2026-10-31 via [issue caxri#3176](https://github.com/tjx666/caxri/issues/3176).
- **Remediation target / Acceptance:** Adding a method without classifying it fails the test.

### AD-contract-network-egress-inventory: [RESOLVED · Contract drift · S]

- **Summary:** `security.md` listed only HTTP egress and missed the Codex reset forecast, Mihomo Controller, and Mobile Relay connections.
- **Evidence:** `.agents/skills/project-architecture/references/security.md` lists all three with their bounds; `scripts/__tests__/network-egress-inventory.test.ts` fails when a request call site in Main, Server, or `packages/system` has no inventory entry. Injected `fetch` call sites stay outside its literal scan.
- **First seen:** 2026-10-31 @ b1226a6dc · **Last verified:** 2026-10-31 @ b1226a6dc
- **Resolved:** 2026-10-31 via [issue caxri#3176](https://github.com/tjx666/caxri/issues/3176).
- **Remediation target / Acceptance:** A new egress call site without an inventory entry fails `guards`.

### AD-sec-external-read-enforcement: [RESOLVED · Architecture debt · S]

- **Summary:** Several readers of provider-owned files used unbounded reads although the bounded reader exists, and nothing stopped new ones.
- **Evidence:** Codex cache auth, Claude rewind, and the share inbox use the bounded reader; the `caxri/bounded-external-reads` ESLint rule (`scripts/eslint-rules/bounded-external-reads.ts`) covers the Agent and external-activation directories, with justified disables for Caxri-owned files.
- **First seen:** 2026-10-31 @ b1226a6dc · **Last verified:** 2026-10-31 @ b1226a6dc
- **Resolved:** 2026-10-31 via [issue caxri#3176](https://github.com/tjx666/caxri/issues/3176).
- **Remediation target / Acceptance:** An unbounded read of an external file in the covered directories fails lint; a FIFO or oversized file is refused.

### AD-perf-preview-proxy-cap-race: [RESOLVED · Confirmed defect · S]

- **Summary:** Concurrent Mobile preview opens for different targets could each pass the listener cap check and exceed it.
- **Evidence:** The Mobile preview proxy serializes starts for distinct targets with epoch rechecks, and `open()` on a closed listener throws `UNAVAILABLE`; covered by two proxy tests.
- **First seen:** 2026-10-31 @ b1226a6dc · **Last verified:** 2026-10-31 @ b1226a6dc
- **Resolved:** 2026-10-31 via [issue caxri#3176](https://github.com/tjx666/caxri/issues/3176).
- **Remediation target / Acceptance:** Parallel opens never exceed the cap.

### AD-test-docs-check-on-rename: [RESOLVED · Coverage or observability gap · S]

- **Summary:** Renaming or deleting a file did not run `docs-check` locally, so broken doc links surfaced only in CI.
- **Evidence:** `.githooks/pre-commit` and `.agents/skills/quality-check/scripts/changed-file-guardrails.ts` run `docs-check` on Markdown changes and on any deletion or rename; `changed-file-guardrails.test.ts` covers the gating.
- **First seen:** 2026-10-31 @ b1226a6dc · **Last verified:** 2026-10-31 @ b1226a6dc
- **Resolved:** 2026-10-31 via [issue caxri#3176](https://github.com/tjx666/caxri/issues/3176).
- **Remediation target / Acceptance:** A staged rename runs `docs-check` before commit.

### AD-simplify-test-only-exports-2026-10: [RESOLVED · Architecture debt · S]

- **Summary:** CLI selectors, the Mobile performance budget, read-cache codec wrappers, and three Chat presentation helpers had only test consumers.
- **Evidence:** The modules and exports were deleted with their tests; `docs/mobile/performance.md` states the thresholds are not enforced yet.
- **First seen:** 2026-10-31 @ b1226a6dc · **Last verified:** 2026-10-31 @ b1226a6dc
- **Resolved:** 2026-10-31 via [issue caxri#3176](https://github.com/tjx666/caxri/issues/3176).
- **Remediation target / Acceptance:** No production surface exists only for tests; knip stays clean.

### AD-toolchain-duplicate-typecheck-programs: [RESOLVED · Architecture debt · S]

- **Summary:** The root `tsconfig.node.json` and `tsconfig.web.json` re-checked files that workspace programs already own, doubling typecheck work and allowing two programs to disagree.
- **Evidence:** The root programs now hold only unowned files plus the deliberate browser-typed package subsets; `docs/quality-toolchain.md` "TypeScript program ownership" records the table, and `scripts/__tests__/workspace-contract.test.ts` asserts it.
- **First seen:** 2026-10-31 @ b1226a6dc · **Last verified:** 2026-10-31 @ b1226a6dc
- **Resolved:** 2026-10-31 via [issue caxri#3176](https://github.com/tjx666/caxri/issues/3176).
- **Remediation target / Acceptance:** Each source file belongs to one program except the documented overlaps.

### AD-dup-core-method-lists: [RESOLVED · Architecture debt · S]

- **Summary:** Core-handled and forwarded method names were hand-maintained in parallel lists, so a new method needed several coordinated edits.
- **Evidence:** `core-answered-methods.ts` derives `CoreForwardedMethod` as `Exclude<ServerMethod, CoreHandledMethod>`; `service-handlers.ts` uses `satisfies Partial<DomainHandlers>`; `dispatch-types.test.ts` checks it at the type level.
- **First seen:** 2026-10-31 @ b1226a6dc · **Last verified:** 2026-10-31 @ b1226a6dc
- **Resolved:** 2026-10-31 via [issue caxri#3176](https://github.com/tjx666/caxri/issues/3176).
- **Remediation target / Acceptance:** One method list; the compiler rejects an unrouted method.

### AD-perf-archived-bootstrap-scale: [RESOLVED · Coverage or observability gap · S]

- **Summary:** Nothing measured whether the workbench bootstrap snapshot grows with archived Sessions.
- **Evidence:** `apps/server/src/domains/workbench/__tests__/snapshot-scale.test.ts` asserts under 1 KiB per archived Session and equal database call counts at 10 and 500 archived Sessions; documented in `performance.md`.
- **First seen:** 2026-10-31 @ b1226a6dc · **Last verified:** 2026-10-31 @ b1226a6dc
- **Resolved:** 2026-10-31 via [issue caxri#3176](https://github.com/tjx666/caxri/issues/3176).
- **Remediation target / Acceptance:** A bootstrap that scales with archive size fails the test.

### AD-layout-flat-family-enforcement: [RESOLVED · Architecture debt · M]

- **Summary:** Desktop Main (116 direct modules) and the Server `agent-chat` domain (96, with flat `chat-`, `claude-`, `codex-`, and `grok-` families) are still flat; they can no longer grow, but nothing has moved into family directories yet.
- **Evidence:** `scripts/directory-density-baseline.ts` records shrink-only caps for those owners, their prefix families, the Renderer `features/agent-chat` root, and every nested subdirectory below a guarded owner that reaches `DIRECTORY_DENSITY_NESTED_THRESHOLD` (12) files; `scripts/__tests__/directory-density-ratchet.test.ts` fails on growth and on an untightened shrink, and `scripts/run-ci-focused-checks.ts` routes affected and draft pull requests touching those directories to it.
- **First seen:** 2026-10-13 @ 319eab82e · **Last verified:** 2026-10-31 @ b1226a6dc
- **Recurrence 2026-10-26:** the same flat-family shape grew outside the guarded owners: about 27 `git-*` modules in the Renderer `features/editor` root and 16 `extension-tree-*` modules in `features/view-containers`. Neither directory has a density cap yet.
- **Remediation target / Acceptance:** [issue caxri#1993](https://github.com/tjx666/caxri/issues/1993): pure moves into provider and family directories, tightening the recorded caps as they land. Add caps for the two Renderer families when they move.
- **Resolved:** 2026-10-31 via [issue caxri#3176](https://github.com/tjx666/caxri/issues/3176) and [issue caxri#1993](https://github.com/tjx666/caxri/issues/1993): provider modules moved into `agent-chat/providers/<id>/`, Desktop Main prefix families and the Renderer `git-*` / `extension-tree-*` families moved into family directories, and `scripts/directory-density-baseline.ts` caps were tightened and extended to the two Renderer owners. `source-layout` documents the `providers/<id>/` convention.

### AD-toolchain-knip-entry-exports: [RESOLVED · Coverage or observability gap · S]

- **Summary:** Knip does not check unused exports from package entry barrels, so dead public exports accumulate unnoticed; nine were found and deleted by hand.
- **Evidence:** Measured with `--include-entry-exports`: 379 additional reports, mostly barrel exports in `packages/protocol`, `packages/mobile-transport`, and `packages/markdown`, plus framework default exports and extension `activate` functions. Many are likely false positives; the config is unchanged.
- **First seen:** 2026-10-21 @ d0e5f01fc · **Last verified:** 2026-10-31 @ b1226a6dc
- **Remediation target / Acceptance:** [issue caxri#2337](https://github.com/tjx666/caxri/issues/2337): triage the report with ignore rules for framework entries, then enable `includeEntryExports` when the residue is small.
- **Resolved:** 2026-10-31 via [issue caxri#3176](https://github.com/tjx666/caxri/issues/3176) and [issue caxri#2337](https://github.com/tjx666/caxri/issues/2337): the entry-export report was triaged (dead exports deleted, framework entries ignored with a reason) and the knip config enables `includeEntryExports`.

### AD-persist-delegation-collected-answers: [RESOLVED · Architecture debt · S]

- **Summary:** Capacity pruning never evicts completed delegation answers because the store cannot tell whether a caller already read them, so a long-lived profile can still fill the 1,024-record cap with completed tasks and new delegations fail with `CAPACITY`.
- **Evidence:** `pruneForAdmission` in `apps/server/src/domains/db/models/agent-delegations.ts` only removes settled records with no `answer`.
- **First seen:** 2026-10-21 @ d0e5f01fc · **Last verified:** 2026-10-31 @ b1226a6dc
- **Remediation target / Acceptance:** [issue caxri#2338](https://github.com/tjx666/caxri/issues/2338): persist a collected marker when an answer is read and let pruning remove collected records oldest first.
- **Resolved:** 2026-10-29 @ `a9624aa23` via [PR caxri#3057](https://github.com/tjx666/caxri/pull/3057): a read answer is marked collected and capacity pruning evicts collected records oldest first.

### AD-toolchain-electron-45-stable-pin: [RESOLVED · Modernization opportunity · S]

- **Summary:** Electron was pinned to the prerelease `45.0.0-beta.6` after 45.0.0 stable shipped, and docs cited Chromium 155 while the runtime was Chromium 156.
- **Evidence:** `electron` in the root `package.json` and `apps/desktop/package.json` is now `^45.0.0`; the `minimumReleaseAgeExclude` entry in `pnpm-workspace.yaml` and the prerelease exception in `stack-baseline.md` are gone; `docs/startup-performance.md` names Chromium 156.
- **First seen:** 2026-10-21 @ d0e5f01fc · **Last verified:** 2026-10-30 with the fix
- **Resolved:** 2026-10-30 via [issue caxri#2333](https://github.com/tjx666/caxri/issues/2333).

### AD-ui-render-crash-session-loop: [RESOLVED · Architecture debt · M]

- **Summary:** When a persisted Session made the Workbench throw on render, Reload restored the same Session from the Server's window record and crashed again, leaving the user no way to reach any other Session.
- **Evidence:** `apps/desktop/src/renderer/src/features/workbench/render-crash-recovery.ts` records render crashes in `sessionStorage` per window; `recovering-snapshot-source.ts` skips the recorded Session on the first snapshot read (after a second crash within a minute, or when the user chose **Reload without this Session**) and selects the next openable Session through `session.select`; `render-crash-commands.ts` wires it through the existing `configureWorkbenchSnapshotSource` seam and the `RendererRoot` boundary in `main.tsx`. Covered by `features/workbench/__tests__/render-crash-recovery.test.ts`.
- **First seen:** 2026-10-26 @ c23b63b9d · **Last verified:** 2026-10-26 with the fix
- **Resolved:** 2026-10-26 via [issue caxri#2601](https://github.com/tjx666/caxri/issues/2601). When the crashing Session is the only openable one, the window still lands on it; Terminal and Chat panes later gained pane-level boundaries (`IT-window-level-error-boundary`).

### AD-lifecycle-restore-scope-dedupe: [RESOLVED · Confirmed defect · S]

- **Summary:** Clicking Resume Agent while a Session's suspended Shell was still restoring silently dropped the request, so a detached Agent Terminal stayed Detached until a second click.
- **Evidence:** `apps/server/src/domains/terminal/restore-supervisor.ts` accepts `afterActive` for a request whose scope is wider; it waits for the active same-Session restore and then runs, instead of returning an empty result. `restore.ts` plans its operations lazily so the queued request sees the state the first restore left. Covered by `terminal/__tests__/restore-supervisor.test.ts`.
- **First seen:** 2026-10-26 @ c23b63b9d · **Last verified:** 2026-10-26 with the fix
- **Resolved:** 2026-10-26 via [issue caxri#2601](https://github.com/tjx666/caxri/issues/2601). An identical plain request is still deduplicated on purpose.

### AD-contract-legacy-store-compat: [RESOLVED · Contract drift · M]

- **Summary:** Two stores still read formats written only by unpublished builds, against the pre-release no-compatibility rule: a v1 mobile device registry silently loaded as empty, so paired phones failed to connect with no hint, and file-operation journal records without `workbenchRootProjectId` fell back to matching by Session.
- **Evidence:** `apps/server/src/core/mobile/device-registry.ts` rejects a non-v2 store with a `VALIDATION` error naming the reset step, and Server Core startup fails the same way as for a malformed store (`device-registry.test.ts`, `registry-startup.integration.test.ts`, `docs/mobile/authorization.md`). `workbenchRootProjectId` is required in `packages/protocol/src/domain/domain.ts`; `apps/server/src/domains/files/mutation-journal.ts` lost the Session fallback, and an unreadable journal fails the file operation with a reset hint (`mutation-journal.test.ts`, `files-and-paths.md`).
- **First seen:** 2026-10-26 @ c23b63b9d · **Last verified:** 2026-10-26 with the fix
- **Resolved:** 2026-10-26 via [issue caxri#2601](https://github.com/tjx666/caxri/issues/2601). The built-in snapshot whole-block replacement inside theme `upgradeThemeColors` was kept as a standing behavior, not compatibility code: a saved built-in theme follows the catalog whenever a release adds a color role ([issue caxri#2604](https://github.com/tjx666/caxri/issues/2604)).

### AD-lifecycle-mobile-observer-orphan: [RESOLVED · Confirmed defect · S]

- **Summary:** When a phone's live-Terminal observe request timed out after the Terminal Host had already registered it, nothing released the observer, so the Host kept copying output to an unread queue until the PTY exited; failed unobserves were swallowed.
- **Evidence:** `apps/server/src/core/mobile/gateway/terminal-observer.ts` sends a best-effort unobserve after a failed start or refresh, and every teardown failure is logged as `mobile_gateway.terminal_teardown_failed` with a closed reason (`packages/protocol/src/domain/logging-mobile-gateway.ts`). Covered by `gateway/__tests__/terminal-observer-teardown.test.ts`.
- **First seen:** 2026-10-26 @ c23b63b9d · **Last verified:** 2026-10-26 with the fix
- **Resolved:** 2026-10-26 via [issue caxri#2601](https://github.com/tjx666/caxri/issues/2601).

### AD-docs-preload-surface-drift: [RESOLVED · Contract drift · S]

- **Summary:** The architecture references an agent reads to judge authority listed only three of the seven Preload bridge methods, omitted the `performanceMonitorHost` global and the Benchmark and Performance Monitor windows, and did not mention the env-gated Acceptance fixtures shipped in production Main.
- **Evidence:** `.agents/skills/project-architecture/references/ipc.md`, `process-model.md`, and `security.md` now list them; `apps/desktop/src/preload/__tests__/exposed-globals.test.ts` fails when a global or bridge method changes and points back to `ipc.md`.
- **First seen:** 2026-10-26 @ c23b63b9d · **Last verified:** 2026-10-26 with the fix
- **Resolved:** 2026-10-26 via [issue caxri#2601](https://github.com/tjx666/caxri/issues/2601).

### AD-privacy-url-userinfo-redaction: [RESOLVED · Coverage or observability gap · S]

- **Summary:** Log redaction left credentials embedded in a URL (`https://user:token@host`) intact; no current path was found to log one, so this was defense in depth.
- **Evidence:** `packages/utils/src/redaction.ts` strips URL userinfo for `http(s)`, `ssh`, `git`, and `ftp(s)` URLs before the presigned-URL rule; covered by `packages/utils/src/__tests__/redaction.test.ts`.
- **First seen:** 2026-10-26 @ c23b63b9d · **Last verified:** 2026-10-26 with the fix
- **Resolved:** 2026-10-26 via [issue caxri#2601](https://github.com/tjx666/caxri/issues/2601).

### AD-test-migration-relative-fixtures: [RESOLVED · Coverage or observability gap · M]

- **Summary:** Upgrade tests built their starting database as "current version minus k" or by dropping a hand-kept list of later tables, so every new migration broke unrelated old tests.
- **Evidence:** `apps/server/src/domains/db/__tests__/pre-migration.fixture.ts` builds a database just before a named migration tag through the runner's own `executableMigrationSql`; the seven upgrade tests (`agent-chat-subagents`, `agent-chat-persistence-migration`, `session-creator`, `chat-permission-migration`, `agent-session-usage`, `terminal-surface-migration`, and `bot/__tests__/inbox`) anchor on tags. `persistence.md` states the rule. The schema-54 baseline folded every one of those migrations, so the fixture and its upgrade tests were retired with them; the `caxri/no-schema-version-offset` rule keeps the tag-anchoring requirement for the next migration.
- **First seen:** 2026-10-26 @ c23b63b9d · **Last verified:** 2026-10-26 with the fix
- **Resolved:** 2026-10-26 via [issue caxri#2601](https://github.com/tjx666/caxri/issues/2601).

### AD-layout-mobile-colocated-tests: [RESOLVED · Contract drift · S]

- **Summary:** Nine mobile tests sat beside their sources, three of them next to an existing `__tests__/`, because the placement table and the placement contract test did not cover `apps/mobile`.
- **Evidence:** The nine moved into sibling `__tests__/` directories; `scripts/__tests__/test-placement-contract.test.ts` now includes `apps/mobile/src`, and `.agents/skills/source-layout/SKILL.md` has a Mobile row.
- **First seen:** 2026-10-26 @ c23b63b9d · **Last verified:** 2026-10-26 with the fix
- **Resolved:** 2026-10-26 via [issue caxri#2601](https://github.com/tjx666/caxri/issues/2601).

### AD-persist-script-atomic-writes: [RESOLVED · Architecture debt · M]

- **Summary:** About 17 repository and skill scripts hand-rolled write-temp-then-rename beside `scripts/atomic-json.ts`, with differing durability and symlink handling, and nothing stopped a new copy.
- **Evidence:** `scripts/atomic-json.ts` gains `writeTextAtomic` (text or bytes) under `writeJsonAtomic`; every inline pair in `scripts/` and `.agents/skills/*/scripts/` now uses them. `scripts/__tests__/atomic-write-contract.test.ts` fails on a new write-then-rename or link pair outside the helper, with a one-entry allowlist for the `link(2)` publisher in `switch-worktree/scripts/repo.ts` that also fails when stale.
- **First seen:** 2026-10-26 @ c23b63b9d · **Last verified:** 2026-10-26 with the fix
- **Resolved:** 2026-10-26 via [issue caxri#2601](https://github.com/tjx666/caxri/issues/2601).

### AD-test-precommit-guard-parity: [RESOLVED · Coverage or observability gap · S]

- **Summary:** The required `guards` job ran the React Compiler coverage test and the directory-density ratchet, but the local pre-commit hook ran neither, so a violation surfaced only after a push and a CI round.
- **Evidence:** `.githooks/pre-commit` runs the density ratchet when a commit adds, deletes, or renames files and the React Compiler coverage test when Renderer sources or the compiler ledger change; `.agents/skills/quality-check/SKILL.md` documents it.
- **First seen:** 2026-10-26 @ c23b63b9d · **Last verified:** 2026-10-26 with the fix
- **Resolved:** 2026-10-26 via [issue caxri#2601](https://github.com/tjx666/caxri/issues/2601).

### AD-simplify-test-only-surface: [RESOLVED · Architecture debt · M]

- **Summary:** Some exported surface was exercised only by tests while the product used a separate copy, so a green test said nothing about shipped behavior: `config.paths` had no caller, `acceptEventSequence` and `isFileOperationCancelable` duplicated logic owned elsewhere, and `withTerminalRemovedFromLayout` and `sessionsByActivity` were dead.
- **Evidence:** `config.paths` is gone from `packages/protocol/src/registry/method-registry.ts` and the Server handlers; `acceptEventSequence` is deleted so `packages/client/src/state/event-client.ts` is the only gap-handling owner; the resource explorer hook now calls the tested `cancelRevealDelayMs` in `file-operation-state.ts`; the two dead helpers are deleted and the ordering they covered is tested on `compareSessionActivityRecency` in `packages/protocol/src/domain/__tests__/session-order.test.ts`.
- **First seen:** 2026-10-26 @ c23b63b9d · **Last verified:** 2026-10-26 with the fix
- **Resolved:** 2026-10-26 via [issue caxri#2601](https://github.com/tjx666/caxri/issues/2601).

### AD-lifecycle-multi-window-watcher-focus: [RESOLVED · Confirmed defect · M]

- **Summary:** With several windows open, focusing a window on a different Session did not rewatch, and the quit prompt could attach to the wrong window; a failed tear-off strip release left a stale strip with no trace.
- **Evidence:** `effects.ts` now also subscribes to `presence.onCurrentChange` and re-runs only the watcher step (`effects.test.ts`); the quit prompt parent is `workbenchWindows.focusedOrPrimary()` (`docs/process-model.md`); `tear-off-windows.ts` retries the strip release once and logs `window.tear_off_release_failed`, with retry and give-up tests.
- **First seen:** 2026-10-21 @ d0e5f01fc · **Last verified:** 2026-10-21 with the fix
- **Resolved:** 2026-10-21 via [issue caxri#2332](https://github.com/tjx666/caxri/issues/2332). After two failed releases the stale strip remains until next launch (no reconcile-on-restore pass).

### AD-authority-bot-owner-policy: [RESOLVED · Confirmed defect · M]

- **Summary:** Owner-only protection for bot methods lived in a hard-coded set, so a new bot method could be reachable by an Agent principal; Agent identity and cwd validation was duplicated between the known and unknown phase paths.
- **Evidence:** `MethodSpec.principal` with `ownerOnlyCommandPolicy`, read by `assertOwnerOnlyMethod`; a protocol contract test covers every Agent-reachable and control `bot.*` method; `validateAgentIdentity` and `validateAgentCwd` serve both phase paths in `server.ts` with a shared table test.
- **First seen:** 2026-10-21 @ d0e5f01fc · **Last verified:** 2026-10-21 with the fix
- **Resolved:** 2026-10-21 via [issue caxri#2332](https://github.com/tjx666/caxri/issues/2332). The two reads left owner-only are tracked as `AD-authority-owner-reads-not-project-scoped`.

### AD-persist-atomic-write-duplication: [RESOLVED · Architecture debt · M]

- **Summary:** Several modules hand-rolled temp-file-and-rename writes with different durability, and delegation import and the project search copy each had their own bounded-read or drift risk.
- **Evidence:** `atomicWriteFile` (`durable`, `file`, `none`) in `packages/system/src/filesystem/atomic-write-file.ts` now serves `atomic-file.ts`, private JSON store, process manifest, pricing, argv config, ssh config, and the CLI launcher, with a unit test; delegation import uses `readBoundedTextFile`; a contract test compares the Worker-bound server copy of the project search file with the package copy.
- **First seen:** 2026-10-21 @ d0e5f01fc · **Last verified:** 2026-10-21 with the fix
- **Resolved:** 2026-10-21 via [issue caxri#2332](https://github.com/tjx666/caxri/issues/2332), except the updater (`AD-persist-atomic-write-updates-streaming`).

### AD-persist-delegation-cap-and-repair-guards: [RESOLVED · Confirmed defect · M]

- **Summary:** Agent delegation records hit the 1024 cap permanently and rejected new tasks; the terminal-tab repair write path and the database drop list had no regression guard.
- **Evidence:** `AgentDelegationsModel.insert` prunes the oldest settled, answer-less, unlinked records before admitting a new one and removes their task directories (`reclaimPrunedDelegationFiles`), keeping the `CAPACITY` error as backstop (`docs/agent-delegation.md`); new tests pin the revision/CONFLICT behavior after a `terminalTabRepair` read and that the drop list matches the current schema tables. The schema-54 baseline replaced that list with dropping every table found in `sqlite_master`, so the list and its guard are gone.
- **First seen:** 2026-10-21 @ d0e5f01fc · **Last verified:** 2026-10-21 with the fix
- **Resolved:** 2026-10-21 via [issue caxri#2332](https://github.com/tjx666/caxri/issues/2332).

### AD-lifecycle-terminal-exit-finalize: [RESOLVED · Confirmed defect · M]

- **Summary:** If cancelling the Agent or capturing the snapshot failed when a Terminal exited naturally, the Terminal stayed shown as live.
- **Evidence:** `settleTerminalExit` in `apps/server/src/terminal-host/execution-event-projection.ts` isolates the failure and logs `terminalHost.error` phase `exit-finalize`; `projectExecutionExit` always clears state and sends `terminal.exit` without a snapshot (`runtime-generation.test.ts`). Nine unused protocol and mobile-transport exports were also deleted.
- **First seen:** 2026-10-21 @ d0e5f01fc · **Last verified:** 2026-10-21 with the fix
- **Resolved:** 2026-10-21 via [issue caxri#2332](https://github.com/tjx666/caxri/issues/2332).

### AD-contract-security-docs-and-skill-drift: [RESOLVED · Contract drift · S]

- **Summary:** Security and pairing docs omitted CLI-mediated egress, the Renderer path opener, and the accepted test seams, mis-stated mobile role changes, and the re-render audit skill recommended a Profiler test the repo does not allow.
- **Evidence:** `.agents/skills/project-architecture/references/security.md` sections "CLI-mediated egress", "Renderer-requested path opener", and "Accepted test seams"; the authorization doc now states the fixed `control` role; `react-rerender-audit/SKILL.md` step 6 rewritten; a comment explains the direct delivery of `caxriBot.inboxRequested`.
- **First seen:** 2026-10-21 @ d0e5f01fc · **Last verified:** 2026-10-21 with the fix
- **Resolved:** 2026-10-21 via [issue caxri#2332](https://github.com/tjx666/caxri/issues/2332). The role-assignment decision stays open as `AD-contract-mobile-view-reply-roles`.

### AD-release-gate-main-ci-and-density: [RESOLVED · Coverage or observability gap · M]

- **Summary:** A red main CI or a directory-density regression could merge or ship because neither the required `guards` job nor release preparation checked them.
- **Evidence:** `guards.yml` runs the density ratchet; `assertMainCiHealthy` in `prepare-release.ts` fails when the newest completed non-release `ci.yml` run on `main` failed (unit tests for failure, pass, and empty cases; rule in the `release` skill).
- **First seen:** 2026-10-21 @ d0e5f01fc · **Last verified:** 2026-10-21 with the fix
- **Resolved:** 2026-10-21 via [issue caxri#2332](https://github.com/tjx666/caxri/issues/2332). Remaining gap: `AD-release-gate-ratchet-duplication`.

### AD-lifecycle-chat-states-revision-and-pr-teardown: [RESOLVED · Confirmed defect · M]

- **Summary:** Chat state revisions lacked floors and PR settlement teardown was incomplete; the protocol directory had no density caps or placement rule.
- **Evidence:** Fixed by a concurrent agent in the same batch (F9, F17); not re-verified by this ledger pass beyond the batch report.
- **First seen:** 2026-10-21 @ d0e5f01fc · **Last verified:** 2026-10-21 with the fix
- **Resolved:** 2026-10-21 via [issue caxri#2332](https://github.com/tjx666/caxri/issues/2332).

### AD-domain-line-budget-splits: [RESOLVED · Architecture debt · M]

- **Summary:** The Server composition root interleaved the Terminal suspension, resource-monitor, and Session-parking lifecycles, so their create, start, and close steps were not discoverable from one owner.
- **Evidence:** `apps/server/src/domains/supervision-services-creation.ts` now owns Terminal suspension and the resource monitor (create, handlers, start, close, in the old order); `apps/server/src/domains/status-service-creation.ts` and `apps/server/src/domains/restore-services-creation.ts` own their slices; the Session parking handlers register together in `apps/server/src/domains/create-domain-services.ts`, which only orders slices and fixes the close order. `apps/server/src/core/__tests__/server-core-shutdown-order.integration.test.ts` covers Server Core's shutdown order around the domain close; `apps/server/src/domains/__tests__/supervision-services-creation.test.ts` pins the slice's own start and close order (suspension fully closes before the resource monitor). The sequence of slices inside the domain `close()` is still fixed by code review only.
- **First seen:** 2026-10-11 @ 0497d1310 · **Last verified:** 2026-10-21 with the fix
- **Resolved:** 2026-10-21 via the architecture debt acceptance-gap follow-up to [PR caxri#2264](https://github.com/tjx666/caxri/pull/2264), tracked by [issue caxri#1683](https://github.com/tjx666/caxri/issues/1683).

### AD-sec-project-root-identity: [RESOLVED · Confirmed defect · M]

- **Summary:** Add Project could persist a different folder than the one the user picked when the path was replaced between the pick and the create.
- **Evidence:** `apps/desktop/src/main/root-grants.ts` stores the canonical path, device, and inode captured at pick time; `apps/desktop/src/main/workbench-root-authority.ts` injects that identity as `expectedRootIdentity` and ignores any Renderer-supplied identity. Covered by `apps/desktop/src/main/__tests__/workbench-root-project-identity.test.ts`; Server Core stays the final check in `apps/server/src/domains/__tests__/project-create.integration.test.ts`.
- **First seen:** 2026-10-21 @ 403f8de9a · **Last verified:** 2026-10-21 with the fix
- **Resolved:** 2026-10-21 via [PR caxri#2264](https://github.com/tjx666/caxri/pull/2264).
- **Remediation target / Acceptance:** A replaced folder returns `PATH_DENIED`, inserts no Project, and cannot be retried with the same grant.

### AD-lifecycle-outer-provider-recovery: [RESOLVED · Confirmed defect · S]

- **Summary:** A render failure in the I18n or Query provider bypassed the crash recovery screen, leaving the Workbench on its launch layer and auxiliary windows blank.
- **Evidence:** `apps/desktop/src/renderer/src/renderer-root.tsx` puts the `ErrorBoundary` outside every provider for all four Renderer entries. Covered by `e2e/root-error-boundary.e2e.ts`.
- **First seen:** 2026-10-21 @ 403f8de9a · **Last verified:** 2026-10-21 with the fix
- **Resolved:** 2026-10-21 via [PR caxri#2264](https://github.com/tjx666/caxri/pull/2264).
- **Remediation target / Acceptance:** A provider-level failure shows the recovery screen with a working Reload in every window.

### AD-toolchain-node-types-major: [RESOLVED · Contract drift · S]

- **Summary:** `@types/node` 26 declared APIs that the shipped Node 24 runtime lacks, so code could typecheck and then fail at runtime.
- **Evidence:** Every workspace pins `@types/node` `^24`; `scripts/__tests__/toolchain-contract.test.ts` asserts the major matches `mise.toml` and that a Node 26-only builtin fails typecheck.
- **First seen:** 2026-10-21 @ 403f8de9a · **Last verified:** 2026-10-21 with the fix
- **Resolved:** 2026-10-21 via [PR caxri#2264](https://github.com/tjx666/caxri/pull/2264).
- **Remediation target / Acceptance:** Runtime and declaration majors cannot drift apart silently.

### AD-tooling-watch-ci-operands: [RESOLVED · Confirmed defect · S]

- **Summary:** `watch-ci` value flags accepted a missing, empty, or flag-like operand and fell through to Git and GitHub calls, sometimes silently watching the current branch.
- **Evidence:** `scripts/watch-ci-arguments.ts` validates every value flag in one operand reader; `scripts/__tests__/watch-ci-arguments.test.ts` asserts zero external calls for twelve invalid forms.
- **First seen:** 2026-10-21 @ 403f8de9a · **Last verified:** 2026-10-21 with the fix
- **Resolved:** 2026-10-21 via [PR caxri#2264](https://github.com/tjx666/caxri/pull/2264).
- **Remediation target / Acceptance:** Invalid operands fail before any process call.

### AD-ui-interaction-state-tokens: [RESOLVED · Architecture debt · M]

- **Summary:** Hover, selected, and focus washes were hand-mixed with `color-mix` in about 25 Renderer files with no semantic owner.
- **Evidence:** `apps/desktop/src/renderer/src/styles/theme.css` owns the `--state-*` tokens derived from theme roles, so imported themes inherit them; `DESIGN.md` documents the classes. `apps/desktop/src/renderer/__tests__/renderer-theme-contract.test.ts` fails on a new hand-mixed recipe.
- **First seen:** 2026-10-21 @ 403f8de9a · **Last verified:** 2026-10-21 with the fix
- **Resolved:** 2026-10-21 via [PR caxri#2264](https://github.com/tjx666/caxri/pull/2264).
- **Remediation target / Acceptance:** One named token per interaction-state class; surfaces may still differ in intensity.

### AD-docs-process-explorer-stop-terminal: [RESOLVED · Contract drift · S]

- **Summary:** Architecture references described the Process Explorer preload as snapshot-only although it ships a narrow `stopTerminal` action.
- **Evidence:** `.agents/skills/project-architecture/references/ipc.md`, `.agents/skills/project-architecture/references/process-model.md`, and `docs/process-explorer.md` now describe `stopTerminal` as a sender- and identifier-validated `terminal.suspend`, not a request bridge or process kill.
- **First seen:** 2026-10-21 @ 403f8de9a · **Last verified:** 2026-10-21 with the fix
- **Resolved:** 2026-10-21 via [PR caxri#2264](https://github.com/tjx666/caxri/pull/2264).
- **Remediation target / Acceptance:** References match the shipped preload without widening it.

### AD-sec-delegation-hidden-project: [RESOLVED · Contract drift · S]

- **Summary:** Delegation bootstrap reuses a hidden Project for its root and creates a Session there that Desktop never shows.
- **Evidence:** `apps/server/src/domains/db/delegation-context.ts` restores a hidden Project through `ProjectsModel.create` before creating the delegated Session; covered by `apps/server/src/domains/db/__tests__/delegation-context.test.ts`.
- **First seen:** 2026-10-11 @ 0497d1310 · **Last verified:** 2026-10-21 with the fix
- **Resolved:** 2026-10-20 @ 7850276e5 via [issue caxri#1677](https://github.com/tjx666/caxri/issues/1677)
- **Remediation target / Acceptance:** [issue caxri#1677](https://github.com/tjx666/caxri/issues/1677): unhide or refuse, with an integration test.

### AD-test-knip-before-merge: [RESOLVED · Coverage or observability gap · S]

- **Summary:** An ordinary PR that leaves an unused export can merge green and fail only on the
  post-merge `main` push.
- **Evidence:** `scripts/run-ci-focused-checks.ts` runs `--knip` in the `affected` scope, so an unused export fails before merge.
- **First seen:** 2026-10-11 @ 0497d1310 · **Last verified:** 2026-10-21 with the fix
- **Resolved:** 2026-10-20 @ 7850276e5 via [issue caxri#1679](https://github.com/tjx666/caxri/issues/1679)
- **Remediation target / Acceptance:** [issue caxri#1679](https://github.com/tjx666/caxri/issues/1679): knip in the `affected` scope or `guards`.

### AD-ui-native-title-tooltips: [RESOLVED · Contract drift · M]

- **Summary:** Native `title` attributes carried unique or truncated text (command IDs, paths, exit status) that keyboard users could not reach.
- **Evidence:** The shared Tooltip on focusable triggers now carries that text; the Terminal announces command exit status through its live region. `scripts/eslint-rules/native-title.ts` rejects a new native title outside the reasoned inventory in `scripts/eslint-rules/native-title-inventory.ts`; covered by `scripts/__tests__/native-title.test.ts`. The separate file-reference component consolidation was not revalidated here and stays with the issue.
- **First seen:** 2026-10-11 @ 0497d1310 · **Last verified:** 2026-10-21 with the fix
- **Resolved:** 2026-10-21 via [PR caxri#2264](https://github.com/tjx666/caxri/pull/2264)
- **Remediation target / Acceptance:** [issue caxri#1678](https://github.com/tjx666/caxri/issues/1678): lint rule plus one file-reference component.

### AD-domain-implementation-barrels: [RESOLVED · Architecture debt · M]

- **Summary:** Seven `index.ts` files hold 400 to 760 lines of implementation, contradicting the thin-barrel rule and seeding the pattern.
- **Evidence:** The seven `index.ts` files are re-export-only barrels over named modules such as `apps/server/src/domains/git/service.ts`; `scripts/__tests__/thin-barrels.test.ts` enforces it.
- **First seen:** 2026-10-11 @ 0497d1310 · **Last verified:** 2026-10-21 with the fix
- **Resolved:** 2026-10-21 via [PR caxri#2264](https://github.com/tjx666/caxri/pull/2264)
- **Remediation target / Acceptance:** [issue caxri#1680](https://github.com/tjx666/caxri/issues/1680): barrels export only, enforced by a structure test.

### AD-dup-chat-revision-sync: [RESOLVED · Architecture debt · M]

- **Summary:** Desktop and Mobile each implement the Agent Chat revision-chain hold, replay, and re-read logic, so a sync fix lands twice and the two clients can drift.
- **Evidence:** `packages/protocol/src/agent/agent-chat-revision-convergence.ts` owns hold, replay, gap, overflow, re-read, and dispose decisions for both clients; vectors in `packages/protocol/src/agent/__tests__/agent-chat-revision-convergence.test.ts`.
- **First seen:** 2026-10-12 @ d5dbb34f6 · **Last verified:** 2026-10-21 @ d0e5f01fc (still present)
- **Resolved:** 2026-10-21 via [PR caxri#2264](https://github.com/tjx666/caxri/pull/2264)
- **Remediation target / Acceptance:** [issue caxri#1801](https://github.com/tjx666/caxri/issues/1801): one pure revision-chain core in `packages/protocol/src/agent/` used by both clients.

### AD-layout-agent-chat-flat-feature: [RESOLVED · Architecture debt · M]

- **Summary:** `features/agent-chat` keeps 80+ files flat although `turn-*`, `task*`, and `find*` families form cohesive sub-domains, so placing and finding Chat code costs every change a directory scan.
- **Evidence:** `apps/desktop/src/renderer/src/features/agent-chat/` keeps 12 direct production modules; families live in sub-domain directories such as `turns/`, `tasks/`, `composer/`, and `find/`.
- **First seen:** 2026-10-12 @ d5dbb34f6 · **Last verified:** 2026-10-21 @ d0e5f01fc (still present)
- **Resolved:** 2026-10-21 via [PR caxri#2264](https://github.com/tjx666/caxri/pull/2264)
- **Remediation target / Acceptance:** [issue caxri#1802](https://github.com/tjx666/caxri/issues/1802): pure moves into sub-domain directories with before/after visual parity.

### AD-naming-ssh-host-identifiers: [RESOLVED · Contract drift · M]

- **Summary:** The glossary names the feature SSH Host and lists Remote as an alias to avoid in new code, yet the protocol methods are `remote.*`, Main splits the feature between `ssh/remote-*.ts` and flat `remote-*` siblings, and the doc is titled Remote SSH; Environment is used as a concept without a glossary entry.
- **Evidence:** `packages/protocol/src/desktop/ssh-host-contract.ts` exposes `sshHost.*` methods; Main owners live in `apps/desktop/src/main/ssh/`; `docs/ssh-host.md` is the living doc and `GLOSSARY.md` defines Environment. `scripts/__tests__/ssh-host-vocabulary.test.ts` rejects the retired spellings.
- **First seen:** 2026-10-13 @ 319eab82e · **Last verified:** 2026-10-21 @ d0e5f01fc (ratchet went red at that commit; restored by the [issue caxri#2332](https://github.com/tjx666/caxri/issues/2332) batch, which also moved agent-chat entries and added protocol density caps)
- **Resolved:** 2026-10-21 via [PR caxri#2264](https://github.com/tjx666/caxri/pull/2264)
- **Remediation target / Acceptance:** [issue caxri#1994](https://github.com/tjx666/caxri/issues/1994): one SSH Host vocabulary across protocol, Main modules, and docs, with Environment defined in the glossary.

### AD-simplify-shared-single-flight: [RESOLVED · Modernization opportunity · M]

- **Summary:** `SingleFlight` lived under Server domains, so Desktop Main and other owners hand-rolled dedupe and per-key serialization with diverging eviction semantics.
- **Evidence:** `packages/system/src/process/single-flight.ts` (join in-flight work) and `keyed-serial-queue.ts` (strict per-key FIFO) are now the shared primitives; Provider status, executable discovery, messaging capability probes, the external-link target probe, Session rename, mobile Terminal mutations, Chat permission switches, and `argv.jsonc` writes use them. Retained-result caches (link favicons and previews, parsed transcripts) stay specialized and say why.
- **First seen:** 2026-10-11 @ 0497d1310 · **Last verified:** 2026-10-20 with the fix
- **Resolved:** 2026-10-20 via [issue caxri#1681](https://github.com/tjx666/caxri/issues/1681).
- **Remediation target / Acceptance:** One primitive in `packages/system`.

### AD-ext-virtual-tab-descriptors: [RESOLVED · Architecture debt · M]

- **Summary:** Adding a virtual editor tab scheme needed coordinated edits in eight or nine files without an exhaustive check.
- **Evidence:** `packages/protocol/src/domain/virtual-tabs.ts` registers each scheme once; the Renderer's `virtualTabDescriptors` (`features/editor/virtual-tab-descriptors.ts`) and `VIRTUAL_TAB_SURFACES` (`editor-surface.tsx`) are `Record`s keyed by that union, so tab display, icon, surface, and status bar eligibility are looked up and a missing scheme fails typecheck. Covered by `features/editor/__tests__/virtual-tab-descriptors.test.ts`.
- **First seen:** 2026-10-11 @ 0497d1310 · **Last verified:** 2026-10-20 with the fix
- **Resolved:** 2026-10-20 via [issue caxri#1682](https://github.com/tjx666/caxri/issues/1682).
- **Remediation target / Acceptance:** One exhaustive descriptor table.

### AD-proc-chat-endpoint-identity: [RESOLVED · Contract drift · M]

- **Summary:** An Agent running on the Chat surface had no Agent Endpoint identity, so `caxri agent message send` was refused and `caxri agent delegate create` ran as the operator instead of as that Agent.
- **Evidence:** `apps/server/src/domains/agent-chat/endpoint/agent-endpoint.ts` now issues every Chat start its own Endpoint generation, with Caxri Bot role only for Caxri Bot Terminal. Covered by `apps/server/src/domains/agent-chat/endpoint/__tests__/agent-endpoint.test.ts`.
- **First seen:** 2026-10-11 @ 0497d1310 · **Last verified:** 2026-10-13 with the fix
- **Resolved:** 2026-10-13 via [issue caxri#1675](https://github.com/tjx666/caxri/issues/1675).
- **Remediation target / Acceptance:** A Chat Agent's `caxri` commands authenticate as its own Endpoint, never as the operator.

### AD-sec-main-link-fetch-trust: [RESOLVED · Contract drift · S]

- **Summary:** Rendering or hovering a transcript link made Main request the origin's favicon or the full URL without excluding loopback or private hosts, and redirects were followed; the provider status read had no body cap.
- **Evidence:** `apps/desktop/src/main/public-https-fetch.ts` vets every hop of `link-favicons.ts` and `link-previews.ts`; `packages/system/src/network/agent-provider-status.ts` reads through `packages/system/src/network/read-capped-body.ts`. Covered by `public-https-fetch.test.ts`, `link-favicons.test.ts`, `link-previews.test.ts`, and `agent-provider-status.test.ts`.
- **First seen:** 2026-10-11 @ 0497d1310 · **Last verified:** 2026-10-13 with the fix
- **Resolved:** 2026-10-13 via [issue caxri#1676](https://github.com/tjx666/caxri/issues/1676).
- **Remediation target / Acceptance:** Internal, loopback, and redirect-to-internal URLs are never requested; an oversize status page is cancelled and reported as `invalidResponse`.

### AD-proc-ssh-server-node-env: [RESOLVED · Contract drift · S]

- **Summary:** The SSH Host launch script removed only `SSH_*` variables, so a `NODE_OPTIONS` or `NODE_PATH` from the host's login shell reached the remote Server Core process, unlike the local launch path's environment allowlist.
- **Evidence:** `apps/desktop/src/main/ssh/remote-scripts.ts` launch script unsets them; `remote-scripts.test.ts` launches with both set. Terminal Host and Extension Host already used the sanitized environment.
- **First seen:** 2026-10-13 @ 319eab82e · **Last verified:** 2026-10-13 with the fix batch
- **Resolved:** 2026-10-13 via [issue caxri#1992](https://github.com/tjx666/caxri/issues/1992).
- **Remediation target / Acceptance:** The remote Server Core starts without the host's Node runtime flags.

### AD-sec-server-price-list-fetch: [RESOLVED · Coverage or observability gap · S]

- **Summary:** The Server's price-list download buffered the whole body before its 16 MiB check, was missing from the outbound-request inventory, and ran for real in E2E and Acceptance.
- **Evidence:** `apps/server/src/domains/usage/pricing.ts` `readBoundedText` and `offlinePriceListFetch`; `apps/server/src/domains/service-handlers.ts` injects it under `CAXRI_E2E=1`; `security.md` Server outbound requests.
- **First seen:** 2026-10-13 @ 319eab82e · **Last verified:** 2026-10-13 with the fix batch
- **Resolved:** 2026-10-13 via [issue caxri#1992](https://github.com/tjx666/caxri/issues/1992).
- **Remediation target / Acceptance:** An oversized body is dropped while streaming, E2E stays offline, and the inventory lists the request.

### AD-ui-local-only-predicate: [RESOLVED · Contract drift · S]

- **Summary:** The Chat composer's Files and folders picker and New Project gated local-only native pickers with `isRemote`, which treats an unknown environment as local, instead of `isLocalOnlyAvailable`.
- **Evidence:** `features/agent-chat/hooks/use-agent-chat-file-input.ts`; `features/session/session-creation-commands.ts` and its test.
- **First seen:** 2026-10-13 @ 319eab82e · **Last verified:** 2026-10-13 with the fix batch
- **Resolved:** 2026-10-13 via [issue caxri#1992](https://github.com/tjx666/caxri/issues/1992).
- **Remediation target / Acceptance:** Every local-only entry point uses `isLocalOnlyAvailable`.

### AD-sec-bot-handover-owner: [RESOLVED · Architecture debt · S]

- **Summary:** An Agent holding an `agent:control` grant could hand any Session to Caxri Bot, take one back, or list external conversations, because those methods only required the `agents.control` capability.
- **Evidence:** `apps/server/src/core/principal-project-scope.ts` `assertOwnerHandover` runs before dispatch in `apps/server/src/core/server-core.ts`; `server-core-agent-endpoint.integration.test.ts` covers the granted Agent.
- **First seen:** 2026-10-13 @ 319eab82e · **Last verified:** 2026-10-13 with the fix batch
- **Resolved:** 2026-10-13 via [issue caxri#1992](https://github.com/tjx666/caxri/issues/1992).
- **Remediation target / Acceptance:** Only Desktop and the human CLI can hand over, take back, or list conversations; a granted Agent gets `FORBIDDEN`.

### AD-ui-ssh-local-file-drop: [RESOLVED · Confirmed defect · S]

- **Summary:** Dropping a file from this Mac into a Terminal or the Chat composer of an SSH Host window inserted a local path that does not exist on the host.
- **Evidence:** `apps/desktop/src/renderer/src/lib/file-drag.ts` `isOsFileReferenceRefused`; `features/terminal/terminal-drop.ts` and `hooks/use-agent-chat-composer-input.ts` show a toast; `docs/ssh-host.md` lists the limit.
- **First seen:** 2026-10-13 @ 319eab82e · **Last verified:** 2026-10-13 with the fix batch
- **Resolved:** 2026-10-13 via [issue caxri#1992](https://github.com/tjx666/caxri/issues/1992).
- **Remediation target / Acceptance:** OS file drops are refused in SSH Host windows with an explanation; local windows are unchanged.

### AD-state-composer-window-scope: [RESOLVED · Confirmed defect · S]

- **Summary:** Composer drafts, edits, and attachments were stored under one key and one IndexedDB database shared by every window on the `file://` origin, so retention in one window pruned another window's drafts and SSH Host Terminals could collide with local ones.
- **Evidence:** `apps/desktop/src/renderer/src/features/agent-chat/composer-input/device-state/agent-chat-composer-scope.ts` scopes storage to `local`, `bot`, or `ssh:<hostIdentity>`; `SshEnvironmentState.hostIdentity` carries Main's host key.
- **First seen:** 2026-10-13 @ 319eab82e · **Last verified:** 2026-10-13 with the fix batch
- **Resolved:** 2026-10-13 via [issue caxri#1992](https://github.com/tjx666/caxri/issues/1992).
- **Remediation target / Acceptance:** Each window scope keeps its own drafts and attachments; retention never crosses scopes.

### AD-state-mobile-chat-root-follow: [RESOLVED · Confirmed defect · S]

- **Summary:** After a Session followed a new worktree, the phone's Agent Chat kept naming changed files relative to the old root.
- **Evidence:** `apps/server/src/core/mobile/gateway/subscriptions.ts` refreshes the Chat root on `workbench.changed` and sends a full `agentChat.changed` while the refresh is pending.
- **First seen:** 2026-10-13 @ 319eab82e · **Last verified:** 2026-10-13 with the fix batch
- **Resolved:** 2026-10-13 via [issue caxri#1992](https://github.com/tjx666/caxri/issues/1992).
- **Remediation target / Acceptance:** Changed-file paths follow the Session's current root.

### AD-perf-chat-history-retention: [RESOLVED · Architecture debt · S]

- **Summary:** Loading older Agent Chat history on Desktop retained every evicted item without a bound.
- **Evidence:** `apps/desktop/src/renderer/src/features/agent-chat/agent-chat-history.ts` `MAX_AGENT_CHAT_RETAINED_HISTORY_ITEMS`; `docs/agent-chat.md`.
- **First seen:** 2026-10-13 @ 319eab82e · **Last verified:** 2026-10-13 with the fix batch
- **Resolved:** 2026-10-13 via [issue caxri#1992](https://github.com/tjx666/caxri/issues/1992).
- **Remediation target / Acceptance:** Retained history stops at 5,000 items and can be loaded again on demand.

### AD-state-bot-handover-races: [RESOLVED · Confirmed defect · S]

- **Summary:** Handing the same Session to Caxri Bot twice while conversation discovery was pending recorded two hand-overs and two tasks, a hand-over accepted during the first Caxri Bot launch was overwritten, and a conversation reached through a symlinked folder created a nested Project.
- **Evidence:** `apps/server/src/domains/bot/handover.ts` decides existing Sessions after the last await; `service.ts` re-reads rows in `beforeStart`; `session/import-conversation.ts` matches the canonical folder.
- **First seen:** 2026-10-13 @ 319eab82e · **Last verified:** 2026-10-13 with the fix batch
- **Resolved:** 2026-10-13 via [issue caxri#1992](https://github.com/tjx666/caxri/issues/1992).
- **Remediation target / Acceptance:** One hand-over per Session, launches keep concurrent hand-overs, and symlinked conversations land in their existing Project.

### AD-dup-settings-copy-drift: [RESOLVED · Contract drift · S]

- **Summary:** Settings search indexed protocol English titles that said Pause while the English UI said Suspend, and eleven protocol presentation helpers had no consumer.
- **Evidence:** `packages/protocol/src/configuration/settings-spec.ts`; `features/settings/__tests__/settings-catalog-parity.test.ts`; orphan helpers removed from `packages/protocol/src/domain/` and `agent/`.
- **First seen:** 2026-10-13 @ 319eab82e · **Last verified:** 2026-10-13 with the fix batch
- **Resolved:** 2026-10-13 via [issue caxri#1992](https://github.com/tjx666/caxri/issues/1992).
- **Remediation target / Acceptance:** The settings parity test fails on any title or description drift; no orphan copy helper remains.

### AD-test-desktop-copy-parity: [RESOLVED · Coverage or observability gap · S]

- **Summary:** Main-only `desktop` strings and Desktop English counterparts of protocol helpers had no parity test, so wording or rule changes could drift silently.
- **Evidence:** `apps/desktop/src/renderer/src/i18n/__tests__/i18n.test.ts` covers the `desktop` namespace; `apps/desktop/src/renderer/src/i18n/__tests__/english-counterpart-parity.test.ts` registers 17 pairs and found two drifts, now aligned: an interrupted stop tool read `Stopped stopping` on the phone, and the `hands` Inbox kind read `Needs your hands` there but `Needs you` on Desktop; `docs/i18n.md`. Acceptance labels in `extensions/status` stay unguarded because application code cannot import an extension.
- **First seen:** 2026-10-13 @ 319eab82e · **Last verified:** 2026-10-13 with the fix batch
- **Resolved:** 2026-10-13 via [issue caxri#1992](https://github.com/tjx666/caxri/issues/1992).
- **Remediation target / Acceptance:** Every Desktop English counterpart is registered in the parity test.

### AD-deps-lobehub-ui-boundary: [RESOLVED · Contract drift · S]

- **Summary:** `@lobehub/ui` had no stack-baseline record and no import boundary, so its antd/Emotion component kit could spread through the Renderer.
- **Evidence:** `.agents/skills/project-architecture/references/stack-baseline.md` accepted runtime exception; `eslint.config.ts` Renderer `no-restricted-imports` with an i18n-only override.
- **First seen:** 2026-10-13 @ 319eab82e · **Last verified:** 2026-10-13 with the fix batch
- **Resolved:** 2026-10-13 via [issue caxri#1992](https://github.com/tjx666/caxri/issues/1992).
- **Remediation target / Acceptance:** Only `apps/desktop/src/renderer/src/i18n/` imports the library.

### AD-toolchain-release-age-exclusions: [RESOLVED · Contract drift · S]

- **Summary:** `minimumReleaseAgeExclude` kept six entries for versions no longer in the lockfile, and one entry was unpinned.
- **Evidence:** `pnpm-workspace.yaml`; `scripts/__tests__/toolchain-contract.test.ts` checks that every exclusion is exact and still resolved.
- **First seen:** 2026-10-13 @ 319eab82e · **Last verified:** 2026-10-13 with the fix batch
- **Resolved:** 2026-10-13 via [issue caxri#1992](https://github.com/tjx666/caxri/issues/1992).
- **Remediation target / Acceptance:** Stale or unpinned exclusions fail the toolchain contract.

### AD-docs-authority-and-baseline-drift: [RESOLVED · Contract drift · S]

- **Summary:** Docs omitted the SSH Host folder browser and Caxri Bot import as Project-registration authorities, claimed a granted Agent could hand over Sessions, and described the bundle baseline as current Electron 44.
- **Evidence:** `.agents/skills/project-architecture/references/security.md`; `apps/desktop/src/main/workbench-root-authority.ts` JSDoc; `docs/caxri-bot.md`; `docs/bundle-size.md`.
- **First seen:** 2026-10-13 @ 319eab82e · **Last verified:** 2026-10-13 with the fix batch
- **Resolved:** 2026-10-13 via [issue caxri#1992](https://github.com/tjx666/caxri/issues/1992).
- **Remediation target / Acceptance:** Docs match runtime authority and date the measured Electron version.

### AD-sec-bot-chat-edit-refused: [RESOLVED · Confirmed defect · S]

- **Summary:** Editing or restoring a message in Caxri Bot Chat failed because Main's Caxri Bot policy refused `agentChat.rewind`, `agentChat.restoreFiles`, and the revert confirmation, and the confirmation attached to the Workbench window.
- **Evidence:** `apps/desktop/src/main/caxri-bot-policy.ts` admits them, refuses `agentChat.fork` explicitly, and an exhaustiveness test classifies every `agentChat.*` method; `apps/desktop/src/main/request-window.ts` `requestWindowOr` parents the prompt to the requesting window.
- **First seen:** 2026-10-12 @ d5dbb34f6 · **Last verified:** 2026-10-12 with the fix batch
- **Resolved:** 2026-10-12 via [issue caxri#1795](https://github.com/tjx666/caxri/issues/1795).
- **Remediation target / Acceptance:** Edit and Restore work in Caxri Bot Chat; Fork is hidden there; the confirmation sheet opens on the window that asked.

### AD-state-fork-permission-inherit: [RESOLVED · Confirmed defect · S]

- **Summary:** A "Fork from here" Chat reset to the Project default permission and plan mode instead of keeping its source Chat's choice.
- **Evidence:** `apps/server/src/domains/session/creation.ts` `inheritChatPermission`, fed by `sourceTerminalId` from `chat-fork.ts`; covered by `service-fork.integration.test.ts`.
- **First seen:** 2026-10-12 @ d5dbb34f6 · **Last verified:** 2026-10-12 with the fix batch
- **Resolved:** 2026-10-12 via [issue caxri#1795](https://github.com/tjx666/caxri/issues/1795).
- **Remediation target / Acceptance:** A fork keeps the source Chat's stored level and plan mode and falls back to the default only when the source stored none.

### AD-diag-chat-rewind-outcome: [RESOLVED · Coverage or observability gap · S]

- **Summary:** Rewind and file-restore logs recorded success before the restart and resend finished and gave refusals no cause.
- **Evidence:** `agent_chat.rewound` is written after restart and send, refusals carry a closed `reason` and `code`, and `resendFailed` records a failed resend; `packages/protocol/src/domain/logging.ts` documents the fields.
- **First seen:** 2026-10-12 @ d5dbb34f6 · **Last verified:** 2026-10-12 with the fix batch
- **Resolved:** 2026-10-12 via [issue caxri#1795](https://github.com/tjx666/caxri/issues/1795).
- **Remediation target / Acceptance:** A failed or refused rewind is distinguishable in logs by reason.

### AD-test-chat-capability-parity: [RESOLVED · Coverage or observability gap · S]

- **Summary:** No test tied each Chat driver's declared capabilities to the methods it implements.
- **Evidence:** `apps/server/src/domains/agent-chat/__tests__/chat-drivers.test.ts` asserts parity per driver.
- **First seen:** 2026-10-12 @ d5dbb34f6 · **Last verified:** 2026-10-12 with the fix batch
- **Resolved:** 2026-10-12 via [issue caxri#1795](https://github.com/tjx666/caxri/issues/1795).
- **Remediation target / Acceptance:** A driver that declares a capability without implementing it fails the test.

### AD-owner-chat-permission-mapping: [RESOLVED · Architecture debt · S]

- **Summary:** One shared module mapped every provider's permission levels, so a provider change edited a file owned by all three.
- **Evidence:** `chat-permissions.ts` is provider-neutral; `codex-`, `claude-`, and `grok-permissions.ts` own each mapping with their own tests.
- **First seen:** 2026-10-12 @ d5dbb34f6 · **Last verified:** 2026-10-12 with the fix batch
- **Resolved:** 2026-10-12 via [issue caxri#1795](https://github.com/tjx666/caxri/issues/1795).
- **Remediation target / Acceptance:** Adding or changing a provider's levels touches only that provider's file.

### AD-perf-bot-keystroke-queries: [RESOLVED · Architecture debt · S]

- **Summary:** Caxri Bot completion notices, suspension, and launch environment re-queried Caxri Bot Session and Terminal rows on hot paths.
- **Evidence:** `apps/server/src/domains/db/bot-rows.ts` `caxriBotIdentity` and `caxriBotTerminal`; query-count tests in `bot/__tests__/completion-notice-cost.integration.test.ts` and `terminal/__tests__/bot-lookup-cost.integration.test.ts`.
- **First seen:** 2026-10-12 @ d5dbb34f6 · **Last verified:** 2026-10-12 with the fix batch
- **Resolved:** 2026-10-12 via [issue caxri#1795](https://github.com/tjx666/caxri/issues/1795).
- **Remediation target / Acceptance:** The hot paths read Caxri Bot rows at most once per call.

### AD-lifecycle-chat-composer-state-retire: [RESOLVED · Confirmed defect · S]

- **Summary:** Composer attachments, pending edits, and menu state of a closed Chat stayed in Renderer memory for the app's lifetime.
- **Evidence:** `retainAgentChatComposerState` and `retainAgentChatEdits` run beside `retainTerminalProgress` in `features/workbench/workbench.tsx`; text drafts are kept on purpose.
- **First seen:** 2026-10-12 @ d5dbb34f6 · **Last verified:** 2026-10-12 with the fix batch
- **Resolved:** 2026-10-12 via [issue caxri#1795](https://github.com/tjx666/caxri/issues/1795).
- **Remediation target / Acceptance:** Closing a Chat drops its non-draft composer state.

### AD-dup-find-bar: [RESOLVED · Architecture debt · S]

- **Summary:** Terminal search and Chat find each built their own find bar with different labels and no-match feedback.
- **Evidence:** `apps/desktop/src/renderer/src/components/find-bar.tsx` serves both; `e2e/agent-chat-find.e2e.ts` covers it.
- **First seen:** 2026-10-12 @ d5dbb34f6 · **Last verified:** 2026-10-12 with the fix batch
- **Resolved:** 2026-10-12 via [issue caxri#1795](https://github.com/tjx666/caxri/issues/1795).
- **Remediation target / Acceptance:** Both surfaces show the same labels, the same `No results` state, and disable navigation without matches.

### AD-dup-inbox-mention-picker: [RESOLVED · Architecture debt · S]

- **Summary:** The Bot Inbox `@` picker was a separate implementation with weaker keyboard and screen-reader behavior than Chat's suggestion menu.
- **Evidence:** `apps/desktop/src/renderer/src/lib/suggestion-options.ts` and `components/suggestion-list.tsx` back both menus, including `suggestionMenuKeyAction` and `aria-activedescendant`.
- **First seen:** 2026-10-12 @ d5dbb34f6 · **Last verified:** 2026-10-12 with the fix batch
- **Resolved:** 2026-10-12 via [issue caxri#1795](https://github.com/tjx666/caxri/issues/1795).
- **Remediation target / Acceptance:** Both pickers share keys, rendering, and accessibility wiring.

### AD-ui-bot-terms-icons: [RESOLVED · Contract drift · S]

- **Summary:** Caxri Bot startup badge reused "Needs you", the Inbox toggle used a generic icon, and Settings named the Peer Inbox inconsistently.
- **Evidence:** The badge reads "Waiting at startup", the toggle uses `MessageSquareWarning`, and GLOSSARY defines Peer Inbox.
- **First seen:** 2026-10-12 @ d5dbb34f6 · **Last verified:** 2026-10-12 with the fix batch
- **Resolved:** 2026-10-12 via [issue caxri#1795](https://github.com/tjx666/caxri/issues/1795).
- **Remediation target / Acceptance:** One term per concept across Caxri Bot window, Settings, and docs.

### AD-ui-bot-project-default: [RESOLVED · Confirmed defect · S]

- **Summary:** Caxri Bot Chat permission menu offered "Use as Project default", which always failed because Caxri Bot policy refuses Project writes.
- **Evidence:** `apps/desktop/src/renderer/src/features/agent-chat/agent-chat-host.ts` derives `canFork` and `canSaveProjectDefault` from the host window.
- **First seen:** 2026-10-12 @ d5dbb34f6 · **Last verified:** 2026-10-12 with the fix batch
- **Resolved:** 2026-10-12 via [issue caxri#1795](https://github.com/tjx666/caxri/issues/1795).
- **Remediation target / Acceptance:** The row is absent in Caxri Bot window and unchanged in the Workbench.

### AD-lifecycle-claude-fork-malformed: [RESOLVED · Confirmed defect · S]

- **Summary:** One malformed line in a Claude transcript made "Fork from here" fail with `Unexpected end of JSON input`, and the store read transcripts of any size.
- **Evidence:** `claude-rewind.ts` parses line by line, skips and counts malformed records (`agent_chat.forked.skippedRecords`), and refuses with `CAPACITY` above 256 MiB.
- **First seen:** 2026-10-12 @ d5dbb34f6 · **Last verified:** 2026-10-12 with the fix batch
- **Resolved:** 2026-10-12 via [issue caxri#1795](https://github.com/tjx666/caxri/issues/1795).
- **Remediation target / Acceptance:** Fork succeeds over malformed lines and refuses oversized transcripts clearly.

### AD-diag-bot-terminal-diagnostics: [RESOLVED · Coverage or observability gap · S]

- **Summary:** Terminal renderer, GPU budget, OSC 52, and resize-burst diagnostics from Caxri Bot window were dropped because Main accepted them only from the Workbench.
- **Evidence:** `apps/desktop/src/main/workbench-ipc.ts` accepts the Terminal diagnostics from both windows and tags them with a closed `window` field.
- **First seen:** 2026-10-12 @ d5dbb34f6 · **Last verified:** 2026-10-12 with the fix batch
- **Resolved:** 2026-10-12 via [issue caxri#1795](https://github.com/tjx666/caxri/issues/1795).
- **Remediation target / Acceptance:** Caxri Bot Terminal incidents appear in logs with `window: 'bot'`.

### AD-lifecycle-external-watcher-retry: [RESOLVED · Confirmed defect · S]

- **Summary:** After an external document's folder was removed and recreated, outside edits to the open file were never reported again.
- **Evidence:** `apps/desktop/src/main/external-documents/watcher.ts` keeps the watched set in Main and retries a failed watch at 1s, 5s, and 30s, then rechecks the folder's documents.
- **First seen:** 2026-10-12 @ d5dbb34f6 · **Last verified:** 2026-10-12 with the fix batch
- **Resolved:** 2026-10-12 via [issue caxri#1795](https://github.com/tjx666/caxri/issues/1795).
- **Remediation target / Acceptance:** Outside edits are reported again after the folder returns.

### AD-dup-chat-presentation-copy: [RESOLVED · Architecture debt · S]

- **Summary:** Desktop and Mobile each spelled out Chat failure and empty-state copy and built question answers separately.
- **Evidence:** Shared helpers in `packages/protocol/src/agent/` with each surface's exact strings preserved; the revision sync core remains open as AD-dup-chat-revision-sync.
- **First seen:** 2026-10-12 @ d5dbb34f6 · **Last verified:** 2026-10-12 with the fix batch
- **Resolved:** 2026-10-12 via [issue caxri#1795](https://github.com/tjx666/caxri/issues/1795).
- **Remediation target / Acceptance:** Copy and answer building have one owner.

### AD-test-protocol-test-placement: [RESOLVED · Architecture debt · S]

- **Summary:** Protocol tests sat outside the package's test layout.
- **Evidence:** Relocated beside their sources under `packages/protocol`.
- **First seen:** 2026-10-12 @ d5dbb34f6 · **Last verified:** 2026-10-12 with the fix batch
- **Resolved:** 2026-10-12 via [issue caxri#1795](https://github.com/tjx666/caxri/issues/1795).
- **Remediation target / Acceptance:** Protocol tests follow source-layout.

### AD-toolchain-pdfjs-notices: [RESOLVED · Contract drift · S]

- **Summary:** The pdf.js preview shipped without its license in the third-party notices.
- **Evidence:** `THIRD_PARTY_NOTICES` and `licenses/` include pdf.js.
- **First seen:** 2026-10-12 @ d5dbb34f6 · **Last verified:** 2026-10-12 with the fix batch
- **Resolved:** 2026-10-12 via [issue caxri#1795](https://github.com/tjx666/caxri/issues/1795).
- **Remediation target / Acceptance:** Every bundled dependency has its notice.

### AD-perf-usage-locate-every-poll: [RESOLVED · Architecture debt · M]

- **Summary:** Every Usage poll re-located every outside-Caxri transcript; [PR caxri#1658](https://github.com/tjx666/caxri/pull/1658) widened the set to every conversation on the machine.
- **Evidence:** `apps/server/src/domains/usage/service.ts` fingerprints outside scans and persists `claudeMisses`, so unchanged transcripts are not re-located.
- **First seen:** 2026-10-11 @ 0497d1310 · **Last verified:** 2026-10-12 @ d5dbb34f6
- **Resolved:** [PR caxri#1733](https://github.com/tjx666/caxri/pull/1733) (`4beabffa7`), closing [issue caxri#1585](https://github.com/tjx666/caxri/issues/1585).
- **Remediation target / Acceptance:** cache locations across polls.

### AD-lifecycle-chat-start-after-park: [RESOLVED · Confirmed defect · S]

- **Summary:** Archiving a Session or hiding its Project while its Chat was restarting or switching surface still spawned the provider in the parked Session.
- **Evidence:** `apps/server/src/domains/agent-chat/chat-states.ts` `admit` refuses a Chat whose Session is archived or whose Project is hidden, the same predicate that parks a landing PTY launch; `service-admission.integration.test.ts` covers archive and hide landing mid-restart.
- **First seen:** 2026-10-11 @ 0497d1310 · **Last verified:** 2026-10-11 with the fix batch
- **Resolved:** 2026-10-11 via [issue caxri#1667](https://github.com/tjx666/caxri/issues/1667).
- **Remediation target / Acceptance:** A restart racing archive or hide spawns the provider at most once (the original) and never in the parked Session.

### AD-sec-chat-cwd-revalidation: [RESOLVED · Confirmed defect · S]

- **Summary:** A Chat provider started in whatever the Project folder had become (a symlink to elsewhere, or a removed folder reported as `executable_not_found`), while PTY launches revalidated it.
- **Evidence:** `apps/server/src/domains/agent-chat/chat-launch.ts` `prepareChatLaunch` captures the cwd identity and revalidates it with `assertTerminalWorkingDirectory` as the last await before spawn; covered by `service-admission.integration.test.ts`.
- **First seen:** 2026-10-11 @ 0497d1310 · **Last verified:** 2026-10-11 with the fix batch
- **Resolved:** 2026-10-11 via [issue caxri#1667](https://github.com/tjx666/caxri/issues/1667).
- **Remediation target / Acceptance:** A swapped or removed folder fails the Chat start with `spawn_failed` and no spawn.

### AD-state-tree-children-view-context: [RESOLVED · Confirmed defect · S]

- **Summary:** Extension tree children requested before a Session switch could be computed for, and delivered into, the other Session's tree.
- **Evidence:** `viewContainers.treeChildren` carries `context` and `apps/server/src/core/extensions/service.ts` asserts it before and after activation and after the provider answers; mobile passes the checked context through `apps/server/src/core/mobile/panel-requests.ts`. Covered by `service-tree-children.test.ts`.
- **First seen:** 2026-10-11 @ 0497d1310 · **Last verified:** 2026-10-11 with the fix batch
- **Resolved:** 2026-10-11 via [issue caxri#1667](https://github.com/tjx666/caxri/issues/1667).
- **Remediation target / Acceptance:** A stale-context tree read rejects with `CANCELLED` and never reaches the Extension Host.

### AD-lifecycle-extension-host-restart-waiters: [RESOLVED · Confirmed defect · S]

- **Summary:** Restarting the Extension Host left callers waiting on the old startup for the 15s ready timeout and never aborted the old child's in-flight Extension API requests.
- **Evidence:** `apps/server/src/core/extensions/supervisor.ts` `retireChild` is shared by `handleExit` and `restart`; `supervisor-restart.test.ts` covers both gaps.
- **First seen:** 2026-10-11 @ 0497d1310 · **Last verified:** 2026-10-11 with the fix batch
- **Resolved:** 2026-10-11 via [issue caxri#1667](https://github.com/tjx666/caxri/issues/1667).
- **Remediation target / Acceptance:** Restart settles readiness waiters with `EXTENSION_HOST_UNAVAILABLE` and aborts old API requests immediately.

### AD-perf-favicon-unbounded-read: [RESOLVED · Confirmed defect · S]

- **Summary:** A favicon without `content-length` was buffered whole before the 32 KiB cap applied, and a failed request was cached for the life of the app.
- **Evidence:** `packages/system/src/network/read-capped-body.ts` is the one capped stream reader for favicons and link previews; `link-favicons.ts` forgets outright failures. Covered by `link-favicons.test.ts`.
- **First seen:** 2026-10-11 @ 0497d1310 · **Last verified:** 2026-10-11 with the fix batch
- **Resolved:** 2026-10-11 via [issue caxri#1667](https://github.com/tjx666/caxri/issues/1667).
- **Remediation target / Acceptance:** An oversize chunked body is cancelled early; a failed origin is retried on the next render.

### AD-perf-usage-describe-fanout: [RESOLVED · Architecture debt · S]

- **Summary:** The outside-transcript sync started one filesystem walk per transcript at once, thousands on a long history.
- **Evidence:** `apps/server/src/domains/usage/service.ts` `describeOutsideTranscripts` uses `mapWithConcurrency` with `SCAN_CONCURRENCY`; covered by the usage service test.
- **First seen:** 2026-10-11 @ 0497d1310 · **Last verified:** 2026-10-11 with the fix batch
- **Resolved:** 2026-10-11 via [issue caxri#1667](https://github.com/tjx666/caxri/issues/1667); cross-poll caching remains `AD-perf-usage-locate-every-poll`.
- **Remediation target / Acceptance:** Peak concurrent describes never exceed the cap.

### AD-ui-status-bar-virtual-tabs: [RESOLVED · Confirmed defect · S]

- **Summary:** The status bar showed file position and type for Markdown preview and Agent transcript tabs.
- **Evidence:** `apps/desktop/src/renderer/src/features/status-bar/active-file-status-target.ts` defers to `isVirtualEditorTabPath`; unit test enumerates every virtual scheme; verified over CDP on a preview tab.
- **First seen:** 2026-10-11 @ 0497d1310 · **Last verified:** 2026-10-11 with the fix batch
- **Resolved:** 2026-10-11 via [issue caxri#1667](https://github.com/tjx666/caxri/issues/1667).
- **Remediation target / Acceptance:** No virtual tab shows file status.

### AD-ui-mermaid-custom-theme-cache: [RESOLVED · Confirmed defect · S]

- **Summary:** After editing a custom theme's colors, Mermaid diagrams kept the old colors until reload.
- **Evidence:** `apps/desktop/src/renderer/src/features/preview/markdown-diagrams.ts` keys initialization and the render cache on `mermaidThemeKey(theme)`; covered by `markdown-diagrams.test.ts`.
- **First seen:** 2026-10-11 @ 0497d1310 · **Last verified:** 2026-10-11 with the fix batch
- **Resolved:** 2026-10-11 via [issue caxri#1667](https://github.com/tjx666/caxri/issues/1667).
- **Remediation target / Acceptance:** Same theme id with new colors re-initializes and misses the cache.

### AD-ui-snapshot-failure-copy: [RESOLVED · Contract drift · S]

- **Summary:** Any failed Projects-and-Sessions read, including a background refresh, said "Unable to attach to the Runtime", an internal term.
- **Evidence:** `apps/desktop/src/renderer/src/stores/workbench-snapshot-failure.ts` distinguishes load from refresh in glossary terms; `e2e/support/error-gate.ts` classifies the new copy.
- **First seen:** 2026-10-11 @ 0497d1310 · **Last verified:** 2026-10-11 with the fix batch
- **Resolved:** 2026-10-11 via [issue caxri#1667](https://github.com/tjx666/caxri/issues/1667).
- **Remediation target / Acceptance:** Load and refresh failures use distinct copy; cancellations stay silent.

### AD-test-preload-event-errors: [RESOLVED · Coverage or observability gap · S]

- **Summary:** Preload swallowed Server event-stream failures, and its IPC channel literals were not bound to the protocol constants.
- **Evidence:** `apps/desktop/src/preload/index.ts` logs event-stream failures without payloads; the literals stay (a sandboxed preload cannot load a shared chunk) but are typed against `RENDERER_ERROR_CHANNELS` and `RENDERER_DIAGNOSTIC_CHANNEL`. Covered by `preload/__tests__/index.test.ts`.
- **First seen:** 2026-10-11 @ 0497d1310 · **Last verified:** 2026-10-11 with the fix batch
- **Resolved:** 2026-10-11 via [issue caxri#1667](https://github.com/tjx666/caxri/issues/1667).
- **Remediation target / Acceptance:** A failed event stream is logged; renaming a protocol channel fails typecheck.

### AD-ext-main-owned-domain-stubs: [RESOLVED · Architecture debt · S]

- **Summary:** Every new Desktop-owned method forced a stub in `apps/server/src/domains`, and most stubs claimed Electron Main owned methods that Server Core handles itself.
- **Evidence:** `apps/server/src/domains/domain-services.ts` types `DomainHandlers` over `DomainOperation`, derived from protocol owner metadata and `desktopServerOperationIds`; `resolveDomainHandler` in `apps/server/src/core/operation-dispatcher.ts` rejects an unowned method with `CONFLICT`; `AD-ext-core-only-method-set` later removed the remaining Core-handled stubs. Covered by `operation-dispatcher.test.ts`.
- **First seen:** 2026-10-11 @ 0497d1310 · **Last verified:** 2026-10-11 with the fix batch
- **Resolved:** 2026-10-11 via [issue caxri#1667](https://github.com/tjx666/caxri/issues/1667).
- **Remediation target / Acceptance:** Adding a Desktop-owned method typechecks with no edit under `apps/server/src/domains`.

### AD-toolchain-agent-doc-drift: [RESOLVED · Contract drift · S]

- **Summary:** Skills and docs disagreed with the toolchain: an 800-line split threshold against the 600-line ratchet, knip claimed on every PR, a fully self-hosted CI, an "LRU" link cache, and Chat claimed to share the PTY Agent environment.
- **Evidence:** `source-layout`, `quality-check`, and `pull-request` skills; `docs/quality-toolchain.md`, `docs/ci-performance.md`, and `docs/agent-chat.md`; `security.md` lists Main's outbound requests and the delegation bootstrap.
- **First seen:** 2026-10-11 @ 0497d1310 · **Last verified:** 2026-10-11 with the fix batch
- **Resolved:** 2026-10-11 via [issue caxri#1667](https://github.com/tjx666/caxri/issues/1667).
- **Remediation target / Acceptance:** Each statement matches the cited script or workflow.

### AD-lifecycle-chat-closed-queue-respawn: [RESOLVED · Confirmed defect · S]

- **Summary:** Closing a Chat while messages were still queued behind its startup could launch a new, invisible provider for the deleted Terminal, inflating the live count and keeping Server Core from its idle exit.
- **Evidence:** `apps/server/src/domains/agent-chat/chat-states.ts:172` admits a send against the current state and Terminal row at entry and again at the queue head (`apps/server/src/domains/agent-chat/service.ts` `enqueueOn()`), so a retired state or a deleted row rejects instead of starting; `apps/server/src/domains/agent-chat/__tests__/service-admission.integration.test.ts` covers queued sends across close and row deletion.
- **First seen:** 2026-10-10 @ daf68990 · **Last verified:** 2026-10-10 @ c0046f78c with the fix batch
- **Resolved:** 2026-10-10 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** Three or more queued sends followed by close and row deletion spawn the provider at most once and leave `liveCount()` at zero.

### AD-lifecycle-chat-detach-relaunch: [RESOLVED · Contract drift · M]

- **Summary:** After a Session was detached for another client, merely reading its Chat relaunched the provider and resumed the same Agent Session the external client was using.
- **Evidence:** `apps/server/src/domains/agent-chat/chat-states.ts:207-219` records a requested stop during detach as `detached`; `read()` no longer starts a detached Chat, sends reject with UNAVAILABLE, and `session.resume` clears the marker (`apps/server/src/domains/create-domain-services.ts:536`). `apps/server/src/domains/__tests__/session-detach-chat.integration.test.ts` covers detach, read, send, and resume.
- **First seen:** 2026-10-10 @ daf68990 · **Last verified:** 2026-10-10 @ c0046f78c with the fix batch
- **Resolved:** 2026-10-10 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** Detach persists a durable marker; read and send never relaunch it; only `session.resume` or an explicit restart clears it.

### AD-env-inherited-allowlist-split: [RESOLVED · Confirmed defect · S]

- **Summary:** Launching Caxri from a shell with proxy or custom CA variables stripped them at the Server Core hop, so Agent Chats, Git, and naming processes lost network access; per-provider state keys also had four drifting copies.
- **Evidence:** `packages/protocol/src/agent/agent-process-environment.ts` owns `AGENT_STATE_ENVIRONMENT_KEYS` and `INHERITED_PROCESS_ENVIRONMENT_KEYS`; `packages/client/src/supervise/launch.ts` and `packages/system/src/process/environment.ts` both read the shared list, with the latter covered by `packages/system/src/process/__tests__/environment.test.ts`.
- **First seen:** 2026-10-10 @ daf68990 · **Last verified:** 2026-10-10 @ c0046f78c with the fix batch
- **Resolved:** 2026-10-10 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** Both hops import one inherited allowlist; the provider-state table remains exhaustive by type.

### AD-lifecycle-dispatch-archive-race: [RESOLVED · Confirmed defect · S]

- **Summary:** Archiving a Session while an Agent was being dispatched into it could insert and start the Agent in the archived Session, where it kept running out of sight.
- **Evidence:** `apps/server/src/domains/db/agent-dispatch-terminal.ts:24` rechecks the archive inside the insert transaction, and `apps/server/src/domains/agent-dispatch/service.ts:380-389` rechecks after the resume wait; `apps/server/src/domains/agent-dispatch/__tests__/service.test.ts` covers both windows.
- **First seen:** 2026-10-10 @ daf68990 · **Last verified:** 2026-10-10 @ c0046f78c with the fix batch
- **Resolved:** 2026-10-10 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** A dispatch racing an archive fails with CONFLICT and never inserts a Terminal into the archived Session.

### AD-persist-hook-config-symlink-replace: [RESOLVED · Confirmed defect · S]

- **Summary:** Installing or repairing Agent hooks replaced a symlinked provider settings file (for example one managed by a dotfiles repository) with a standalone copy, silently detaching it from its source.
- **Evidence:** `apps/server/src/domains/atomic-file.ts:49` `atomicWriteUserConfig` writes through a final symlink and keeps the target's mode; `apps/server/src/domains/agents/hooks/manager.ts:467` uses it. `apps/server/src/domains/agents/hooks/__tests__/manager-symlink.integration.test.ts` and `apps/server/src/domains/__tests__/atomic-file-user-config.test.ts` cover the link, dangling link, and non-regular target.
- **First seen:** 2026-10-10 @ daf68990 · **Last verified:** 2026-10-10 @ c0046f78c with the fix batch
- **Resolved:** 2026-10-10 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** Hook installation edits the link target in place; a dangling link fails with CONFLICT instead of creating a file.

### AD-privacy-diagnostic-settings-denylist: [RESOLVED · Confirmed defect · S]

- **Summary:** Export Diagnostics copied settings verbatim except for a denylist, so private delegation instructions and a split `--api-key <value>` launch argument reached the bundle.
- **Evidence:** `apps/server/src/domains/diagnostic-settings.ts:22-25` projects every `AppSettings` key through a mapped-type allowlist; free text exports only its length, and argv and command lines go through `redactArgv` and `redactCommandLine` (`packages/utils/src/redaction.ts:79-91`), which Process Explorer now shares.
- **First seen:** 2026-10-10 @ daf68990 · **Last verified:** 2026-10-10 @ c0046f78c with the fix batch
- **Resolved:** 2026-10-10 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** A new settings key without a declared projection is a type error; the export never contains free-text instructions or flag-pair secrets.

### AD-lifecycle-chat-process-group-reap: [RESOLVED · Confirmed defect · S]

- **Summary:** When a Chat provider exited or crashed on its own, background tools the Agent had started (a dev server, a watcher) survived in its process group, and stopping a Chat could wait on stdio a surviving member held open.
- **Evidence:** `apps/server/src/domains/agent-chat/provider-process.ts` `reapGroup` reaps the group as soon as the leader exits and bounds `terminate()`; `apps/server/src/domains/agent-chat/__tests__/provider-process.integration.test.ts` covers self-exit, a TERM-ignoring member, and a held stdout.
- **First seen:** 2026-10-10 @ daf68990 (independent verification) · **Last verified:** 2026-10-10 @ c0046f78c with the fix batch
- **Resolved:** 2026-10-10 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** No provider group member outlives the leader by more than two grace periods, and termination never waits on a surviving member's stdio.

### AD-lifecycle-archive-launch-race: [RESOLVED · Confirmed defect · S]

- **Summary:** Archiving a Session while one of its Terminals was still starting (a restore on selection, a slow shell, or an Agent launch) left that PTY running unseen in the archived Session, counted by the close prompt, with nothing left to suspend it.
- **Evidence:** `apps/server/src/domains/parking-handlers.ts` `parkSessions` awaits in-flight restores before suspending, and `apps/server/src/domains/terminal/suspension.ts` `parkLaunch` parks a Terminal whose Host start lands after its Session was archived or its Project hidden; `apps/server/src/domains/__tests__/session-archive-launch.integration.test.ts` covers both windows.
- **First seen:** 2026-10-10 @ c0046f78c (fix-batch verification) · **Last verified:** 2026-10-11 with the fix batch
- **Resolved:** 2026-10-11 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** A Host start that answers after the archive ends `suspended` with no live process.

### AD-lifecycle-project-hide-chats: [RESOLVED · Confirmed defect · S]

- **Summary:** Hiding a Project suspended its PTYs but left its Agent Chats running, still counted by the close prompt and Server Core's idle-exit check.
- **Evidence:** `apps/server/src/domains/project/hiding-handlers.ts` routes `project.hide` through the shared `parkSessions` under the Project and Session locks; `project-hiding.integration.test.ts` asserts the live count drops to zero.
- **First seen:** 2026-10-10 @ c0046f78c (fix-batch verification) · **Last verified:** 2026-10-11 with the fix batch
- **Resolved:** 2026-10-11 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** Archive and hide share one parking path, so neither leaves a process the other stops.

### AD-diag-git-cancel-as-exit: [RESOLVED · Coverage or observability gap · S]

- **Summary:** An aborted Git command was logged at warn as `git.command_failed reason=exit` and surfaced as a Git failure, misleading Logs triage during fast Source Control navigation.
- **Evidence:** `apps/server/src/domains/git/errors.ts` classifies it as `cancelled`, logs it at debug, and maps it to `CANCELLED`; `command-failure-log.integration.test.ts` covers it.
- **First seen:** 2026-10-10 @ c0046f78c (fix-batch verification) · **Last verified:** 2026-10-11 with the fix batch
- **Resolved:** 2026-10-11 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** A cancellation never reads as a Git exit failure.

### AD-perf-archived-session-caches: [RESOLVED · Architecture debt · S]

- **Summary:** Archiving a Session kept its Git trackers, watchers, and snapshots alive, and those references could bypass the 16-watcher LRU cap.
- **Evidence:** `apps/server/src/domains/parking-handlers.ts` `parkSessions` evicts the parked Sessions' caches on archive and Project hide; `apps/server/src/domains/__tests__/session-archive-caches.integration.test.ts` covers it.
- **First seen:** 2026-10-10 @ daf68990 · **Last verified:** 2026-10-10 @ c0046f78c with the fix batch
- **Resolved:** 2026-10-10 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** Archive releases every per-Session cache entry; restore rebuilds them on demand.

### AD-domain-flat-family-modules: [RESOLVED · Architecture debt · M]

- **Summary:** `apps/server/src/domains/` accumulated flat file families beside same-named domain directories, and nothing stopped new ones.
- **Evidence:** `apps/server/src/domains/__tests__/structure.test.ts` adds two ratchets with frozen allowlists (`preexistingFlatModulesBesideTheirDomain`, `preexistingFlatFamilyModules`), and `.agents/skills/project-architecture/references/packages.md` states the placement rule. Folding the frozen families into directories is a separate follow-up.
- **First seen:** 2026-10-10 @ daf68990 · **Last verified:** 2026-10-10 @ c0046f78c with the fix batch
- **Resolved:** 2026-10-10 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620) (ratchet; existing families tracked separately).
- **Remediation target / Acceptance:** A new flat module beside its domain directory, or a new flat family without a base, fails the structure test.

### AD-ext-provider-silent-fallback: [RESOLVED · Architecture debt · M]

- **Summary:** A new provider compiled cleanly but silently inherited another provider's usage parser, context-cache inspector, hook turn key, and mobile timeline support.
- **Evidence:** Exhaustive `Record<AgentProvider, ...>` tables in `apps/server/src/domains/usage/parsers.ts`, `apps/server/src/domains/agents/context-cache.ts`, `apps/server/src/domains/agents/hooks/bridge.ts` (`HOOK_TURN_ID_KEYS`), and `apps/mobile/src/features/sessions/session-ui-state.ts` (`CONVERSATION_TIMELINE_PROVIDERS`).
- **First seen:** 2026-10-10 @ daf68990 · **Last verified:** 2026-10-10 @ c0046f78c with the fix batch
- **Resolved:** 2026-10-10 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** Adding a provider ID fails typecheck until each table declares its behavior.

### AD-test-chat-driver-catalog-parity: [RESOLVED · Coverage or observability gap · S]

- **Summary:** Chat support was declared in both the provider catalog and the driver table with no parity check, and a mismatch surfaced as a misleading `spawn_failed`.
- **Evidence:** `apps/server/src/domains/agent-chat/__tests__/chat-drivers.test.ts` locks the driver table to the catalog's Chat-capable providers.
- **First seen:** 2026-10-10 @ daf68990 · **Last verified:** 2026-10-10 @ c0046f78c with the fix batch
- **Resolved:** 2026-10-10 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** The two declarations cannot diverge without a failing test.

### AD-owner-duplicate-trash: [RESOLVED · Architecture debt · S]

- **Summary:** Move to Trash had two complete implementations, and the Server one was reachable only from tests.
- **Evidence:** The Server path is gone from `apps/server/src/core/desktop-router.ts` and `packages/protocol/src/transport/local-transport.ts`; Main's `files.trash` is the only owner.
- **First seen:** 2026-10-10 @ daf68990 · **Last verified:** 2026-10-10 @ c0046f78c with the fix batch
- **Resolved:** 2026-10-10 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** One Trash implementation, owned by Main.

### AD-sec-hand-written-bounded-reads: [RESOLVED · Architecture debt · M]

- **Summary:** Several user-file reads reimplemented the bounded reader by hand, and some opened without `O_NONBLOCK`, so a FIFO at that path hung the read.
- **Evidence:** `packages/system/src/filesystem/bounded-file-reader.ts` (then under Server domains) gains `symlinks` and `inspect` options; `config/source.ts`, `claude/metadata-cache.ts`, `grok/state.ts`, `core/extensions/discovery.ts`, `catalog.ts`, and `core/private-json-store.ts` now use it, with FIFO tests.
- **First seen:** 2026-10-10 @ daf68990 · **Last verified:** 2026-10-10 @ c0046f78c with the fix batch
- **Resolved:** 2026-10-10 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Changed-shape recurrence:** 2026-10-21 @ 403f8de9a, the Chat image picker in Desktop Main read with `stat` then `readFile`. Fixed in [PR caxri#2264](https://github.com/tjx666/caxri/pull/2264): the reader moved to `packages/system/src/filesystem/bounded-file-reader.ts` and `apps/desktop/src/main/agent-chat/path-picker.ts` uses it; covered by `apps/desktop/src/main/agent-chat/__tests__/path-picker.test.ts`.
- **Changed-shape recurrence:** 2026-10-26 @ c23b63b9d, live usage read the Claude subagent `.meta.json` with no size cap (Chat reads the same file under 64 KiB), the Grok `.cwd` marker had two hand-written readers, and Project Status and four Acceptance fixtures read by hand. Fixed via [issue caxri#2601](https://github.com/tjx666/caxri/issues/2601): `readClaudeSubagentToolUseId` and `readGrokCwdMarker` in the provider `paths.ts` modules serve every caller, `project-status/external.ts` uses the shared reader, and `apps/desktop/src/main/acceptance/fixture-io.ts` owns fixture command reads and receipt appends (`usage/__tests__/live-usage.test.ts`). The CLI, `@caxri/client`, and `@caxri/agent-skills` copies need a package-dependency decision: [issue caxri#2605](https://github.com/tjx666/caxri/issues/2605). Readers that check identity or TOCTOU, and the Worker-bundled copy, stay on purpose.
- **Remediation target / Acceptance:** A FIFO at any migrated path fails fast as a non-regular file.

### AD-lifecycle-quit-prompt-parent: [RESOLVED · Confirmed defect · S]

- **Summary:** Quitting with unsent review comments showed a detached app-modal dialog instead of a sheet on the Workbench window, because the prompt captured `mainWindow` before it was assigned.
- **Evidence:** `apps/desktop/src/main/app-quit.ts` `createAppQuitPromptOptions(dialog, getWindow)` resolves the window at prompt time; `apps/desktop/src/main/__tests__/app-quit.test.ts` covers it.
- **First seen:** 2026-10-10 @ daf68990 · **Last verified:** 2026-10-10 @ c0046f78c with the fix batch
- **Resolved:** 2026-10-10 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** The quit prompt attaches to the current Workbench window.

### AD-privacy-git-failure-log: [RESOLVED · Contract drift · S]

- **Summary:** `git.command_failed` promised no paths or refs but logged the full argv and stderr.
- **Evidence:** `apps/server/src/domains/git/command.ts`, `git/pull-request-merge.ts`, and `git/github.ts` log closed reason, exit code, and signal fields only; `apps/server/src/domains/git/__tests__/command-failure-log.integration.test.ts` covers it.
- **First seen:** 2026-10-10 @ daf68990 · **Last verified:** 2026-10-10 @ c0046f78c with the fix batch
- **Resolved:** 2026-10-10 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** A failing Git command's log carries no argv, path, ref, or stderr text.

### AD-persist-schema-migration-drift-guard: [RESOLVED · Coverage or observability gap · S]

- **Summary:** Nothing detected a `schema.ts` change without its generated migration, while the schema comment claimed it was enforced.
- **Evidence:** `apps/server/src/domains/db/__tests__/schema-migration-drift.test.ts` diffs the schema against the migration snapshot in memory through `drizzle-kit/api`.
- **First seen:** 2026-10-10 @ daf68990 · **Last verified:** 2026-10-10 @ c0046f78c with the fix batch
- **Resolved:** 2026-10-10 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** A schema edit without its migration fails the unit suite.

### AD-contract-external-document-read-only: [RESOLVED · Contract drift · S]

- **Summary:** Architecture references and ADR 0007 still described an external document as a read-only snapshot after it became saveable and able to open a Terminal whose cwd persists.
- **Evidence:** [ADR 0013](adr/0013-editable-external-documents.md) amends ADR 0007; `.agents/skills/project-architecture/references/security.md` and `product-model.md` describe the registry authority and the persisted cwd.
- **First seen:** 2026-10-10 @ daf68990 · **Last verified:** 2026-10-10 @ c0046f78c with the fix batch
- **Resolved:** 2026-10-10 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** Every reference matches shipped external-document behavior.

### AD-contract-project-registration-authorities: [RESOLVED · Contract drift · S]

- **Summary:** The security reference omitted two Project registration authorities: mobile `project.add` and Caxri Bot system Project.
- **Evidence:** `.agents/skills/project-architecture/references/security.md` lists every path that registers a Project.
- **First seen:** 2026-10-10 @ daf68990 · **Last verified:** 2026-10-10 @ c0046f78c with the fix batch
- **Resolved:** 2026-10-10 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** A new registration path has one named home to be added to.

### AD-ext-mobile-provider-labels: [RESOLVED · Contract drift · S]

- **Summary:** Mobile showed "Grok" from three hand-written label tables while Desktop showed the catalog's "Grok Build".
- **Evidence:** `apps/mobile/src/features/sessions/session-row-model.ts`, `new-session-model.ts`, and `apps/mobile/src/features/agent-chat/agent-chat-model.ts` read `agentProviderCatalog[kind].displayName`.
- **First seen:** 2026-10-10 @ daf68990 · **Last verified:** 2026-10-10 @ c0046f78c with the fix batch
- **Resolved:** 2026-10-10 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** Mobile and Desktop show the same provider names.

### AD-contract-cli-skill-providers: [RESOLVED · Contract drift · S]

- **Summary:** The CLI reference said skill installation supported only Codex and Claude after Grok Build was added.
- **Evidence:** `.agents/skills/project-architecture/references/cli.md` points at `packages/agent-skills/src/provider-policy.ts` as the provider list.
- **First seen:** 2026-10-10 @ daf68990 · **Last verified:** 2026-10-10 @ c0046f78c with the fix batch
- **Resolved:** 2026-10-10 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** The reference names the owning policy instead of a copied list.

### AD-ui-bot-editable-shortcuts: [RESOLVED · Contract drift · S]

- **Summary:** Caxri Bot window hand-copied which Terminal commands run inside editable fields, with no parity test.
- **Evidence:** `apps/desktop/src/renderer/src/features/caxri-bot/bot-shortcuts.ts` exports `BOT_KEYBOARD_COMMANDS`, locked by `bot-shortcuts.test.ts`.
- **First seen:** 2026-10-10 @ daf68990 · **Last verified:** 2026-10-10 @ c0046f78c with the fix batch
- **Resolved:** 2026-10-10 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** A drift between the copy and the command catalog fails the test.

### AD-toolchain-mobile-ts6: [RESOLVED · Contract drift · S]

- **Summary:** Mobile typechecks with TypeScript 6, which the toolchain references did not describe.
- **Evidence:** `.agents/skills/project-architecture/references/stack-baseline.md` and `electron-toolchain.md` document the Expo exception; `scripts/__tests__/toolchain-contract.test.ts` asserts it.
- **First seen:** 2026-10-10 @ daf68990 · **Last verified:** 2026-10-10 @ c0046f78c with the fix batch
- **Resolved:** 2026-10-10 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** The documented and tested toolchain matches the mobile package.

### AD-contract-conversation-term: [RESOLVED · Contract drift · S]

- **Summary:** Mobile's "Conversation" segment used a term the glossary listed only as an alias to avoid.
- **Evidence:** `GLOSSARY.md` defines **Conversation** as a read view of one Agent Session.
- **First seen:** 2026-10-10 @ daf68990 · **Last verified:** 2026-10-10 @ c0046f78c with the fix batch
- **Resolved:** 2026-10-10 via [issue caxri#1620](https://github.com/tjx666/caxri/issues/1620).
- **Remediation target / Acceptance:** The glossary defines the term the product shows.

### AD-lifecycle-agent-endpoint-generation-map: [RESOLVED · Architecture debt · S]

- **Summary:** `AgentEndpointRegistry` no longer retains a generation counter for permanently deleted Terminals; restart retirement still preserves the monotonic generation for a live Terminal.
- **Evidence:** `apps/server/src/core/agent-endpoints/registry.ts:281` deletes the generation entry on permanent retirement, and the `forgetGenerationsWhere` pass at `apps/server/src/core/agent-endpoints/registry.ts:176-178` reclaims matching entries when a Session or Project is forgotten.
- **First seen:** 2026-08-15 @ 43af4d6 · **Last verified:** 2026-08-16 @ 19474c0
- **Resolved:** 2026-08-16 @ 19474c0 via [PR caxri#187](https://github.com/tjx666/caxri/pull/187).
- **Remediation target / Acceptance:** Permanent Terminal/Session/Project deletion reclaims generation state while a live Terminal restart keeps its monotonic generation. Tracked by [issue caxri#172](https://github.com/tjx666/caxri/issues/172).

### AD-lifecycle-stale-desktop-sockets: [RESOLVED · Confirmed defect · S]

- **Summary:** Replacing the authenticated Desktop now actively disconnects the previous socket after rejecting its pending commands and revoking its lease, so repeated replacements keep socket and client accounting bounded.
- **Evidence:** `apps/server/src/core/control-server.ts:469-476` revokes the replaced Desktop's authority and destroys its socket during lease replacement.
- **First seen:** 2026-08-15 @ 43af4d6 · **Last verified:** 2026-08-16 @ 19474c0
- **Resolved:** 2026-08-16 @ 19474c0 via [PR caxri#187](https://github.com/tjx666/caxri/pull/187).
- **Remediation target / Acceptance:** After rejecting pending commands and revoking authority, a replaced Desktop is actively disconnected while the new Desktop retains exclusive authority. Tracked by [issue caxri#173](https://github.com/tjx666/caxri/issues/173).

### AD-perf-agent-inbox-duplicate-window: [RESOLVED · Architecture debt · S]

- **Summary:** Peer Inbox duplicate fingerprints are now bounded by a fixed capacity in addition to the 30-second TTL, so distinct invalid targets can no longer grow duplicate state without limit.
- **Evidence:** `apps/server/src/core/agent-inbox/registry.ts:373-376` evicts the oldest duplicate records at `MAX_DUPLICATES` capacity while the TTL sweep continues to prune expired entries.
- **First seen:** 2026-08-15 @ 43af4d6 · **Last verified:** 2026-08-16 @ 19474c0
- **Resolved:** 2026-08-16 @ 19474c0 via [PR caxri#187](https://github.com/tjx666/caxri/pull/187).
- **Remediation target / Acceptance:** A fixed duplicate-window capacity preserves in-window retry behavior without changing authorization or delivery semantics. Tracked by [issue caxri#174](https://github.com/tjx666/caxri/issues/174).

### AD-lifecycle-mutation-remap-origin-delete: [RESOLVED · Confirmed defect · M]

- **Summary:** Deleting the Session that started a completed rename/move no longer lets the durable journal disappear before sibling same-Project state is remapped.
- **Evidence:** `apps/desktop/src/renderer/src/features/view-containers/resource-explorer/file-operation-reconciliation.ts` resolves the operation by `workbenchRootProjectId`, durably remaps every surviving same-Project Session, and acknowledges through the controlled extension provider only after apply succeeds. `apps/desktop/src/renderer/src/stores/selectors.ts` discovers those Sessions by Project identity.
- **First seen:** 2026-08-13 @ 940d949 · **Last verified:** 2026-08-15 @ 43af4d6
- **Resolved:** 2026-08-14 @ 2b8da83.
- **Remediation target / Acceptance:** A and B open the same file; move it from A; delete A before ack; B's tab, dirty buffer, and later reload show the new path; the operation is not acked while B still needs the remap.

### AD-sec-packaged-renderer-url: [RESOLVED · Architecture debt · S]

- **Summary:** Packaged workbench and Process Explorer windows cannot load an environment-supplied Renderer origin.
- **Evidence:** `apps/desktop/src/main/renderer-entry.ts:20-34` honors `ELECTRON_RENDERER_URL` only when unpackaged and otherwise resolves an application-bundle file URL. `apps/desktop/src/main/__tests__/renderer-entry.test.ts:9-77` covers both windows and both modes.
- **First seen:** 2026-08-13 @ 940d949 · **Last verified:** 2026-08-15 @ 43af4d6
- **Resolved:** 2026-08-15 @ 3903e7e via [issue caxri#166](https://github.com/tjx666/caxri/issues/166).
- **Remediation target / Acceptance:** Packaged mode ignores `ELECTRON_RENDERER_URL`; unpackaged development mode retains it.

### AD-sec-hook-config-size-cap: [RESOLVED · Architecture debt · S]

- **Summary:** Provider-owned Agent lifecycle-hook configuration is bounded before any adapter receives or parses it.
- **Evidence:** `apps/server/src/domains/agents/hooks/manager.ts:175-184` reads provider targets through the shared bounded regular-file reader with a 1 MiB limit. `apps/server/src/domains/agents/hooks/__tests__/manager.integration.test.ts:440-486` proves an oversized file is neither parsed nor rewritten.
- **First seen:** 2026-08-13 @ 940d949 · **Last verified:** 2026-08-15 @ e1c5948
- **Resolved:** 2026-08-15 @ b6fe27c and bdd1806 via [issue caxri#167](https://github.com/tjx666/caxri/issues/167).
- **Remediation target / Acceptance:** Oversized provider configuration fails closed without parsing or rewriting the file; supported bounded files continue to reconcile.

### AD-sec-theme-import-bounded-read: [RESOLVED · Confirmed defect · S]

- **Summary:** Theme import now reads through one regular-file handle into a fixed-size buffer and rejects growth before format sniffing or parsing, while preserving final-symlink compatibility for user-owned theme and provider configuration files.
- **Evidence:** `packages/system/src/filesystem/bounded-file-reader.ts` reads at most `maxBytes + 1` through one handle and rejects non-regular or overflowing sources. `apps/server/src/domains/theme/importer.ts` uses that boundary; `apps/server/src/domains/theme/__tests__/theme.test.ts` covers final symlinks, post-open growth, and FIFO rejection.
- **First seen:** 2026-08-13 @ 63a7ccc · **Last verified:** 2026-08-15 @ e1c5948
- **Resolved:** 2026-08-15 @ b6fe27c and bdd1806 via [issue caxri#167](https://github.com/tjx666/caxri/issues/167).
- **Remediation target / Acceptance:** No parser receives more than 1 MiB; post-open growth returns `CAPACITY`, pathname replacement cannot redirect the opened handle, and normal supported imports continue to succeed.

### AD-state-sibling-session-invalidation: [RESOLVED · Confirmed defect · M]

- **Summary:** Project-shared filesystem and Git facts now invalidate every same-Project Session, including a sibling selected during a queued watcher batch.
- **Evidence:** Server Core emits scope-bound `files.changed` events; `apps/desktop/src/renderer/src/queries/invalidation.ts` invalidates Core Resource Explorer reads for every same-Project Session without an Extension Host echo. `apps/server/src/domains/files/__tests__/watcher.scope.integration.test.ts` covers queued rebind and cross-Project fencing.
- **First seen:** 2026-08-13 @ 940d949 · **Last verified:** 2026-08-15 @ 43af4d6
- **Resolved:** 2026-08-15 @ 660ef29 via [issue caxri#168](https://github.com/tjx666/caxri/issues/168).
- **Remediation target / Acceptance:** Two Sessions sharing one Project observe matching `files.list` and `git.summary` after an external write and immediate Session switch; another Project remains untouched.

### AD-ui-secondarySidebar-show-reveal: [RESOLVED · Contract drift · S]

- **Summary:** Catalogued SecondarySidebar Show commands and Search Files now reveal a hidden SecondarySidebar before selecting their target mode.
- **Evidence:** `apps/desktop/src/renderer/src/commands/execute.ts:49-57` owns the reveal-and-activate boundary; command registrations use it at `apps/desktop/src/renderer/src/commands/execute.ts:135-147`. `apps/desktop/src/renderer/src/commands/execute.test.ts` covers all registered Show commands and Search Files.
- **First seen:** 2026-08-13 @ 940d949 · **Last verified:** 2026-08-15 @ 43af4d6
- **Resolved:** 2026-08-15 @ b6826f5 via [issue caxri#169](https://github.com/tjx666/caxri/issues/169).
- **Remediation target / Acceptance:** With the SecondarySidebar hidden, each Show command and its default binding makes the requested panel visible without rewriting an already-visible layout.

### AD-ext-e2e-provider-shims: [RESOLVED · Architecture debt · S]

- **Summary:** Caxri-owned E2E executable environment keys and blocked Shell shims derive from the managed Agent provider catalog.
- **Evidence:** `packages/system/src/testing/agent-policy.ts:36-41` derives provider environment keys, and `packages/system/src/testing/agent-policy.ts:96-105` builds every provider shim from `agentProviderIds`. `packages/system/src/testing/__tests__/agent-policy.test.ts` locks catalog coverage.
- **First seen:** 2026-08-13 @ 940d949 · **Last verified:** 2026-08-15 @ 43af4d6
- **Resolved:** 2026-08-14 @ 75ed0f4 as part of [PR caxri#138](https://github.com/tjx666/caxri/pull/138).
- **Remediation target / Acceptance:** Adding a managed provider automatically yields its fake-executable environment key and blocked shim, with an exhaustive focused test.

### AD-ext-public-git-diff: [RESOLVED · Architecture debt · S]

- **Summary:** The obsolete raw-string `git.diff` operation is no longer part of the public protocol or domain handler table.
- **Evidence:** `packages/protocol/src/registry/methods.ts:552-568` exposes only typed diff documents. `packages/protocol/src/__tests__/index.test.ts:227-253` proves Desktop negotiation omits `git.diff` and public request parsing rejects it.
- **First seen:** 2026-08-13 @ 940d949 · **Last verified:** 2026-08-15 @ 43af4d6
- **Resolved:** 2026-08-15 @ e7489de via [issue caxri#170](https://github.com/tjx666/caxri/issues/170).
- **Remediation target / Acceptance:** `git.diffDocument` and `git.pullRequestDiffDocument` remain the bounded public diff reads; `git.diff` cannot negotiate or parse.

### AD-perf-pr-cache-unbounded: [RESOLVED · Architecture debt · S]

- **Summary:** Pull Request metadata caching now has TTL pruning, a fixed LRU capacity, deletion eviction, and shutdown cleanup.
- **Evidence:** `apps/server/src/domains/git/pull-request.ts:161-188` implements Session eviction, clear, expiry pruning, and a 128-entry LRU. `apps/server/src/domains/create-domain-services.ts:535-548,628-633` evicts Project and Session keys. `apps/server/src/domains/git/__tests__/pull-request.test.ts:73-202` covers expiry, capacity, deletion, collision, and in-flight invalidation.
- **First seen:** 2026-08-13 @ 940d949 · **Last verified:** 2026-08-15 @ 43af4d6
- **Resolved:** 2026-08-15 @ e7489de via [issue caxri#170](https://github.com/tjx666/caxri/issues/170).
- **Remediation target / Acceptance:** Historical Session/repository entries stay bounded, deleted Sessions cannot repopulate the cache, and unrelated identifiers cannot collide.

### AD-ui-work-tab-tablist: [RESOLVED · Confirmed defect · M]

- **Summary:** Open Work now implements automatic keyboard activation, roving focus, an actual active tabpanel association, and a text alternative for dirty state.
- **Evidence:** `apps/desktop/src/renderer/src/features/tabs/work-tab-strip.tsx:298-318` implements Arrow, Home, and End navigation. `apps/desktop/src/renderer/src/features/tabs/work-tab.tsx` owns tab semantics and the dirty-state description. `e2e/editor-tabs.e2e.ts` covers mixed Terminal/editor keyboard and accessibility behavior, including preserving roving focus after Terminal attachment.
- **First seen:** 2026-08-13 @ 940d949 · **Last verified:** 2026-08-15 @ e1c5948
- **Resolved:** 2026-08-15 @ 43af4d6 via [issue caxri#171](https://github.com/tjx666/caxri/issues/171).
- **Remediation target / Acceptance:** Arrow/Home/End changes and focuses the active work target, one tab participates in sequential focus, the active surface is associated, and unsaved state has a screen-reader description.

### AD-persist-non-atomic-document-save: [RESOLVED · Confirmed defect · M]

- **Summary:** Editor save truncates then overwrites in place with no atomic rename or mutation journal, so a crash mid-save can permanently empty or truncate the user's file.
- **Evidence:** `apps/server/src/domains/files/documents.ts:122-203` writes and syncs a same-directory `O_NOFOLLOW` replacement, revalidates its identity and containment, atomically renames it, syncs the directory, and cleans up only the trusted inode. `apps/server/src/domains/files/__tests__/documents.test.ts:53-203` covers complete replacement, interrupted writes, swapped parents, and safe cleanup.
- **First seen:** 2026-08-11 @ eb9becb · **Last verified:** 2026-08-13 @ 8037720
- **Resolved:** 2026-08-11 @ 85cbbd1 via [issue caxri#75](https://github.com/tjx666/caxri/issues/75) (initial implementation 99f533a; containment hardening d3e4540 and 85cbbd1).
- **Remediation target / Acceptance:** Atomic replace for `files.write` (same-dir temp write + fsync + rename) or journaled save. Acceptance: kill Server Core mid-save never leaves a permanently empty file that previously had content; user gets old full bytes or new full bytes. Regression covers crash-between-truncate-and-write.

### AD-sec-config-disk-size-cap: [RESOLVED · Architecture debt · S]

- **Summary:** Settings/keybindings/theme disk load and hot-reload read and parse without a pre-parse size cap, while IPC update and theme import already bound sources, so an oversized userData config can inflate Server memory and cross-process event/get payloads.
- **Evidence:** `packages/protocol/src/configuration/configuration-contract.ts` owns the bounded source and keybinding limits. `apps/server/src/domains/config/service.ts` performs bounded reads before parsing; protocol registry and event schemas reuse the same contracts. `apps/server/src/domains/__tests__/configuration.test.ts` and `packages/protocol/src/__tests__/contracts.test.ts` cover startup, hot reload, and protocol rejection.
- **First seen:** 2026-08-11 @ eb9becb · **Last verified:** 2026-08-13 @ 8037720
- **Resolved:** 2026-08-11 @ 40d6d13 via [issue caxri#76](https://github.com/tjx666/caxri/issues/76).
- **Changed-shape recurrence:** 2026-10-21 @ 403f8de9a, SSH Host first-connect seeding read the three sources unbounded. Fixed in [PR caxri#2264](https://github.com/tjx666/caxri/pull/2264): `apps/desktop/src/main/ssh/seed-config.ts` reads each through the shared cap; covered by `apps/desktop/src/main/ssh/__tests__/seed-config.test.ts`.
- **Remediation target / Acceptance:** Shared max for settings/keybindings/theme sources enforced on disk load, hot-reload, and IPC; bound event/result `source` (and keybindings array growth) to the same ceiling. Acceptance: oversized userData config keeps prior valid state, does not emit/get multi-cap sources; focused unit test fails if the size gate is removed.

### AD-state-dual-editor-dirty: [RESOLVED · Architecture debt · M]

- **Summary:** Editor dirtiness is dual-written to Renderer document cache and durable `openTabs[].dirty` without content, so after crash/relaunch a tab can stay durable-dirty while content is clean disk and preview rules still treat it as dirty.
- **Evidence:** `apps/desktop/src/shared/editor-state.ts:34-51` normalizes durable tabs clean and rehydrates transient dirtiness only from live documents. `apps/server/src/domains/db/models/sessions.ts:149-151` removes legacy/persisted dirty flags, while `apps/desktop/src/renderer/src/stores/workbench.ts:63-64,206` reconciles live cache state but persists clean metadata. Regression coverage lives at `apps/server/src/domains/db/__tests__/database.integration.test.ts`, `apps/desktop/src/renderer/src/stores/workbench.test.ts:148-218`, and `apps/desktop/src/renderer/src/features/editor/document-commands.test.ts:105-184`.
- **First seen:** 2026-08-11 @ eb9becb · **Last verified:** 2026-08-13 @ 8037720
- **Resolved:** 2026-08-11 @ d2b3502 via [issue caxri#77](https://github.com/tjx666/caxri/issues/77).
- **Remediation target / Acceptance:** Single dirty source of truth, or clear durable `openTabs.dirty` on bootstrap/open when no recoverable draft content exists. Acceptance: no path leaves `openTabs.dirty=true` without live dirty content or a recoverable draft; UI dots and preview rules agree.

### AD-domain-runtime-index-boundary: [RESOLVED · Architecture debt · M]

- **Summary:** Nested Server domains `files/` and `agents/` lack `index.ts` public surfaces while production and cross-domain code deep-import internals, so Agents cannot predict import boundaries.
- **Evidence:** `apps/server/src/domains/agents/index.ts` and `apps/server/src/domains/files/index.ts` expose the public surfaces; current production consumers import their domain roots. `apps/server/src/domains/__tests__/structure.test.ts:54-92` independently requires barrels for domains with at least three modules and rejects cross-domain deep imports.
- **First seen:** 2026-08-11 @ eb9becb · **Last verified:** 2026-08-13 @ 8037720
- **Resolved:** 2026-08-11 @ 310f068 via [issue caxri#78](https://github.com/tjx666/caxri/issues/78).
- **Remediation target / Acceptance:** Domain `index.ts` barrels for files and agents; production imports only through those surfaces; Terminal launch resolve via public Agents (or executables) export. Acceptance: production Server imports of nested domains resolve only through each domain's `index.ts`.

### AD-ext-agent-display-single-source: [RESOLVED · Architecture debt · S]

- **Summary:** Adding a hosted Agent provider is not one catalog+adapter path: default Terminal titles and hosted icon labels re-declare display strings outside `agentProviderCatalog`.
- **Evidence:** `apps/server/src/domains/db/session-policy.ts:24-25` and `apps/desktop/src/renderer/src/icons/agents/agent-icon-registry.ts:26-28` derive managed-provider titles and labels from `packages/protocol/src/agent/agents.ts`. Exhaustive catalog coverage lives at `apps/server/src/domains/db/__tests__/session-policy.test.ts:57-66` and `apps/desktop/src/renderer/src/icons/agents/agent-icon-registry.test.ts:8-21`.
- **First seen:** 2026-08-11 @ eb9becb · **Last verified:** 2026-08-13 @ 8037720
- **Resolved:** 2026-08-11 @ 58ebede via [issue caxri#79](https://github.com/tjx666/caxri/issues/79).
- **Remediation target / Acceptance:** Derive default agent Terminal titles (shell remains local) and hosted icon labels from the catalog, or add bi-directional exhaustiveness tests. Acceptance: catalog id + providers registry is enough for default title and displayName consumers; extra icon assets stay the only optional UI step.

### AD-test-runtime-scale-rule-gate: [RESOLVED · Coverage or observability gap · S]

- **Summary:** The Server domain scale / `index.ts` boundary is documented but has no test, lint, or knip gate, so boundary drift stays green under typecheck.
- **Evidence:** `apps/server/src/domains/__tests__/structure.test.ts:54-92` scans direct Server domains, requires `index.ts` at the scale threshold, parses production imports, and rejects cross-domain paths below a domain root. The focused structure test still passes on `main@8037720`.
- **First seen:** 2026-08-11 @ eb9becb · **Last verified:** 2026-08-13 @ 8037720
- **Resolved:** 2026-08-11 @ 310f068 via [issue caxri#78](https://github.com/tjx666/caxri/issues/78).
- **Remediation target / Acceptance:** Cheap structure test or eslint/knip boundary rule requiring nested-domain `index.ts` and forbidding production deep cross-domain imports. Acceptance: introducing missing domain `index.ts` or illegal deep imports fails a focused automated check.

### AD-persist-schema-version-hand-sync: [RESOLVED · Architecture debt · M]

- **Summary:** Schema evolution requires hand-keeping Drizzle SQL `?raw` imports, `preservingMigrations`, `CURRENT_SCHEMA_VERSION`, and `app_state.schemaVersion` in sync (drizzle journal meta numbering also diverges), so a missed edit can split fresh vs upgraded DBs.
- **Evidence:** `apps/server/src/domains/db/migrations/manifest.ts` validates the bundled SQL list against Drizzle's journal and derives the baseline and current versions. Since [issue caxri#1324](https://github.com/tjx666/caxri/issues/1324) squashed the pre-release chain into `0000_baseline`, `PRAGMA user_version` is the only stored version and `app_state.schemaVersion` is gone. `apps/server/src/domains/db/__tests__/migration-manifest.test.ts` rejects missing, reordered, or duplicate entries; `apps/server/src/domains/db/__tests__/database.integration.test.ts` covers fresh install, pre-baseline rebuild, and newer-version rejection.
- **First seen:** 2026-08-11 @ eb9becb · **Last verified:** 2026-08-13 @ 8037720
- **Resolved:** 2026-08-11 @ 8301a1a via [issue caxri#81](https://github.com/tjx666/caxri/issues/81).
- **Remediation target / Acceptance:** Derive version and preserving list from migrations meta/journal; one writer for `user_version` and app-state; CI equality gate. Acceptance: new drizzle migration cannot ship without version advancement; upgrade-from-floor coverage remains.

### AD-ui-design-redline-drift: [RESOLVED · Contract drift · M]

- **Summary:** Authoritative DESIGN type/spacing/radius redlines are already violated in chrome primitives and are not lint-enforced, so interaction density drifts by ad-hoc Tailwind literals.
- **Evidence:** `DESIGN.md:25-78` now defines dense type, optical spacing, control-height, radius, platform exceptions, and the closed arbitrary-value policy. `apps/desktop/src/renderer/__tests__/renderer-design-contract.test.ts:10-142` recognizes typography, control-height, positive/negative spacing, and radius classes before enforcing the explicit allowlist; it still passes on `main@8037720`.
- **First seen:** 2026-08-11 @ eb9becb · **Last verified:** 2026-08-13 @ 8037720
- **Resolved:** 2026-08-11 @ 1e77c5c via [issue caxri#82](https://github.com/tjx666/caxri/issues/82).
- **Remediation target / Acceptance:** Normalize chrome to meta/base and the 4px grid, or revise DESIGN to admit the dense set; optional ESLint/Tailwind ban for off-contract classes. Acceptance: no Renderer class uses banned sizes/spacings/radii without an explicit DESIGN exception.

### AD-ui-dual-theme-css-bootstrap: [RESOLVED · Architecture debt · S]

- **Summary:** Main workbench and Process Explorer each own a full Tailwind `@theme` bootstrap, so semantic token additions must be dual-edited and already diverge.
- **Evidence:** `apps/desktop/src/renderer/src/styles/theme.css:9-75` is the only semantic Tailwind/default-theme bootstrap. Both `apps/desktop/src/renderer/src/styles/styles.css:1` and `apps/desktop/src/renderer/src/styles/process-explorer.css:1` import it. `apps/desktop/src/renderer/__tests__/renderer-theme-contract.test.ts:29-52` rejects another `@theme` source or an entry that stops importing the shared file.
- **First seen:** 2026-08-11 @ eb9becb · **Last verified:** 2026-08-13 @ 8037720
- **Resolved:** 2026-08-11 @ fba7662 via [issue caxri#83](https://github.com/tjx666/caxri/issues/83).
- **Remediation target / Acceptance:** Extract shared theme-bootstrap CSS (unregister + `@theme` + defaults); keep PE-only rules separate. Acceptance: adding a semantic token is a single edit consumed by both entries.

### AD-ui-input-primitive-bypass: [RESOLVED · Architecture debt · M]

- **Summary:** Shared Input encodes the field redline, but dense workbench surfaces reimplement raw `<input>` with different heights and focus treatment, fragmenting interaction chrome.
- **Evidence:** `apps/desktop/src/renderer/src/components/ui/input.tsx` owns `standard`, `dense`, `compact`, and `palette` sizes plus shared appearances and `InputGroup`. Resource Explorer, Project Search, Commit History, Project/Session rename, and Path Browser consume those variants. `apps/desktop/src/renderer/__tests__/renderer-design-contract.test.ts` rejects feature-local raw text inputs.
- **First seen:** 2026-08-11 @ eb9becb · **Last verified:** 2026-08-13 @ 8037720
- **Resolved:** 2026-08-11 @ 1e77c5c via [issue caxri#82](https://github.com/tjx666/caxri/issues/82).
- **Remediation target / Acceptance:** Dense size (and optional adornment) variants on Input; migrate secondarySidebar/search/rename fields. Acceptance: feature-local text fields do not reinvent border/focus/radius; density is a prop on the shared primitive.

### AD-toolchain-shadcn-components-json: [RESOLVED · Contract drift · S]

- **Summary:** `components.json` still declares `baseColor: zinc` and a single CSS path, conflicting with the unregistered-default-palette guarantee and dual renderer CSS entries.
- **Evidence:** `components.json:8-9` now points shadcn at the shared `apps/desktop/src/renderer/src/styles/theme.css`; `DESIGN.md:25-29` documents why immutable `baseColor: zinc` metadata does not re-enable the unregistered default palette. `apps/desktop/src/renderer/__tests__/renderer-theme-contract.test.ts:55-67` locks both properties to the intentional contract.
- **First seen:** 2026-08-11 @ eb9becb · **Last verified:** 2026-08-13 @ 8037720
- **Resolved:** 2026-08-11 @ fba7662 via [issue caxri#83](https://github.com/tjx666/caxri/issues/83).
- **Remediation target / Acceptance:** Align `components.json` with semantic tokens and shared theme CSS; document PE dual-entry handling. Acceptance: project-guided shadcn add does not reintroduce palette utilities or leave PE bootstrap stale.

### AD-lifecycle-pe-render-recovery: [RESOLVED · Coverage or observability gap · S]

- **Summary:** Process Explorer has no React ErrorBoundary and no Main `render-process-gone` crash-policy, so a PE render throw or renderer crash blanks the diagnostic window without workbench-style recovery.
- **Evidence:** `apps/desktop/src/renderer/src/process-explorer-main.tsx:6-18` wraps the diagnostic app in the shared recoverable `ErrorBoundary`. `apps/desktop/src/main/process-explorer/window.ts:97-124` applies bounded crash-policy reloads and stops a crash loop cleanly. `apps/desktop/src/main/__tests__/crash-policy.test.ts:5-44` covers the backoff budget; `e2e/process-explorer-recovery.e2e.ts:93-151` covers render reload and repeated renderer crashes on real Electron.
- **First seen:** 2026-08-11 @ eb9becb · **Last verified:** 2026-08-13 @ 8037720
- **Resolved:** 2026-08-11 @ bd4f813 via [issue caxri#84](https://github.com/tjx666/caxri/issues/84).
- **Remediation target / Acceptance:** Reuse ErrorBoundary (or PE fallback) on the PE entry; optionally register Main crash recovery for the PE window. Acceptance: forced PE render throw shows recovery UI; process-gone does not leave an unrecovered blank PE indefinitely.

---

## STALE

### AD-test-hyphenated-sibling-discovery: [STALE · Coverage or observability gap · S]

- **Summary:** The original claim that `check --test` silently misses `project-status-runner.test.ts` is no longer true because static direct-import discovery includes that suite.
- **Evidence:** `.agents/skills/quality-check/scripts/check.ts` resolves Renderer aliases and scans static direct imports across applications, skills, scripts, and packages; `apps/server/src/domains/__tests__/project-status-runner.test.ts:3-4` directly imports `../project-status-external`. Exact-stem candidate generation remains intentionally narrower.
- **First seen:** 2026-08-13 @ 940d949 · **Last verified stale:** 2026-08-24 @ 87b613a
- **Disposition:** Do not add broad hyphenated-sibling inference. The distinct alias-import and `apps/cli` discovery gaps remain tracked by [issue caxri#159](https://github.com/tjx666/caxri/issues/159).

---

## Intentional tradeoffs (not debt: do not "fix" without product change)

Recorded so repeat audits do not reclassify them as findings.

| ID                                   | Tradeoff                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Evidence                                                                                                                                                                                               |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| IT-disk-wins-dirty-buffer            | External disk changes replace dirty editor buffers without a conflict dialog                                                                                                                                                                                                                                                                                                                                                                                                                                                  | architecture / `external-sync`                                                                                                                                                                         |
| IT-unsaved-buffers-not-durable       | Document bodies stay Renderer-local; SQLite holds tab metadata only                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `session_views` / session-view                                                                                                                                                                         |
| IT-terminal-snapshot-finalization    | Parsed snapshot encoding 3 persists its source grid; unclean Server Core loss may drop latest visual state                                                                                                                                                                                                                                                                                                                                                                                                                    | `apps/server/src/domains/terminal/snapshot-persistence.ts`, TerminalManager                                                                                                                            |
| IT-copy-not-journaled                | `files.copy` is best-effort, may leave partial trees, Main wait non-expiring; create/rename/move are journaled                                                                                                                                                                                                                                                                                                                                                                                                                | `packages/protocol/src/transport/request-lifetime.ts`, `mutation-journal`, partial-copy tests                                                                                                          |
| IT-project-status-fixed-allowlist    | Project Status external CLIs are the closed `ExternalStatusSource` set (gh, git, lh, linear, vc); not a plugin adapter surface                                                                                                                                                                                                                                                                                                                                                                                                | `apps/server/src/domains/external-status/command.ts`, `apps/server/src/domains/project-status/`                                                                                                        |
| IT-pe-flag-redaction-only            | Process Explorer redacts common credential **flag** argv shapes only (best-effort); not full `redactSecretText`                                                                                                                                                                                                                                                                                                                                                                                                               | `process-explorer.ts` `redactProcessName`                                                                                                                                                              |
| IT-cli-global-wrapper                | Global CLI linking registers a dependency-free wrapper around the verified standalone bundle, because pnpm 12 stable cannot globally register the CLI workspace directly (absorbs the former duplicate `IT-pnpm-12-global-resolver` row)                                                                                                                                                                                                                                                                                      | `apps/cli/scripts/link-global.ts`                                                                                                                                                                      |
| IT-typescript-6-eslint-plus-7-tsc    | typescript package aliases TS6 for eslint; `@typescript/native` supplies TS7 tsc                                                                                                                                                                                                                                                                                                                                                                                                                                              | electron-toolchain / stack-baseline                                                                                                                                                                    |
| IT-runtime-integration-not-inferred  | `check` does not map every `apps/server/src/domains/*.ts` edit onto the top-level `domain-services.integration.test.ts` suite                                                                                                                                                                                                                                                                                                                                                                                                 | `check.ts`, `check.test.ts` (flat domain file mapping case)                                                                                                                                            |
| IT-window-level-error-boundary       | Render exceptions recover via a window-level ErrorBoundary plus reload; surface-level `SurfaceErrorBoundary`s (editor pane, Chat pane, Chat timeline entry, composer strip section, Terminal pane, Settings page content, view-container view, Activity view, Chat portal editor, status bar) keep a throw local, while any uncovered surface throw reloads the window; a repeated throw on one Session moves the window to another Session (`AD-ui-render-crash-session-loop`), and that loop breaker is Session-scoped only | `error-boundary.tsx`, Renderer entries, `surface-error-boundary.tsx`, `render-crash-recovery.ts`                                                                                                       |
| IT-eslint-renderer-import-gate       | Renderer Node/Electron isolation is ESLint `no-restricted-imports` plus sandbox, not a bundle AST walk                                                                                                                                                                                                                                                                                                                                                                                                                        | `eslint.config.ts`, `BrowserWindow` webPreferences                                                                                                                                                     |
| IT-ci-workflow-source-contract       | Ordinary workflow contracts use source-shape/order smoke assertions; trust clauses have structured YAML binding, and neither layer evaluates arbitrary GitHub expression equivalence                                                                                                                                                                                                                                                                                                                                          | `ci-workflow-contract.test.ts`, `ci-trust-policy.test.ts`                                                                                                                                              |
| IT-e2e-build-input-roots             | E2E build reuse keys on all tracked and dirty content minus audited non-build roots (`.agents/`, `.github/`, `docs/`, `e2e/`) plus a full output-tree stat digest, not the Vite dependency graph; a wrongly excluded root is a defect, a timestamp-preserving output restore is outside the contract                                                                                                                                                                                                                          | `scripts/build-receipt.ts`, [issue caxri#2829](https://github.com/tjx666/caxri/issues/2829)                                                                                                            |
| IT-e2e-worker-local-error-gate       | `E2EErrorGate` state is isolated per Playwright worker process; pool orchestration may use more than one worker                                                                                                                                                                                                                                                                                                                                                                                                               | `e2e/support/error-gate.ts`, `scripts/run-e2e-pools.ts`                                                                                                                                                |
| IT-e2e-parallel-safe-default         | Specs default to the three-worker `parallel-safe` pool; only `desktopExclusiveSpecs` entries with a closed reason stay on one worker, and mechanical capabilities are enforced by source derivation and at launch                                                                                                                                                                                                                                                                                                             | `e2e/support/pools.ts`, `docs/ci-performance.md`                                                                                                                                                       |
| IT-external-document-in-place-save   | Saving a file outside every Project overwrites it in place to keep its inode, mode, and extended attributes, so a crash mid-save can truncate it; Project saves stay atomic                                                                                                                                                                                                                                                                                                                                                   | `apps/desktop/src/main/external-documents/registry.ts`, [ADR 0013](adr/0013-editable-external-documents.md)                                                                                            |
| IT-bot-owner-reads                   | `bot.managedSessions` and `session.permissionAutoAllowStatus` are owner-only rather than project-scoped for Agent principals; handlers carry no principal context and no Agent consumer exists                                                                                                                                                                                                                                                                                                                                | `packages/protocol/src/transport/method-spec.ts`, `agent-messaging.md`                                                                                                                                 |
| IT-updater-streamed-rename           | The Desktop updater streams the DMG to a temp file, verifies hash and size, then renames it itself instead of using `atomicWriteFile`, which takes in-memory data                                                                                                                                                                                                                                                                                                                                                             | `apps/desktop/src/main/updates/updates.ts`                                                                                                                                                             |
| IT-guards-density-ratchet-subset     | `guards` runs the fast whole-tree contract tests (`directory-density-ratchet`, `flat-family-ratchet`, `network-egress-inventory`, `test-placement-contract`, `react-compiler-coverage`, and `renderer-design-contract`); `checks` still runs them and the slower workspace contract, so merging before `checks` finishes remains possible for those                                                                                                                                                                           | `.github/workflows/guards.yml`, `scripts/run-ci-focused-checks.ts`                                                                                                                                     |
| IT-chat-read-starts-provider         | Reading a stopped Chat may start its provider for models, commands, and live state; read leases are time- and count-bounded and pass the capacity gate                                                                                                                                                                                                                                                                                                                                                                        | Owner closed [issue caxri#1800](https://github.com/tjx666/caxri/issues/1800) as not planned on 2026-10-29 (formerly `AD-lifecycle-chat-idle-providers`)                                                |
| IT-mobile-control-only-pairing       | Every Mobile pairing is granted `control`; the `view` and `reply` roles stay defined but unassigned                                                                                                                                                                                                                                                                                                                                                                                                                           | Owner closed [issue caxri#2334](https://github.com/tjx666/caxri/issues/2334) as not planned on 2026-10-29 (formerly `AD-contract-mobile-view-reply-roles`)                                             |
| IT-provider-literal-comparisons      | Provider-specific branches may compare provider IDs as literals instead of going through registry capability flags                                                                                                                                                                                                                                                                                                                                                                                                            | Owner closed [issue caxri#2335](https://github.com/tjx666/caxri/issues/2335) as not planned on 2026-10-29 (formerly `AD-contract-provider-literal-comparisons`)                                        |
| IT-ssh-offline-host-records          | A listed SSH Host that failed or was taken over keeps its last snapshot in the side bar, because its Project headings carry the connection row with Reconnect; selecting one of its Sessions shows the connection overlay and Main refuses its requests                                                                                                                                                                                                                                                                       | `apps/desktop/src/renderer/src/stores/workbench-environments.ts` `readComposedSnapshot`, `features/ssh-host/host-connection-rows.tsx`, [issue caxri#3656](https://github.com/tjx666/caxri/issues/3656) |
| IT-device-open-any-scheme            | `caxri device open <url>` hands any URL scheme to the paired phone, which opens it through the OS; the phone is the user's own device and the command is the user's or their Agent's, so no scheme allowlist applies                                                                                                                                                                                                                                                                                                          | `apps/cli/src/commands/device.ts`, `apps/mobile/src/features/device-actions/device-action-handler.ts`                                                                                                  |
| IT-delegation-history-text-retention | `delegation_history` keeps a deleted delegation's title and summary so its cost history stays readable                                                                                                                                                                                                                                                                                                                                                                                                                        | `docs/agent-delegation.md` (delegation history retention)                                                                                                                                              |
| IT-html-preview-open-network         | HTML Preview page scripts may reach the network and read every file under the page's grant (including `.env` and `.git`); no CSP or network block, under the single-user local security bar                                                                                                                                                                                                                                                                                                                                   | `apps/desktop/src/main/html-preview/protocol.ts`, `docs/file-preview.md`, security reference                                                                                                           |
| IT-bot-legacy-workspace-shim         | Caxri Bot keeps the legacy-workspace agent-commander shim                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `docs/caxri-bot.md`                                                                                                                                                                                    |
| IT-renderer-project-add              | The owner's Desktop Renderer may send `project.add` without a folder-picker grant; the grant binds identity only for `project.create`, and a Renderer able to forge the request already holds every other owner authority                                                                                                                                                                                                                                                                                                     | `.agents/skills/project-architecture/references/security.md`, `apps/server/src/domains/service-handlers.ts`                                                                                            |
| IT-knip-expo-updates                 | Root `package.json` keeps `"ignoreDependencies": ["expo-updates"]` for `@caxri/mobile` because Knip's Expo plugin (`knip/dist/plugins/expo/helpers.js`) implicitly requires `expo-updates` whenever `config.updates?.enabled !== false` in `apps/mobile/app.config.ts`, whereas Mobile updates via paired-Desktop APKs without `expo-updates`                                                                                                                                                                                 | `package.json`, `apps/mobile/app.config.ts`, `docs/mobile/update.md`                                                                                                                                   |

---

## Current priority guide (OPEN at 2026-11-05)

No entry is open.

## Historical priority guide (all resolved)

Retained to explain the original execution order used by [PR caxri#101](https://github.com/tjx666/caxri/pull/101).

**Top priorities:** `AD-persist-non-atomic-document-save` → `AD-sec-config-disk-size-cap` → `AD-state-dual-editor-dirty` → `AD-domain-runtime-index-boundary` + `AD-test-runtime-scale-rule-gate` → `AD-ext-agent-display-single-source`.

**Quick wins (S):** scale-rule gate · agent display single-source · shared theme CSS · `components.json` · PE ErrorBoundary · config disk size cap + tests.
