---
kind: living
status: current
---

# Usage page

**Open Usage** (View menu, Command Palette, `usage.open`) opens a Workbench tab that answers what Agents cost,
what they produced, and when they worked. It covers the typical questions people answer with `ccusage` or CodexBar,
broken down by Agent (Antigravity, Claude Code, Codex, Grok Build). The scope toggle picks what counts:

- **Caxri** (default): only Agent Sessions started in a Caxri Session, archived and deleted Sessions included.
- **This Mac**: every Agent transcript on the machine, adding conversations run in a plain terminal or another app.

Clicking the status bar's Agent usage chip opens a dedicated single-Session Usage analysis tab
(`caxri-session-usage://<sessionId>`, RPC `usage.sessionReport`) for the active Terminal's Session, and each row in
Most expensive Sessions opens the same view for its Session. A Terminal outside any Session, and **Open Usage** itself,
open the aggregate Usage page showing every Session.

## Single-Session Usage page

The dedicated single-Session page omits aggregate filters (scope, Agent, date range, streaks, 12-month heatmap, and
time-of-day bars) and focuses on analyzing one Session:

- **Overview & cost breakdown:** Own and delegated cost, prompt/output tokens, active time, wall span, measured
  generation time, loop count, tool/skill count, cache read share, stacked cost categories (uncached input, cache read,
  cache write, output, delegated Sessions), and practical highlights (cache savings, top model, longest loop, largest
  tool output, cache breaks, neutral direct-wait call count).
- **Plan limits & weekly pace:** Current account-wide quota windows for each provider used by the Session, trailing
  7-day weekly quota bars with the even daily-share dashed line (`100 / (windowMinutes / 1440)`), optional custom cap
  markers and warning tone when a window reaches its configured `usageGuard` threshold, inline quick editing
  (`UsageGuardQuickControl`) synced with **Settings › Agents › `<Provider>`**, credit balance, and Codex banked reset
  credits with **Use reset credit** when this Session owns an active Codex Terminal.
- **Models & speed:** Per-model requests, input/output/cache tokens, weighted TPS (peak on hover), median/average TTFT,
  and estimated cost. Metrics a provider does not record render honestly as a dash with coverage notes.
- **Context cache & breaks:** Per-request prompt-cache timeline, request context-size buckets (`<32K`, `32–64K`,
  `64–128K`, `128–192K`, `≥192K`) with peak context and `≥180K` / `≥200K` counts, compaction counts, and a break
  locator classifying compaction, model switches, TTL expiry, and prefix changes.
- **Execution & loops:** Longest and costliest loop spotlights, loop duration bar chart, and a sortable loop table.
- **Tools & skills:** Detected skills, tool call counts, error counts, UTF-8 output byte totals, `>16 KiB` large
  outputs (preferring Antigravity's untruncated `transcript_full.jsonl` when present), largest single output, and
  neutral direct-wait call counts. Codex split `namespace` + `name` tool calls are normalized into `namespace.name`.
- **Related records:** Delegated child Sessions (linking to each child's own Session Usage page), pull requests in all
  states (`open`, `merged`, `closed`), and bound/resumed Agent conversations.

Per-Session reads cache parsed transcript analyses in memory keyed by file fingerprint (and Antigravity JSONL transcript
stamps). Pressing **Refresh** sends `forceRefresh: true` to bypass the freshness throttle for that Session only.

The global Usage page's range is a preset (today, 7 days, 30 days, 90 days, a year, or all time) or a custom span
picked in a calendar: the first click sets the start, the second the end in either order, days after today are disabled,
and nothing reloads until Apply. A custom span may end before today, so the report bounds both ends (`range: 'custom'`
with inclusive `start` and `end`, echoed as `rangeStart` and `rangeEnd`).

The scope, Agent, and range filters (with the custom span's days) are remembered on this device and restored the next
time the global Usage page opens.

## What it shows

- Range totals (today to all time, or a custom span): estimated cost, tokens, active Agent time, Sessions created and archived, pull
  requests created and merged with their line counts.
- An activity heatmap over the trailing 53 weeks, with daily, weekly, and cumulative views, in tokens or cost.
- Highlights: streaks, busiest day and weekday, peak hour, cache savings, and the burn rate for today, 7 days, and 30
  days.
- Breakdowns by Agent, model, Project (linked worktrees roll up into their owning Project), and Session, plus the
  merged pull requests.
- The latest plan rate-limit windows: Codex's from its transcripts, Claude Code's from a running
  Chat, and Antigravity's from `agy usage --json` (see [Plan limits](#plan-limits)).

In the **This Mac** scope, an Agent Session run outside Caxri belongs to the Project whose root contains its working
directory (rolled up to the owning Project like a linked worktree), or else to an "Outside Caxri" group. It has no
Caxri Session, so it appears in Most expensive Sessions titled by its folder, without a link, and the Agent time tile
counts it beside the Sessions ("+ N outside"). Created and archived Session counts stay Caxri-only.

Days and hours are the Client's local time zone; the Server buckets usage by hour and the report converts with the
zone the Client sends.

## Where the numbers come from

Server Core owns everything below; the page only renders `usage.report`.

1. **Ledger.** `agent_session_usage` gets a row the first time a Terminal binds a provider session ID
   (`TerminalsModel.updateAgentSessionId`), and every report reconciles current bindings first. A conversation resumed
   in another Session stays attributed to the Session that first hosted it. Rows outlive Session and Project deletion,
   so history survives cleanup; a deleted Session shows as "Deleted Session". Only Agent Sessions that ran while this
   ledger existed, or whose Terminals were still bound when it first ran, are covered. The ledger scan runs in the
   background like the outside-Caxri scan below: a report waits at most a second for it and reports the rows still
   unread in `coverage.pendingScans`, so the first open after an upgrade (which rescans every aggregate) answers at once.
2. **Scan.** For each row the provider transcript is located (Claude subagent side files included) and fingerprinted by
   size and mtime. Only changed transcripts are reparsed; the result is a content-free aggregate (hourly per-model
   token buckets, active time, created pull request URLs, the latest rate-limit windows) stored in `usage_json`. A
   pruned transcript keeps its last aggregate. A Claude conversation missing from the directory its working directory
   names is searched for across every Claude project directory once; a miss is remembered until that base directory
   changes or an hour passes, so a pruned transcript does not cost a full search on every report.
   The per-Session reads (`usage.sessionCost`, `usage.delegationSummary`) and `usage.limits` do not start a new pass
   within 5 seconds of the last one finishing: they answer from the stored rows, because a pass stats every ledger
   transcript (the ledger is never pruned) and each Client reads once per Session. A running pass is still joined, and
   a ledger row added since the last pass forces a pass, so a freshly bound conversation is never read as "no usage".
   `usage.report` always syncs. `usage.scan` logs at info when a pass takes over a second, and carries the cumulative
   `skippedByInterval` count of reads answered without a pass.
3. **Pricing.** Cost uses LiteLLM's public price list, the same source as `ccusage`: a cached copy refreshed daily from raw.githubusercontent.com (15 s timeout, 16 MiB cap; skipped under E2E),
   falling back to the snapshot bundled at build time (`scripts/update-model-prices.ts` regenerates it). Costs are API
   list-price estimates, not what a subscription plan charged. Models without a price are listed in the coverage note
   and count zero. Long-context tiers (LiteLLM's `*_above_<N>k_tokens` rates, for example Codex models above 272k and
   Grok above 200k) bill a whole request at the tier its input context exceeded, the vendors' rule and `ccusage`'s.
   Each bucket therefore records the context size class of its requests (`contextFloorK`, the largest of 100k, 128k,
   200k, 256k, 272k, 512k, or 1M the context exceeded), and the report applies the matching tier. Grok Build records
   its own cost estimate per turn (`costUsdTicks`, 10^10 ticks per USD); when present it replaces the list-price
   estimate.
4. **Outside Caxri** (This Mac scope only). Each report lists the providers' transcript directories
   (`~/.claude/projects/*/<id>.jsonl`, `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl` plus `archived_sessions`,
   `$GROK_HOME/sessions/<cwd>/<id>/updates.jsonl`, and `~/.gemini/antigravity-cli/conversations/*.db`), skips every Agent Session already in the ledger, and keeps one
   content-free aggregate per file in `external_agent_usage` by the same fingerprint rule. Files are read newest first
   in the background: a first scan of years of history takes about a minute, so the report waits at most a second,
   answers with what is cached, and reports how many transcripts remain; the page refreshes every two seconds until
   none do. The working directory comes from the Grok directory name or the first records of a Claude or Codex
   transcript.
5. **Pull requests.** URLs an Agent created are resolved through `gh pr view` in a bounded background pass (at most 40
   per pass, open ones rechecked every 30 minutes, merged and closed ones never). Until resolved they count as pending.

### Provider rules

- **Claude Code** repeats a message's growing `usage` on every streamed block. Records are merged per message ID by
  per-field maximum; summing them would multiply-count.
- **Codex** reports each request's own usage (`last_token_usage`) beside the thread's running total. An event whose
  total advanced counts its request, ccusage's rule: a forked thread's running total starts from its parent's, and a
  reverted thread's from the whole thread's, so a delta from zero would count that history again. Cached input is
  inside `input_tokens`, so it is split out as cache reads. Reverting a thread (Esc Esc) continues it in a new
  `<thread>_<rollout>` file; the ledger row points at the current rollout, so the ledger scan also reads the thread's
  earlier rollouts as one chain, keeping their turns in the hours they happened. Codex releases from June to August
  2026 also replayed the parent's events at the head of a forked subagent rollout, rewritten to one instant; a forked
  rollout that opens with two events within a second skips that burst. The processing tier comes from
  `thread_settings_applied`: requests at `priority` (Codex fast mode) or `flex` are priced at the multiple of the list
  price LiteLLM's `*_priority` and `*_flex` rates state.
- **Grok Build** reports exact per-prompt usage on `turn_completed`, deduplicated by prompt ID.
- **Antigravity** records one `gen_metadata` row per billed model call in its WAL SQLite
  conversation database (`~/.gemini/antigravity-cli/conversations/<id>.db`), priced from the Gemini
  API list-price snapshot (see [Antigravity](antigravity.md#conversation-database)).

A billed unit (Claude `message.id` plus `requestId`, Grok prompt ID) can appear in more than one file:
`claude --resume <id> --fork-session` and a Grok resume or fork copy the earlier records, IDs and timestamps
unchanged, into a new file, and a forked Claude subagent's side file repeats its parent's last message. Each aggregate
keeps one-way digests of the units it counted (`keys`) and its file's creation time (`bornAt`); the earliest-created
file owns a shared unit, and later files skip it. When a copy happened to be scanned before its source, indexing the
source invalidates the copy, which the same sync rescans.

Active time sums gaps of at most five minutes between consecutive records of a main transcript; subagent files add
tokens but not time.

## Live conversation readout

An Agent Terminal's status bar shows its bound conversation's running usage (`1.2M · $3.40 · wk 28% left`) and opens this
page on click. The Renderer polls `terminal.agentUsage` every two seconds; Server Core (`LiveAgentUsage`,
`apps/server/src/domains/usage/live-usage.ts`) keeps one `IncrementalUsageScan` per Terminal, so each poll parses only
records appended since the last one, and prices the result with the same rules as the report. The conversation's files
(Claude subagent side files, a reverted Codex thread's earlier rollouts) are relocated at most every 15 seconds; a
rebind to another conversation starts over. Nothing is written to the ledger: the report still counts the conversation
from its own scan.

A Claude subagent's task tab shows that subagent's own share the same way (`terminal.agentTaskUsage`): the scan keeps
each side file's usage apart as it folds it in, and `subagents/agent-<id>.meta.json` names the spawning tool call, which
is the Chat's task id. A Claude workflow member's file under `subagents/workflows/<runId>/` is priced under its
member task id (`workflow:<runId>:<agentId>`), so the workflow tab can show each member's cost; the run journal beside
them is not a transcript and is skipped. A unit the side file repeats from its parent stays with the parent, so the subagents never add
up to more than the conversation. These tokens replace the `total_tokens` Claude Code reports for the task, which is
only its latest request's context plus output. Codex and Grok Build keep no per-subagent transcript, so their task
tabs show the provider's count and no cost.

## Plan limits

The status bar lists the live plan windows shortest first, as what is left (`wk 28% left`; Chinese `本周剩余 28%`),
appends a minute reset countdown in parentheses whenever a displayed window resets in under an hour (`wk 28% left (resets in 10m)`;
Chinese `本周剩余 28%（10 分钟后重置）`), and turns
`--warning` once any window it shows has used 90%, hits its configured `usageGuard` threshold, or is ahead of pace.
Providers with plan limits also show an inline **Max limits** quick editor (`UsageGuardQuickControl`) in the status bar
hover card, the Usage page, and the single-Session Usage page, synced with **Settings › Agents › `<Provider>`**
(`ProviderUsageGuardEditor`). When a window uses a custom threshold, the hover card appends a `max N%` suffix and the
Usage pages draw a vertical marker on its remaining-percent bar at `100 - threshold`. The weekly window is named
`wk` rather than `7d`, which read as seven days until reset. Which windows the chip shows follows
`statusBar.usage.limitWindows`. Its default, `auto`, picks the window that stops the plan in practice: the 5-hour
window for Claude Pro and Max 5x (`5h 62% left`), and the weekly window for every other plan, Codex included
(`wk 28% left`). Claude Code's `/usage` answer names only `max`, so the Server adds the account's rate-limit tier from
Claude Code's global config (`oauthAccount.organizationRateLimitTier`, e.g. `default_claude_max_5x`) as
`rateLimitTier`. When the plan's pick has no live reading, `auto` shows the other window. `fiveHour`, `weekly`, and
`both` fix the choice. The hover card lists every window with its reset either way. The figures are account-wide:
the newest reading Server Core has from any conversation.

- **Codex** writes its windows into the rollout, which the live scan already reads.
- **Codex banked resets** (reset credits: stored, one-time resets the user spends when they choose) are not in the
  rollout. While a Codex Chat is open, `PlanLimitRefresh` also asks it through `ResetCreditRefresh`
  (`reset-credit-refresh.ts`), at most every five minutes, and the Chat's `account/rateLimits/read` answer carries
  `rateLimitResetCredits` (`availableCount` plus one row per credit with `status` and `expiresAt` in Unix seconds;
  parsed by `codexResetCredits`). The hover card adds a `Banked resets` row (`2 · next expires in 3d 4h`) while at
  least one card is held, and the chip takes the warning tone within 24 hours of the soonest expiry. The row is
  stateless: it shows for as long as the condition holds, never as a one-time popup. A PTY Codex Terminal with no Chat
  open is not asked, so the row appears only after a Codex Chat has run; an account or Codex build without the field
  shows no row.
  **Use reset credit** sits beside the count in the hover card (Codex only; the hover card turns interactive for it).
  It is enabled while a plan window has 10% or less left (`isResetCreditRedeemable`, from Synara's rule) and always
  asks first, because spending is irreversible. It calls `usage.redeemResetCredit` (owner-only), which
  `ResetCreditRedeemer` serves through the open Codex Chat: a fresh `account/rateLimits/read` must still qualify, then
  `account/rateLimitResetCredit/consume` is sent with the attempt id as `idempotencyKey` (no `creditId`, so Codex
  picks the next credit). The result is a closed outcome (`reset`, `alreadyRedeemed`, `nothingToReset`, `noCredit`,
  `notEligible`, `unavailable`, `unconfirmed`); `unconfirmed` (timeout or dropped connection) keeps the attempt, and
  the next click offers `Check Again` with the same key and no new window check, so a request that did land is
  reported `alreadyRedeemed` instead of spending twice. Each attempt logs `usage.reset_credit_redeem` (outcome,
  `isRetry`, duration; never ids). Nothing is spent without an open Codex Chat; a PTY Terminal cannot spend one.
- **Claude Code** records no limits in its transcript, so Caxri reads them the way T3 Code does. While a Claude Chat
  is open and its provider process runs, `PlanLimitRefresh` (`apps/server/src/domains/usage/plan-limit-refresh.ts`)
  asks the Chat on each status-bar poll, and the Chat's `ClaudePlanLimits` (`providers/claude/plan-limits.ts`) asks the process
  for its `/usage` answer through the Agent SDK's usage control request at most once a minute. In between, each
  `rate_limit_event` a turn streams replaces its window (the event's utilization is a 0 to 1 fraction, unlike the
  answer's percentage); an event before the first answer is dropped. The process uses its own credentials, so Caxri
  never reads the Keychain. A PTY Claude Terminal or a stopped Chat is never asked and never started for it, so its
  limits show only after a Claude Chat has run. An API-key account has no plan windows.

The phone reads the same figures through `mobile.agentChat.readUsage` (every paired role) and lists them in the model
sheet under Plan limits. That read returns the whole `terminal.agentUsage` readout, so the phone's Session usage sheet
shows the conversation's tokens and estimated cost from it too (see [Mobile Conversation](mobile/conversation.md)).

**Weekly daily-allowance chart.** When the active conversation's provider has a live weekly limit window (matched by
model quota group for providers like Antigravity), the status bar hover card replaces the 7-day USD spend bars with each
local day's consumed percentage of that weekly limit and draws a dashed horizontal line at the window's even daily
target (`100 / (windowMinutes / 1440)`, so `1/7 ≈ 14.3%` for a 7-day week; captioned as `target` / `日均目标`). Today's
bar shifts to `--warning` once it exceeds that daily target. Server Core persists observed weekly deltas in `app_state`
(`weeklyLimitHistory`, retained for 14 days across restarts) and splits cross-day spans by hourly `costUsd` when fully
priced, then `tokens` (covering unpriced models), and finally uniformly. Providers without a live weekly limit keep the
existing 7-day estimated USD spend bars.

**Grouped quota pools & model-picker badges.** When a provider reports independent model quota groups (such as
Antigravity's `Gemini` and `Claude & GPT`), the status bar hover card and Usage pages cluster windows by model group
with the weekly window ahead of the 5-hour window (`orderLimitWindowsForDisplay`), and the Chat model picker
(`groupModelsByQuota`) groups models by their quota pool with each pool's remaining weekly share beside its header so
switching decisions happen in place.

**Pace reminder & even-pace meters.** Every active multi-day limit progress bar on the status bar hover card, Usage
page, and single-Session Usage page draws a vertical even-pace marker at `windowEvenPacePercent` (`remaining time /
window length`) and shades any shortfall between remaining quota and that marker with diagonal `--warning` stripes.
When a multi-day window is projected to exhaust before reset (`limitPaceShortfall` and `windowPaceShortfall`, after the
first tenth of the window has elapsed), the composer strip, status bar hover card warning callout, and Usage page rows
show how many percentage points ahead of pace it is, when it is projected to run out (including a local clock time once
exhaustion is under 24 hours away), and how much earlier than reset that lands (`localizedPaceSummary`). Hiding the
composer strip lasts for the rest of the local day on every Client and across restarts: the Server keeps when each
provider's reminder was dismissed (`app_state` `planPaceDismissals`, written by `usage.dismissNotice` with
`notice: 'planPace'` or the phone's `mobile.agentChat.dismissUsageNotice`) and returns it as
`UsageLimit.paceDismissedAt`, and each device hides the reminder while that time falls on its own local day
(`isPlanPaceDismissed`). Dismissing on Desktop hides the phone's reminder within one read, and the reverse. It also
drops the status bar chip's pace warning for that day; a window at `LIMIT_WARNING_PERCENT` (90%) used still turns the
chip `--warning`. The rule is `limitPaceShortfall` in `packages/protocol/src/domain/usage-format.ts`, shared by
Desktop and the phone.

## Reuse for live readouts

The pipeline is split so a per-conversation readout like the one above can reuse it without the report:

- `IncrementalUsageScan` (`apps/server/src/domains/usage/scanner.ts`) keeps per-file cursors and parser state, so
  calling `advance` again parses only appended records.
- `summarizeUsage` and `pricedUsageBuckets` (`apps/server/src/domains/usage/summary.ts`) total and price one aggregate,
  optionally from a start time.
- `formatUsd`, `formatTokens`, `formatPercent`, and the limit-window helpers (`currentLimitWindows`,
  `remainingLimitPercent`, `windowEvenPacePercent`, `windowPaceShortfall`, `limitPaceShortfall`) in
  `packages/protocol/src/domain/usage-format.ts` keep every surface rendering the same number the same way; Desktop
  localizes durations, limit windows, and pace forecasts in `apps/desktop/src/renderer/src/lib/usage-format.ts`.

## Privacy

Aggregates hold token counts, model names, timestamps, pull request URLs, and truncated SHA-256 digests of message or
prompt IDs only, never prompts, output, or file contents; outside Caxri the stored working directory is the only path kept besides the transcript's own. Logs
(`usage.scan`, `usage.external_scan`, `usage.pricing`, `usage.pull_requests`) carry counts, durations, and closed
reasons.
