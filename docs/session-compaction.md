---
kind: living
status: current
---

# Session compaction

Caxri compacts Agent conversations in three ways: a batch command the user runs, the same batch after
interrupting every running turn ([Interrupt and compact](#interrupt-and-compact)), and idle compaction
that Server Core runs for a large Claude Code, Grok Build, or Antigravity Chat shortly before its prompt
cache expires, or for a long Antigravity Chat as soon as it goes idle
([Idle Chat compaction](#idle-chat-compaction)).

## Batch command

Run **Session: Compact Recently Idle Sessions** from the Desktop command palette (it is also
found by searching `warm cache`) before leaving
long conversations idle. One invocation checks visible, unarchived Sessions and submits native
`/compact` to their eligible primary Claude Code or Codex Agent. It does not restart stopped Agents
or touch Grok Sessions.

The notification reports submitted requests and skipped or unconfirmed outcomes. Submission is not
proof of finished compaction; the native Agent window shows its progress. Results remain in notification
history. One failed Session does not prevent the remaining Sessions from being checked.

[Airplane Mode](airplane-mode.md) interrupts the running turns, runs the same batch before it stops
every Agent, and waits for the submitted compactions to finish. A PTY turn it interrupted with a
provably empty composer has no idle proof (an interrupt sends no `Stop`), so its empty-composer
proof stands in for one.

## Interrupt and compact

**Session: Interrupt and Compact All Sessions** compacts now, without waiting for turns to end or for
the prompt cache to near expiry, and without stopping anything. Server Core
(`SessionInterruptCompaction` in `apps/server/src/domains/session/interrupt-compaction.ts`) interrupts
every running primary Agent turn the way [Airplane Mode](airplane-mode.md#entering) does (a Chat's
Stop, or a standalone Escape to a PTY whose composer is provably empty; any other PTY turn keeps
running), waits up to 15 seconds for those turns to settle, then runs the batch above. The
interrupted Agents stay idle afterwards; nothing tells them to continue. The notification leads with
the number of interrupted turns. The command is refused while Airplane Mode is on, and each run logs
`session.interrupt_compaction` with its running, interrupted, and submitted counts, whether every
interrupted turn settled, and its duration.

## Cache estimates

Server Core reads a bounded, provider-authorized native transcript tail. It uses the latest request's
input usage, not cumulative usage or transcript file size. No transcript content reaches notifications,
diagnostics, or application storage.

- Codex: `last_token_usage.input_tokens`, falling back to `total_tokens` when input is zero; 30 minutes,
  or no expiry when `$CODEX_HOME/auth.json` reports a ChatGPT sign-in (`auth_mode` `chatgpt` or
  `chatgptAuthTokens`), whose cache OpenAI keeps indefinitely. A missing or unreadable file keeps 30 minutes.
- Claude: input, cache creation, and cache read tokens combined; explicit one-hour cache creation takes
  precedence over five-minute creation. A cache-read-only turn can reuse preceding lifetime evidence
  within the current compacted segment. Missing lifetime evidence falls back to one hour.
- A native compaction boundary retires preceding usage. A Session becomes eligible again only after a
  new request supplies usage and a new safely observed turn completes.

These defaults are estimates, not a promise of provider cache hits. Custom providers, older models,
routing changes, and changed prompt prefixes may differ. Requests at or beyond their estimated expiry,
future timestamps, and missing usage are skipped. See [OpenAI prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)
and [Claude prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching).
Compaction itself may consume tokens and can change which prefix is reusable.

## Session state

A batch compaction is maintenance, not work the user asked for, so it leaves the Session's state
untouched: the Desktop sidebar shows no compacting spinner, the Session stays out of the mobile
Running group, and finishing marks nothing unread. The Chat itself still shows the provider's own
compaction progress. Before delivery the Server opens a maintenance window on that Terminal
(`AgentMaintenanceTurns` in `apps/server/src/domains/agents/maintenance-turns.ts`) that absorbs the
one compaction turn's lifecycle signals. Permission prompts and provider identity changes still pass.

The window closes when that turn or its compaction finishes, a second turn starts (someone else's
work, which shows as running), the user types into the Terminal, delivery fails, the Agent retires,
or the compaction timeout elapses. Each close logs `session.compaction_maintenance_ended` with its
reason, duration, and absorbed signal count. A `/compact` the user types never opens a window and
shows as running like any other turn.

## Input and process ownership

The command writes to the existing managed Agent. Opening another process with `--resume` or a new
app-server is not an attachment to the live TUI. Codex's [`thread/compact/start`](https://developers.openai.com/codex/app-server)
requires the thread in that server; it does not compact an unrelated embedded TUI's in-memory context.

To protect drafts, Caxri requires an observed standalone Enter followed by an authenticated native
turn start and completion, with no additional input in between. This also excludes a draft typed while
the previous turn was running. Unknown, restored, queued, and permission-interrupted input states are
skipped rather than cleared. After restarting Caxri, complete a normal turn before batch compaction can
safely target that Session. Existing manual `/compact` remains available.

A primary Agent Chat needs no input proof: its composer draft never reaches the provider, and its own
projection says whether it is idle. The Server compacts a Chat only while its provider is running,
bound to an Agent Session, and reports no turn, approval, operation, or queued message
(`AgentChatService.idleLaunchId` with `isCompaction`). A running background task (a background shell,
a CI watch) does not make the Chat busy: compaction only summarizes the conversation and leaves the
task running, and the Session's activity stays `running` until such a task drains, so neither gates
it. It then runs the provider's native compaction (Claude Code's
`/compact`, Codex's `thread/compact/start`) through the Chat's send chain with
`AgentChatService.compactIdle`, which rechecks that the same launch is still idle. A stopped or
suspended Chat, or one with no provider in this Server Core, is reported `not_running` and is never
started for this. A Chat that left the idle launch before delivery reports `changed`, and a provider
without a native compact command reports `unsupported`.

The Server rechecks primary Terminal, provider binding, Session visibility, launch generation, turn,
and idle proof after its asynchronous read and immediately before submission. It consumes input proof
before writing, so repeat clicks and ambiguous delivery never trigger automatic retries. Ordinary
human input remains available; the command does not take over the user's keyboard.

Each request checks at most 200 Sessions and reports any deferred count. Reads are sequential to bound
memory use. A delivered command proceeds in the provider independently of the batch notification.

## Idle Chat compaction

A primary Agent Chat on Claude Code, Grok Build, or Antigravity is compacted automatically when it
sits idle long enough that its prompt cache is about to expire, so the next message re-reads a summary
instead of the whole conversation. A long Antigravity Chat is also compacted as soon as a turn ends
([Eager Antigravity compaction](#eager-antigravity-compaction)). Caxri does not compact PTY Terminals. Claude Code has an idle compaction of its
own, but an upstream remote flag decides whether it runs, so a PTY Agent may get no idle compaction at
all and Caxri cannot guarantee one.

`ChatIdleCompaction` (`apps/server/src/domains/session/idle-compaction.ts`) sweeps live Chats every 30
seconds. A Chat is due when `agentChatIdleCompactionAt` (`packages/protocol/src/agent/agent-chat-usage.ts`)
returns a time and that time has passed:

- the provider is Claude Code, Grok Build, or Antigravity; Codex is excluded because a ChatGPT sign-in
  keeps its cache with no expiry, and its API-key cache is cheap to rebuild;
- the context holds at least 80,000 tokens on Claude Code and Grok Build, where a summary is cheaper
  than rewriting an expired cache (Claude Code's own 200,000 default sits above its 167k autocompact
  point on a 200K window, so such a Chat never reached it), or 150,000 tokens on Antigravity: a week of
  `agy` usage showed that 73% of the Chats an 80k floor would compact never got another message, and
  each `agy` compaction reads the whole context and writes 3.5k to 4.7k output tokens, while 150k cut
  the compactions by 40% and kept about 90% of the saved re-reads;
- the cache lifetime is at least 60 minutes (Claude's observed lifetime; Grok Build uses a 60-minute
  estimate because xAI publishes none, and Antigravity the Gemini API's 60-minute default, which
  measured `agy` calls match: 91% of the context still hit the cache after a 45 to 54 minute gap, 47%
  after 54 to 65 minutes);
- 90% of the lifetime has passed since the latest response (54 minutes of a one-hour cache);
- the conversation did not end with its Session's merged pull request (`isAgentChatEndedByMerge`): the
  pull request merged and no message but Caxri's own merge notice reached the Chat since. Such a
  conversation most likely ends there, so a summary would spend a provider request nobody reads; that
  response is logged as `pull_request_merged` instead. A follow-up message after the merge keeps the
  Chat compacting as usual. The pull request comes from the last Session pull request resolution held
  in memory (`PullRequestSettlementWiring.pullRequest`), never a new GitHub lookup.

The compaction goes through the same `AgentChatService.compactIdle` path and maintenance window as the
batch command, so it never wakes a stopped Chat and never reaches Session state. Each response is tried
once: a compaction resets the response time, and a refused or failed attempt waits for the next
response. A Chat that stays busy through the whole window is given up as `cache_expired`. Every attempt
logs `session.idle_compaction` with its closed `outcome`, provider, context size, and idle time.

Before sending, an idle compaction asks the provider for its plan limits (Claude Code's `/usage`
answer). When a window is used up and no credits keep the account working, the command would only
fail into the limit, so nothing is sent: the attempt logs `usage_limited` and records
`idleCompactionHold` (the response it holds and the limit's reset) on the Chat snapshot.
`agentChatIdleCompactionAt` reads that hold on both Server Core and Desktop: when the reset comes
before the cache expires, compaction moves to 30 seconds after the reset and runs then; otherwise the
response is not compacted at all, the idle suspension hold ends, and the cache row falls back to its
expiring and expired notices, so the user decides how to go on (reply anyway, or continue in a new
Chat). A provider without a plan-limit read (Grok Build) compacts as before. If the compaction still
fails, the provider's error notice is headed `Idle compaction did not run` instead of reading like a
failure of the user's own command.

Because a suspended Chat is never started to compact, idle suspension waits for this one: while a Chat
is eligible, its current response has not been attempted, and its cache has not expired
(`ChatIdleCompaction.isPending`), the idle rule leaves it running, unless the conversation ended with its merged pull request ([Agent suspension](agent-suspension.md#agent-chats)).
The hold ends once the attempt finishes, whatever its outcome, or the cache expires, and it never
covers the compaction's own response, so a Chat still above the threshold afterwards is not kept
resident one cache lifetime after another.

The composer's cache row says `Auto-compacts in N min` while a compaction is pending, and the resulting
transcript notice says it was compacted while idle. That label is live only: a history replay shows it
as a manual compaction. The `agentChat.idleCompaction.enabled` setting (on by default) turns the feature
off for both the Server sweep and the composer row.

### Eager Antigravity compaction

`agy` compacts its own conversation only near 510,000 tokens, a server-side setting the user cannot
change, so a long Antigravity Chat keeps running every model call of every turn on a context well
past 200,000 tokens. A week of `agy` usage put 18% of the calls above 200k, and those calls spent
31% to 48% of the Gemini quota. Caxri therefore compacts a primary Antigravity Chat whose context holds
at least 180,000 tokens as soon as its turn ends and it is idle, instead of waiting for the cache to
near expiry: the compaction reads the context while the cache is still warm, and the next turn starts
from the summary.

- The trigger is the same `agentChatIdleCompactionAt` time, set to the latest response instead of
  minute 54, so it runs on the next 30-second sweep. Everything else is shared with idle compaction:
  the idle check (a queued message or a running turn waits), the plan-limit hold (a used-up Gemini
  quota sends nothing and moves the attempt past the reset), the merged pull request skip, the
  suspension hold, the maintenance window, the `agentChat.idleCompaction.enabled` setting, and the
  `session.idle_compaction` record (an eager one logs an `idleMs` under a minute).
- A delegated child Chat (a `review`, `second-opinion`, or other delegated task the user has not
  taken over, `agentDelegations.hasUnmarkedTask`) is never compacted eagerly: such a child most
  often ends after one turn, so the compaction's full context read and 3.5k to 4.7k output tokens
  would buy a summary nobody reads. The idle compaction before its cache expires still applies,
  since it only runs while the child stays alive. Once the user takes the child over, it compacts
  eagerly like any other Chat.
- A message the user sends while the compaction runs waits for it, like any message sent during a
  turn.
- A compaction's own response is never compacted eagerly again. `agy` reports no context after
  `/compact`, so the next response is the user's; one that still reports 180k or more falls back to
  the usual minute-54 compaction.
- The composer shows no `Auto-compacts in N min` countdown for an eager compaction, since it runs
  within seconds; the transcript notice still says the Chat was compacted while idle.
