---
kind: living
status: current
---

# Session conversation context

Durable record of how Caxri reads a Session's own Agent conversation to answer three questions the
repository alone cannot: _which worktree is this Session actually working in_, _which Linear issue
is this branch about_, and _which pull request did this Session deliver_. Source lives in
`apps/server/src/domains/agents/transcript-session-context.ts` and
`apps/server/src/domains/agents/transcript-pull-requests.ts` (the scanners),
`apps/server/src/domains/session/context.ts` (the shared reader), and
`apps/server/src/domains/project-status/linear.ts` (candidate precedence).

## The surfaces

| Surface                               | Question                                  | Read through             |
| ------------------------------------- | ----------------------------------------- | ------------------------ |
| Workbench Root picker's leading group | Which worktrees did this Session visit?   | `session.workbenchRoots` |
| Status bar's Linear chip              | Which issue is this branch delivering?    | `projectStatus.overview` |
| Session pull request                  | Which pull request did this Session open? | `session.pullRequests`   |

The Session pull request is owned by `SessionPullRequestService`; the status bar and the Status
panel follow its answer instead of asking by branch (see
[External delivery-status queries](external-status-quota.md#which-pull-request-a-session-delivers)).

The status bar overview already refreshed on its own cadence, and the conversation read rides along
with it. The picker's `session.workbenchRoots` read is the one poll the conversation added: while a
Session is still on its own Project root, the closed picker re-reads it once a minute so its trigger
can mark the top-ranked conversation worktree with an accent dot and name it in its tooltip
(`This conversation worked in <branch>`). The read is a local `git worktree list` plus the shared
incremental transcript pass; a Session already on a linked worktree polls nothing, because the
Server ranks nothing for it.

The status bar's pull request chip also says when the conversation is why it is there: its hover
card names the pull request's own head branch, `From this conversation` when the Session's Agent
opened or linked it, and the checked-out branch when the two differ. The Status panel's pull request
row names the head branch in its tooltip under the same condition. Without this, `main  #2018` read
as main's own pull request while the Agent had delivered it from a worktree the Workbench never
checked out.

## What the scanner takes, and what it refuses

One pass over a transcript produces three bounded, most-recently-named-last lists: working
directories, branch names, and Linear markers. The same pass feeds the pull request scanner, which
keeps only the pull request a `gh pr create` returned and the one the Agent last linked in its own
prose.

It reads **prose** (what the user typed and what the Agent wrote) and **tool invocations**: a
shell command line, a `workdir` argument, a `cwd` field. It deliberately does **not** read tool
_output_. A `git worktree list` or a `git log` dump would otherwise backfill the lists with paths and
identifiers nobody in the conversation chose, and the most recently _printed_ worktree is not the one
the Session is working in. The single exception is the result of a `gh pr create` the Agent itself
ran: that output is the pull request this Session delivered.

It also strips harness-injected envelopes before looking for issue markers: `<INSTRUCTIONS>` (Codex's
`AGENTS.md` injection), `<system-reminder>`, `<user_instructions>`, hook output, command
envelopes, and Antigravity's `<ADDITIONAL_METADATA>` and `<USER_SETTINGS_CHANGE>` blocks (while
keeping `<USER_REQUEST>` prose intact). These routinely quote an issue identifier as a _format
example_: a contributor guide that documents "reference issues as `ABC-123`" would otherwise bind
every Session in that repository to `ABC-123`.

Claude Code, Codex, and Antigravity transcripts are supported. For Antigravity's
`.system_generated/logs/transcript.jsonl`, `PLANNER_RESPONSE` `run_command` tool calls pair with
their `GENERIC` results via `step_index` (`planner.step_index + 1 + tool_index`), and a background
command placeholder transitions to a pending task key settled by its matching `SYSTEM_MESSAGE`.
Compact logs may truncate a quoted `CommandLine` with `\n<truncated N bytes>`, so shared unquoting
in `transcript-wire.ts` strips the truncation suffix and any incomplete trailing escape sequence
before scanning.

## The security invariant

**A transcript is a filter over what Git already reported, never a source of authority.**

A directory the Agent printed reaches the user only when live worktree topology independently
reported it, `lstat` confirmed it is a real directory and not a symlink, and discovery produced an
option for it. `rankConversationWorktrees` then reorders those options and nothing else: it sets
`conversationRank`, which the Renderer uses to group. It cannot introduce a root, cannot change an
option's `authorization`, and cannot survive the worktree being removed. A recommended worktree with
no Project still shows `Authorize` and still goes through the ordinary authorization path.

The group is offered only while the Session is bound to the repository's **main** worktree (the case
where the Session has not chosen yet, which is the whole point) and never recommends the main
worktree itself.

Nothing from the transcript is retained beyond the bounded clue lists: no prompts, no Agent output,
no command results. A diagnostics export or a crash dump cannot leak conversation content through
this path.

## Cost model

Scanning is **incremental and shared**. `SessionContextService` keeps one cursor per transcript path
and reads only the bytes appended since the previous visit, so a first visit to a long transcript pays
once and the status bar's minute poll costs a `stat` plus whatever the Agent wrote in that minute. A
transcript that shrank below the cursor (a rewritten or rotated file) resets and rescans from zero.
Every consumer joins the same in-flight read through `SingleFlight`, so a user opening the picker
during a status-bar refresh does not double the work, and the sidebar's pull request sweep keeps no
transcript cursor of its own.

Per line, a record carrying neither prose nor a command is answered from the raw text with two regular
expressions and no `JSON.parse`, which is the overwhelming majority of a real transcript
(reasoning records, token accounting, tool results).

## Citing another Session with `@`

An Agent can be pointed at another Session's conversation. In the Agent Chat composer, typing `@` at
the start of a word lists the other unarchived Sessions that have a Primary Agent, searched by
title; in a Terminal, the [Agent Commands & Skills](agent-actions.md) picker does the same for a
search starting with `@`, because the Agent CLI's own `@` list is not Caxri's to extend. Dragging a
Session's sidebar row onto a Chat cites it the same way at the caret, under the same eligibility rule
(`isSessionReferenceable`), so the Chat shows no drop tint for its own Session. Choosing a
Session sends `session.conversationReference` with only its id, and the Server
(`apps/server/src/domains/session/conversation-reference.ts`) does the rest:

1. It locates the target Session's Primary Agent transcript with `locateAgentTranscript`, the same
   safe open the scanners above use.
2. `readTranscriptConversation` (`apps/server/src/domains/agents/transcript-conversation.ts`) reads
   it from the start through the same bounded line scanner and the same visible-message boundary
   Session content search uses (`extractVisibleTranscriptMessage`). Only what the user typed and
   what the Agent wrote survive: tool calls, tool output, sidechains, and the injected envelopes
   listed above are dropped. Consecutive records of one role merge into one turn, one message keeps
   at most its first 16K characters, and the oldest turns are dropped once the retained text
   passes the budget. A transcript longer than 48 MiB is read only from a window at its end, since
   reading from the start would spend the scanner's 64 MiB budget before the newest turns; the file
   then says that only the most recent part was read. When the request is cancelled, its signal
   stops `scanTranscriptToEnd` at the next 4 MiB pass boundary instead of finishing the read, and
   nothing is written.
3. The Markdown keeps whole messages from the newest backwards within 256 KiB and says how many
   earlier messages it omitted, so the citing Agent never mistakes it for the full record.
4. The file is written to `$TMPDIR/caxri-session-references-<uid>/session-<timestamp>-<uuid>.md`. The
   profile directory is not used because its macOS path contains a space, and an `@` mention ends at
   the first space in every Agent composer. Because the temporary root can be shared, the Server
   refuses a directory that is a symlink or owned by another account, keeps it at `0700`, and
   writes each file with `0600` and an exclusive create.

The Renderer receives only the path and inserts `@<path> contains the conversation from Session
"<title>".` without sending it. That sentence is what the Agent receives, but it is not what the user
sees: `agentChatSessionReferenceRanges` (`packages/protocol/src/domain/session-conversation-reference.ts`)
finds each such span ahead of the generic path parsers, and every Chat surface draws it as one Session
chip, the Session glyph, `@`, and the title. The composer chip is atomic (the caret steps over it,
Backspace and Delete remove it whole, a click selects it, and Undo brings back the typed `@word`), the
sent bubble shows the same chip, and the queue, the message rail, and Copy write it as `@<title>`.
Because the chip is read from the text rather than recorded when chosen, a draft stash, a Session
switch, a restart, prompt history, a queued message, and Edit from here all show it again. The composer's list follows the `@word` at the caret only after the
user edits the draft, clicks in it, or moves the caret with a key: a restored draft that ends in
`@word` does not open the list when the Chat is shown or its composer takes focus. Each write first prunes reference files older than 7 days and the
oldest ones past a 64 MiB total, the retention long pastes use; files the Server did not name are
left alone.

The reference is a snapshot of the conversation at the moment it was chosen. The log records
`session_context.reference_prepared` with counts, bytes, and duration, or
`session_context.reference_failed` with a closed reason (`sessionMissing`, `noAgent`,
`transcriptMissing`, `empty`) and the scanner's failure reason; conversation text never reaches a
log, SQLite, or the reply.

## Which Linear issue the status bar names

Three sources can name an issue, and they are not equally trustworthy:

1. **The pull request description**: a `linear.app` URL or a `Fixes ABC-1` marker. Someone stated the
   link on purpose. This costs nothing extra: `PULL_REQUEST_FIELDS` already fetches `body` into the
   shared `GitHubPullRequestStore` record the overview reads.
2. **The branch name**: `feat/abc-42-router-monitoring`, the shape Linear's own "copy branch name"
   produces.
3. **The conversation**: a marker or URL in this Session's transcript.

The first identifier wins its position, so a branch repeating what the pull request already said does
not produce a second chip or demote the pull request's statement.

### The team-key allow-list

Sources 2 and 3 yield **bare** markers, and a bare `ABC-42` is shaped exactly like `UTF-8`,
`RFC-2119`, `CVE-2024`, and `GPT-4`. Caxri resolves this with one query per workspace per six hours:

```graphql
query TeamKeys {
  teams(first: 250) {
    nodes {
      key
    }
  }
}
```

The workspace's real team keys settle every candidate at once, and settle them correctly. Asking
Linear about each candidate instead would spend a query to learn that a text encoding is not an
issue.

An unavailable allow-list (no `linear` CLI, an unauthenticated workspace, a paused quota) yields an
**empty set**, which admits nothing. "Unknown" must narrow, never widen. It is retried after five
minutes rather than six hours, so authenticating fixes the chip in minutes.

The allow-list is fetched only when a low-precision source actually has a candidate waiting on it, and
a short list of prefixes that are never a team (`UTF`, `RFC`, `CVE`, `GPT`, `SHA`, `AES`, `ISO`,
`HTTP`, `MD`, `WCAG`, `ARIA`) is rejected before that check rather than by it. Without that, ordinary
prose (`SHA-256`, `RFC-2119`) and ordinary branches (`release-1.2`, `feat/add-2fa`) would each send a
real query to the user's workspace just to learn they are not issues. The same list runs at capture
time in the scanner, so a burst of false markers cannot evict the one real identifier the user typed.

A conversation reference that arrived as a full `linear.app` URL carries its own workspace slug and
skips the gate: the URL already proved the workspace.

The Status panel's own Linear rows are unchanged: they read pull request bodies only, with no
allow-list gate, exactly as before.

### Resolution and degradation

Only the **leading** candidate is resolved to a title, workflow state, and URL; the status bar shows
one issue and counts the rest, so resolving the tail would spend a query per refresh on text nothing
renders. A leading candidate that cannot be resolved degrades to the bare identifier: the chip prints
it, is not clickable, and says so in its accessible name.

Issue records live in `LinearIssueStore` (`apps/server/src/domains/external-status/linear.ts`), shared
with the Status panel and governed by the same quota circuit breaker as every other `gh`/`linear`/`vc`
spawn; see [external delivery-status queries](./external-status-quota.md). Failures are cached too,
so a machine with no `linear` CLI does not spawn a doomed process once a minute per open Session.
