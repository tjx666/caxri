---
kind: living
status: current
---

# Antigravity

Caxri hosts Google's Antigravity CLI (`agy`) as a managed Agent Terminal, or runs it as an Agent
Chat over its `agy acp` subcommand (see [Chat](#chat)). Both use the installed CLI and its existing
authentication; Caxri does not install `agy` or call a Gemini API. When resolving `agy` on `PATH`,
Caxri skips the Antigravity Desktop/IDE launcher inside `Antigravity.app` so it finds the
standalone CLI instead. Managed `agy` spawns set `AGY_CLI_DISABLE_AUTO_UPDATE=true` (and helper
probes also set `NO_BROWSER=true`) so background self-updates or OAuth popups cannot interrupt a
running Session or corrupt JSON output. The verified baseline is `agy` 1.4.11 (Terminal) and 1.6.4
(Chat) on macOS arm64.

## Terminal launch

The default argument is `--dangerously-skip-permissions`. Caxri owns conversation identity and the
interactive terminal, so Initial arguments that pick a conversation or leave the TUI (`--`,
`--conversation` and its 1.5.16 aliases `--resume`/`-r`, `--continue`/`-c`, `--print`/`-p`,
`--prompt`, `--prompt-interactive`/`-i`, `--output-format`, `--input-format`) are rejected before
spawning, and so are `--remote-agent`, whose conversation runs remotely and leaves no local
conversation database to restore, and `--hub`/`--hub-port` (`agy` 1.6.0), which serve a local Web UI
instead of the interactive TUI. An initial prompt is passed as
`-i <prompt>`, which keeps the TUI open.

Unlike Claude Code and Grok Build, `agy` accepts no client-chosen conversation id: a new Terminal
starts unbound and learns its id from the lifecycle hooks below. Restore runs
`--conversation <id>` with the exact bound id and first checks that
`~/.gemini/antigravity-cli/conversations/<id>.db` exists; a missing conversation fails with
`agent_session_unavailable` instead of silently opening a new one. An unbound Terminal (no turn ever
ran) restarts as a fresh conversation, since there is nothing to resume. Automatic background
suspension is disabled for this provider.

## Identity and activity

Lifecycle hooks are required for managed Terminal launches, as for Grok Build; a Chat does not use
them. Caxri owns one named hook, `caxri`, in `~/.gemini/config/hooks.json`, whose top-level keys
name independent hooks, so another tool's hooks are never touched. `agy` splits a hook command into
argv instead of running it through a shell, so the handler is `/bin/sh -c '<bridge command>'`, and
every handler must print a JSON object, so the bridge replies `{}`. The bridge forwards bounded
identifiers and event metadata, never prompts, responses, transcripts, or Terminal output: it only
checks that `lastUserInput` is present.

| Event           | Phase                          | Condition                                    |
| --------------- | ------------------------------ | -------------------------------------------- |
| `PreInvocation` | `turnStarted`                  | Only a turn's first call (`invocationNum` 0) |
| `Stop`          | `turnFinished` or `turnFailed` | Skipped while `fullyIdle` is `false`         |

`PreInvocation` runs before every model call, so only the first one starts a turn. A `Stop` whose
`terminationReason` is an error, an invocation or token limit, a user cancel, or a hook termination
marks the turn failed. Both events carry the `conversationId`, which binds the Terminal.
`SessionStart` is deliberately not bound: a subagent's conversation fires it too, with nothing that
tells it apart from the main one, and any identity signal rebinds the Terminal.

Native rename and Agent messaging are unavailable. Messaging stays off as for Grok Build, yet an
`agy` Terminal can still start a delegation through the `caxri` CLI. Agent Actions discover
Antigravity skills from built-in, global (`~/.gemini/antigravity-cli/builtin/skills`,
`~/.gemini/antigravity-cli/skills`, `~/.gemini/antigravity/skills`, `~/.gemini/config/skills`,
`~/.agents/skills`), installed plugins (`~/.gemini/config/plugins/`), and workspace
(`_agents/skills`, `.agent/skills`, `.agents/skills`) directories plus global and workspace
`skills.json` manifests (`entries`, `inherits`, `include_only`, `exclude`); see
`providers/antigravity/skills/actions.ts`. For bound conversations that have written
`~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`, `locateTranscript`
exposes that file to Continue in new Chat, Copy Transcript Path, and Terminal Info without making
it a resume requirement for older DB-only conversations. `SessionContextService`
(`transcript-session-context.ts` and `transcript-pull-requests.ts`) also scans that log for
worktree and branch clues, Linear and acceptance references, and delivered pull requests by pairing
`PLANNER_RESPONSE` `run_command` tool calls with `GENERIC` results by `step_index` and
background-task `SYSTEM_MESSAGE` completions (skipping `USER_INPUT` for pull request attribution,
`thinking`, `GENERIC` outputs for context clues, and injected `ADDITIONAL_METADATA` and
`USER_SETTINGS_CHANGE` envelopes).

## Delegation

An `agy` Terminal can be a delegation target and caller. A target launches with the task pointer as
`-i <pointer>`, and `--model` and `--effort` select the model and thinking level. Initial arguments
are limited to `--model`, `--effort`, `--mode`, `--add-dir`, `--sandbox`, and
`--dangerously-skip-permissions`; it requires `agy` 1.4.11 or later within major 1.

- **Turn identity**: `agy` names no turn, so the bridge names one from `PreInvocation`'s
  `initialNumSteps` (`step-<n>`), the step count a turn starts after, which no earlier turn in the
  conversation shares. `Stop` carries a moved count, so Server Core gives a main-Agent `Stop` the
  turn its launch opened in the same conversation.
- **Correlation**: with delegation digests enabled, the bridge hashes `lastUserInput`, which equals
  the submitted pointer, as the turn's prompt digest; the text itself never leaves the bridge.
- **Completion**: the conversation database records no turn end, so the task enters `collecting`
  only after the matching `Stop`, and a Server restart before it interrupts the task. Collection
  reads the visible messages and takes the last reply after the pointer's latest occurrence.
- **Permissions**: the pointer file lives outside the Project. Without
  `--dangerously-skip-permissions`, `agy` may ask before reading it, and Caxri does not bridge that
  prompt to attention.

A one-time content-free probe of `agy` 1.4.12 confirmed these payloads: `PreInvocation` carries
`initialNumSteps` and `lastUserInput`, `Stop` carries `executionNum`, `terminationReason`, and
`fullyIdle` but no turn id, and the conversation database held the exact pointer and the reply.

## Conversation database

Session search and Usage read `~/.gemini/antigravity-cli/conversations/<id>.db` directly, opened
read-only (`providers/antigravity/conversation-database.ts`). Each conversation is a SQLite database
in WAL mode whose `steps` and `gen_metadata` rows hold protobuf blobs; the field numbers come from the
descriptors embedded in `agy` 1.4.11 and were checked against real databases with a content-free
structural probe. A layout change degrades to missing values, never a throw.

- **Messages**: only `USER_INPUT` and `PLANNER_RESPONSE` steps are decoded, taking the user's query
  and the reply's visible response. Thinking, tool calls, tool output, and system steps are never
  selected. A conversation whose `trajectory_meta.source` is `SUBAGENT` is excluded, like other
  Agents' sidechains.
- **Folder and title**: from `conversation_summaries.db` (`workspace_uris` and `title`); the raw
  first prompt in `preview` is never read.
- **Usage**: one `gen_metadata` row is one billed model call, keyed by conversation id and row index.
  `input` excludes cache reads, which are counted separately, and `output` already includes thinking
  tokens. A running `agy` appends to the write-ahead log, so the change stamp covers the database and
  its `-wal` file, and each refresh re-reads the whole conversation. Protobuf decoding skips unread
  fields via static field whitelists (`protobuf-wire.ts`) to avoid allocating views over large
  blobs during usage and throughput scans. When `response_model` (field 19) is empty, usage falls
  back to normalizing `model_display_name` (field 21, e.g. `"Gemini Neon (High)"` to
  `"gemini-neon"`). Cost uses the Gemini API list price of the model family (`gemini/` LiteLLM
  prefix, `gemini-3.8-flash-n` pricing as `gemini-3.8-flash`, Orchestrator planner/worker IDs such
  as `gemini-flash-worker-agy`, `gemini-4-helium`, and versionless Gemini display slugs mapping to
  their underlying LiteLLM family IDs such as `gemini-helium`), which the bundled price snapshot
  includes for offline use.

The Bot handover's external conversation list does not include Antigravity yet.

## Bundled skills

Caxri installs its bundled skills to `~/.gemini/config/skills/<name>/SKILL.md` globally and to
`<project>/.agents/skills` locally, the same Project directory Codex reads. `agy` 1.4.11 reads both
roots; no environment variable relocates the global one. The installer makes `caxri-cli` a symlink
to a versioned release directory, as for the other Agents; a one-time `agy -p` probe of 1.4.11 listed
the skill from such a Project-local install.

## Conversation title

The metadata probe reads the bound conversation's `title` from
`~/.gemini/antigravity-cli/conversation_summaries.db`, opened read-only. `agy` generates that title
itself; the same row's `preview` holds the raw first prompt and is never read. An unbound Terminal
reads no title, and a missing or invalid value leaves the current title untouched.

`agy` writes local titles in English Title Case on older releases (improved to sentence case in
the user's language in `agy` 1.6.3), and has no rename command (`nativeRename` is `false`). Caxri
keeps generating titles itself (`capabilities.titleSuggestion` is `true`) so Session naming stays
consistent across CLI versions and matches Claude Code and Codex. Naming context comes from the
conversation database's visible messages, not a transcript file. The title stays in Caxri: automatic
naming writes the Session title and its completed naming state directly, and that state keeps a
later probe's `agy` title from replacing it. Before naming completes, the probe's title still shows.

Generation needs `agy` 1.5.24 or later. Each call runs `agy` headless
(`--input-format stream-json --output-format stream-json`, plus `--no-server` on `agy` 1.6.0+ so a
user's `Shared Server` setting cannot route the run into a daemon with their hooks and MCP servers
loaded) on `gemini-helium-low` from a throwaway
`caxri-antigravity-text-*` folder under the system temporary directory, inside the low-cost sandbox
that hides the Project, the global `GEMINI.md` and `AGENTS.md`, and `config/hooks.json` and
`config/mcp_config.json`, so the user's hooks (Caxri's own Session hooks included) and MCP servers
never run for it; `agy` 1.5.24 starts normally without them. The prompt travels on stdin only.
`agy` saves every headless call as a conversation, so after each call Caxri removes its folder and
runs `agy conversations clean --yes` for every summary row whose workspace is such a folder, which
also removes any left by an interrupted earlier run. A folder still on disk and younger than 30
minutes marks a concurrent run, whose conversation is left for a later sweep. The user's own
conversations never match.

## Chat

A Chat runs `agy acp` and speaks ACP v1 through the shared ACP client; [Agent Chat](agent-chat.md#acp-mapping)
owns the provider-neutral mapping. Initial arguments are filtered rather than appended: `--agent`,
`--sandbox`, and `--add-dir` pass through, `--dangerously-skip-permissions` selects full access, and
everything else is dropped because `agy acp` has no model flag. `--model` and `--effort` (an Agent
delegation binding's selection, or the user's own launch arguments) are applied after start through
`session/set_config_option`, layered over the global default and under the Chat's own picker choice;
see the model bullets below.

Chat needs `agy` 1.5.1 or later (1.5.0 added `agy acp` with an editor allowlist; 1.5.1 opened full
model access to all ACP clients). A start fails as `unsupported_version` ("update the CLI") when
`initialize` reports an older `agentInfo.version`, or when the handshake fails and `agy --version`
names an older release, which has no ACP server to answer it.

- `agy acp` picks the conversation id in `session/new`. The Chat binds it when its first turn
  starts, so a Chat that never ran a turn has no conversation to resume. Resume uses
  `session/load`, which replays the history without turn ends, so replayed turns read as completed.
  Matching `session/update` replay frames reset the 45 s idle timeout up to a 120 s ceiling; a
  timeout fails as `handshake_failed` and an unexpected exit as `process_exited`, reserving
  `resume_failed` for a provider rejecting the conversation.
- Caxri's Session instructions (see [Agent delegation](agent-delegation.md)) reach `agy` as
  `_meta.antigravity.systemPrompt.append` on both `session/new` and `session/load`, once
  `initialize` advertises `agentCapabilities._meta.antigravity.systemPrompt.append`. A real `agy`
  1.5.14 probe advertised it and followed the appended text.
- The model and thinking level are the `model` and `thought_level` config options, changed through
  `session/set_config_option`. `agy acp` sends `thought_level` only for whichever model is active,
  so Caxri derives each model family's own supported efforts from `models.availableModels` returned
  by `session/new` / `session/load`, keeping models without levels (such as Orchestrator) from
  borrowing another model's efforts. If a combined model + effort change fails on `thought_level`,
  Caxri rolls back to the previous model.
- The global default is the `model` key of `~/.gemini/antigravity-cli/settings.json`, which `agy`'s
  own `/model` writes as a name from `agy models` with the level inside it
  (`Gemini Neon (XHigh)`; a model listed once, such as `Orchestrator (Carbon)`, has no
  level). Settings › Agents › Default model reads and writes that key against the cached model list
  (stripping ANSI control sequences and matching effort case such as `XHigh`), reports `--model`
  and `--effort` from `agents.antigravity.launch.args` as overrides,
  refreshes from `agy models` whenever the cache is empty or the `agy` binary fingerprint changes
  (for example after an upgrade), and checks the name against `agy models` before saving. `agy acp`
  ignores the key (agy 1.5.14), so a Chat applies the default itself once it starts, then the
  launch's `--model` and `--effort`, then its own picker choice on top; see
  `model-choice/antigravity-defaults.ts` and `restoreChatChoice`. A launch that names a model drops
  the default's level, which was chosen for another model. Each start logs
  `agent_chat.choice_applied` with `trigger: launch` when the launch named a choice. When `session/set_config_option`
  rejects a model switch on an idle process with `Unknown model ID` (excluding internal
  `MODEL_PLACEHOLDER_*` enums), Caxri recycles the idle `agy acp` process once and retries the
  switch. If `session/new` or `session/load` opens with no models at all, Caxri recycles the idle
  process up to twice with brief backoff (1 s, then 2.5 s; canceled immediately if the Chat closes)
  before failing startup as `models_unavailable`. If the opening
  `available_commands_update` arrives without `/compact` (which happens when `FetchAvailableModels`
  hits a transient `EOF` during startup and recovers on retry, leaving the process command registry
  degraded), Caxri waits up to 1 s for opening commands and recycles the idle process at most once;
  if `/compact` stays omitted (for example when account policy disables it), the Chat still opens
  `ready`. Each idle recycle logs `agent_chat.process_recycled` with `reason` (`empty_models`,
  `missing_compact`, or `stale_model`).
- `/logout` is withheld from `available_commands_update` so a Chat command cannot wipe the shared
  machine-wide login. Control commands (`compact`, `goal`, `usage`, `clear`, and `reset`) stay
  turn-exclusive; every other entry is marked `steerable: true` so it appears under `Skills`, submits
  through `agentChat.send`, and can steer a running turn. `/goal` is marked as Antigravity's native
  goal command (`goal: true`) only
  when `agy acp` advertises a single unambiguous built-in `goal` command. Starting `/goal
<objective>` tracks `snapshot.goal` (`pausable: false`) for that turn and clears it when the turn
  ends; `/goal clear` interrupts and clears it.
- During `/compact`, `agy acp` emits a `usage_update` carrying the pre-compaction summarization
  token total; Caxri suppresses `usage_update` frames during compaction and clears the stale context
  reading when compaction finishes, unless `agy` replies "Nothing to compact" (in which case the
  current context reading stays intact). On `session/load` replay, ACP restores completed `/compact`
  turns as `compacted` notices (excluding no-op and in-band error turns), and Antigravity drops the
  stale pre-compaction `usage_update` when the conversation ended with a compaction (a completed
  `/compact` turn or a trailing completed `CHECKPOINT` step in `conversations/<id>.db`) until a
  later non-compaction turn runs.
- `agy acp` (1.5.20+) can frame fatal turn errors (404, 4xx/5xx RPC or numeric HTTP status
  failures, network issues, stream idle timeouts, inline media budget or invalid media errors,
  unavailable-model errors, executor errors, unknown model key, quota) as a plain
  `agent_message_chunk` (`\n⚠ <error>\n`) while still resolving `session/prompt` with `end_turn`
  (or `refusal`). Caxri promotes a sole warning reply (excluding `agy`'s automatic retry chunk
  `⚠ Model produced invalid output.`) or a trailing fatal/quota warning after partial text to a
  failed turn, and runs the quota handler when it matches a usage-limit message.
- Tool calls carry Antigravity's own tool name (`view_file`, `run_command`, `exit_plan_mode`,
  `generate_image`, `call_mcp_tool`, `mcp_*`, Swarm tools, ...) and PascalCase input;
  `providers/antigravity/tools.ts` maps them to the names every Chat surface uses (including
  `ScriptPath` and `Description` subject fallbacks), marks `run_command` failed when
  `rawOutput.exitCode` (or `Command exited with code N`) is non-zero even though `agy` settles it
  as `completed`, projects `update_steps` calls onto `snapshot.plan` instead of noisy tool rows,
  and filters out forwarded child tool calls (`<child-uuid>:<call-id>` emitted by `agy` 1.5.21+)
  since `AntigravityTasks` tracks subagents and Swarms separately (forwarded child permission
  requests still surface to the user). File updates produce compact line-numbered unified diffs
  via `structuredPatch` (falling back to `replacementDiff` past the diff budget) with CRLF
  normalization, and edit approval cards fall back to `rawInput` path fields when diff content
  has not arrived yet. A rejected command goes back to `in_progress`, so only the Chat's record of
  the user's answer marks it declined.
- Context usage is the latest `usage_update` (`used` of `size` tokens), applied as it arrives and
  after a `session/load` replay; without one it falls back to the prompt result's
  `usage.totalTokens`. When `AGY_CLI_AUTO_COMPACT_OVERRIDE` is set in the launched environment
  (unsigned token count, `K`/`M`, or `%`, honored by `agy acp` 1.5.32+), Caxri resolves it against
  the model's context window (ignoring malformed, non-positive, or `>= contextWindow` values) and
  populates `compactWindow` and `autoCompactThreshold` on `usage` so the context meter, 85%
  high-context prompt, and cache-notice floor align with the override. Because `agy acp` does not
  expose a Claude-style `/context` composition RPC, Caxri also reads the newest non-zero
  `gen_metadata` row from `conversations/<id>.db` to populate `usage.breakdown` (`Cached input`,
  `New input` including `cacheWrite`, and `Output`, matching Codex) when it aligns with the
  reported context total, and omits it when absent or stale (such as right after `/compact`). The
  cache notice assumes the Gemini API's default 60-minute cache lifetime, an estimate.
- The permission level and plan mode are session modes (`default`, `accept-edits`, `auto`,
  `plan`), switched in place; full access is a launch flag and restarts. See
  [Permission level and plan mode](agent-chat.md#permission-level-and-plan-mode). In plan mode the plan arrives as a
  `write_file` artifact with `ArtifactMetadata.RequestFeedback`, which the Chat shows as a proposed
  plan with Start Building.
- Questions from `agy`'s `ask_question` tool arrive as an ACP form elicitation (`elicitation/create`,
  `mode: 'form'`), which `agy` sends only after `initialize` advertises `elicitation.form`; without
  it the tool call stays `pending` and the turn ends unanswered (agy 1.5.16). Each `qN` property is
  a question: a `string` with `oneOf` choices, or an `array` whose `items.anyOf` makes it
  multi-select, with a free-text `qN_other`. The Chat shows it as a question card keyed by the tool
  call, turns the leading `(Recommended)` title into the card's recommended choice, and answers
  `{ action: 'accept', content }` with each picked choice's `const` and typed text in `qN_other`;
  a skipped card answers `{ action: 'cancel' }`. See `providers/antigravity/questions.ts`.
- Images are ACP `image` content blocks; the user message keeps only the Client's thumbnails. On
  `session/load` replay, `agy acp` replays only text chunks for user messages, so Caxri restores
  image placeholders and originals from `UserInput.media` in `conversations/<id>.db`: legacy inline
  bytes (`inline_data`, field 2) and `agy` 1.6.x uploaded files under
  `brain/<ownerUuid>/.user_uploaded/` referenced by `uri` (field 5) or `source_uri` (field 25),
  opened through `openSafeAgentTranscript`.
- A message sent while a turn runs is a second `session/prompt`: `agy acp` ends the running request
  with `end_turn` and carries on with the new message in the same turn, so the Chat ignores the
  superseded answer and shows the message as steered. A delegating Agent's redirect
  (`agent delegate redirect`) takes the same path into the exact running turn.
- `agy acp` answers `session/prompt` with `end_turn` once it moves a slow foreground command to the
  background, then reports the command finished later (agy 1.5.14: a 25 s `sleep` ended the prompt
  at about 16 s and finished 8 s after it). The Chat keeps such a turn running until every
  foreground command (`run_command` without `IsDaemon`) that is running has finished; a declined
  command, which agy leaves `in_progress`, a daemon, and a command confirmed to have moved into
  `agy`'s asynchronous background task manager (either over ACP or in `logs/transcript.jsonl` via
  `Tool is running as a background task with task id:`) do not hold it. Stop ends a held turn as
  interrupted. See `providers/acp/running-tools.ts`.
- Subagents, Swarm workers, and background shell commands (`run_command` daemons, ACP background
  handoffs, and `task-<N>` entries in `logs/transcript.jsonl`) are projected read-only into
  `AgentChatSnapshot.tasks` and per-task projections by combining live ACP signals with bounded
  reads of `brain/<conversationId>/.system_generated/` (`subagents/*.json`, `swarm/members.json`,
  `logs/transcript.jsonl`, and incremental UTF-8 tails of `tasks/task-<N>.log`), since `agy acp`
  emits no structured ACP task stream. Background shells release a held turn once `transcript.jsonl`
  confirms handoff, keep their timeline row running after the turn ends, pair
  `manage_task(Action: "kill")` with canceled terminations as `stopped`, and reconstruct output from
  `tasks/task-<N>.log` on demand. Tasks are marked non-stoppable (`canStop: false`), and missing or
  changed local files degrade silently. See `providers/antigravity/tasks/`.
- A prompt that fails with Antigravity's used-up quota (`You have exhausted your quota on this
model.`, the subscription's `Individual quota reached. ... Resets in 2h21m53s.`, or
  `RESOURCE_EXHAUSTED`) fails the turn with a usage-limit notice. Its reset comes from the
  message's Go duration when it names one; the window, and a reset the message lacks, from a fresh
  `/usage` reading (see [Plan limits](#plan-limits)). Continue in another Agent and auto-continue
  use the notice; auto-continue sends a hidden prompt (`continuation/usage-limit-continue-prompt.ts`)
  as a Claude Chat does, since `agy acp` starts no turn without input, and a replay keeps it hidden.
- Edit from here and Fork from here copy the conversation, since `agy acp` cannot truncate or copy
  one: `copyAntigravityConversation` snapshots `conversations/<id>.db` with `VACUUM INTO`, cuts the
  copy just before the message, and gives it a new id. An edit then switches the Chat to the copy,
  so the original conversation stays whole in agy's own history. The copy drops every
  `gen_metadata` and `executor_metadata` row: they hold per-call usage and executor state, not
  history, and kept rows would count the original's usage twice. A real `agy` 1.5.14 probe
  resumed such a copy with exactly the kept turns and none of the cut ones. Before cutting, the
  record's newest user steps must match the Chat's user messages from the edited one on, steered
  ones included, or the action is refused and nothing changes. File restore stays unavailable:
  agy keeps no file checkpoints.

## Plan limits

`agy usage --json` (`agy` 1.5.22 or later) reads the account's quota without a model turn
(`num_turns: 0`, zero tokens), so reading it spends no quota. Caxri does not use the older
`agy -p /usage --output-format json`, which prints the same JSON through print mode: with
`disableSlashCommands` in the user's `settings.json`, print mode sends `/usage` to the model as a
prompt, so every reading would start a billed turn and save a `/usage` conversation (verified on
1.5.28). Its answer groups models that share
a quota (`Gemini Models`, `Claude and GPT models`), each with `5h`, `weekly`, or `monthly`
buckets and the fraction left. `providers/antigravity/usage-command.ts` maps each enabled bucket to
a usage-limit window with its `group` (`Gemini`, `Claude & GPT`), keeping the shortest windows
across model groups before applying the four-window cap (while preserving group order
shortest-first, `5h` before `weekly`) and clamping fractions above 1 to 0% used; the status bar
names the group and shows only the groups the conversation's
models belong to, and `usageLimitedUntil` treats the account as limited only while every group is
used up.

A running Chat reads it at most once a minute when the status bar asks (`AntigravityPlanLimits`),
or at its next tool call while a turn runs, and afresh after a turn fails on the quota. Every
reading also reaches the usage guards, which apply the provider's configured 5-hour and weekly
thresholds independently per model group (see [Switching quota groups](#switching-quota-groups)). An Antigravity Terminal without a running Chat (a PTY
`agy`, or a stopped Chat) still shows the limits: one shared reader runs the same command at most
once a minute, without starting a Chat (`AgentChatService.readPlanLimits` via
`antigravityChatDriver.readStandingPlanLimits` in `providers/antigravity/standing-plan-limits.ts`). Sign-in
status for the new-Agent menus uses `agy login --status` (`agy` 1.5.28 or later, with
`ANTIGRAVITY_HELPER_ENVIRONMENT`), a local check that handles both Google OAuth and
`GEMINI_API_KEY` without a remote quota round trip (exit 0 signed in; exit 1 with `not signed in`
signed out). `readVersion` also passes `ANTIGRAVITY_HELPER_ENVIRONMENT` for `agy`. A signed-out
Antigravity row in the new-Agent menus offers "Sign in…", which types `agy login` into a new Shell
Terminal; it opens the browser sign-in and exits.

## Switching quota groups

A used-up group leaves the other group usable, so a Chat can move to its models instead of waiting
(issue #4339). `antigravityFallbackModel` picks the model a card offers: one of another group whose
windows all have room (below that group's configured 5-hour and weekly thresholds, short of a
used-up weekly window), Claude Opus first.

- A turn that failed on a used-up group gets the model on its usage-limit notice
  (`usageLimit.switchModel`), and the card offers "Continue with {model}".
- Under `agents.providers.antigravity.usageGuard`, Antigravity defaults to
  `DEFAULT_ANTIGRAVITY_SESSION_USAGE_GUARD_PERCENT` (97%) for 5-hour windows and
  `DEFAULT_WEEKLY_USAGE_GUARD_PERCENT` (99%) for weekly windows, applied independently to each
  model group (`Gemini`, `Claude & GPT`). When a group's 5-hour or weekly window reaches its
  configured threshold, the usage guards hold only the Chats running that group's models: the
  running turn stops, new requests are refused, and the composer card offers "Compact and continue
  with {model}" when the other group has room. For the default 5-hour threshold, the 3% reserve
  pays for one `/compact` on the current model while its cache is warm, so the model that takes
  over writes a short summary into its cache instead of the whole conversation. `agy` refuses a
  group with about 0.5% left (1.5.28) and a reading can be a minute old, hence 3% rather than 1%.
  "Allow this Chat" lets only the current Chat spend the reserved quota on that group's window;
  "Continue all" lifts the guard for that group's window across all Chats.

Both go through `agentChat.continueWithModel` (`model-choice/chat-model-switch.ts`): an optional
compaction (a failed or timed-out one still switches), the model switch, and, when the limit or
the guard cut a turn short, a hidden continuation prompt. A model switch re-checks the guard, so
the card leaves once the Chat runs a model whose group has room.

## Verification boundaries

Automated tests use repository-owned fakes
(`apps/server/src/domains/agent-chat/__tests__/fixtures/fake-antigravity-acp.ts`) and isolated
homes; they never invoke the host `agy`. The ACP shapes, hook payloads, and state layout were
checked once with a content-free local probe of `agy` 1.4.11, and the session modes, image
prompts, steering, `usage_update`, plan artifact, and `/usage` answer with `agy` 1.5.14. The
question form, its answer, and its free-text answer were checked with `agy` 1.5.16 on a synthetic
prompt, and the `.user_uploaded` media layout (`uri` field 5 / `source_uri` field 25 without
`inline_data`) was checked with a content-free structural probe against `agy` 1.6.4.
