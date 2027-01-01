---
kind: living
status: current
---

# Mobile authorization

Server Core is the authority for paired devices. The gateway authenticates the device credential and
stored generation, then obtains a principal containing its role and granted Project IDs. Every
encrypted request checks that principal against the current registry record before dispatch. The
dispatcher also grants only the capabilities for that role.

## Current method grants

Each row names every gateway method the role adds to the preceding one;
`apps/server/src/core/mobile/__tests__/role-capabilities.test.ts` fails when this table and
`apps/server/src/core/mobile/role-methods.ts` disagree.

| Role      | Additional methods beyond the preceding role                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `view`    | `mobile.dashboard`, `mobile.session.{show,archived,recent,search}`, `mobile.timeline.{read,readMessage}`, `mobile.changes.{list,diff}`, `terminal.preview`, `mobile.panels.list`, `mobile.tree.children`, `mobile.files.{list,read,search}`, `mobile.attention.list`, `mobile.agent.{availability,actions}`, `mobile.agentChat.{read,requests,readImage,readTask,readHistory,readHtmlRender,readUsage,dismissUsageNotice,readMessage}`, `mobile.video.{read,open}`, `mobile.pullRequest.read`, `mobile.workbenchRoot.list`, `mobile.agentUsage.read`, `mobile.update.{check,prepare}`, `mobile.diagnostics.{reportExit,reportHomeNotice}`, `mobile.computer.routes`, `mobile.connection.{diagnostics,speedTest}`, and `mobile.deviceAction.complete`                                    |
| `reply`   | `session.markRead`, `session.markDone`, `mobile.agent.submit`, `mobile.image.upload`, `mobile.file.upload`, `mobile.session.{conversationReference,referenceCandidates}`, `mobile.agentChat.{send,retry,configure,rewind,runCommand}`, `mobile.agentChat.{removeQueued,sendQueuedNow,resumeQueue,takeQueued,readQueued,editQueued}`, and `mobile.agentChat.{usageLimitWait,generateHandoff,bypassUsageGuard,continueWithModel}`                                                                                                                                                                                                                                                                                                                                                         |
| `control` | `agent.control.interrupt`, `mobile.agentChat.{respond,implementPlan,interrupt,stopTask}`, `mobile.agentChat.{fork,continuationTargets,continueInAgent}`, `mobile.session.{create,rename,archive,restore,setPinned,delete,suggestTitle}`, `mobile.session.{menuState,restartAgent,detach,resume,reopenConversation,handOverToBot,takeBackFromBot}`, `mobile.terminal.{takeOver,release,input,scroll,switchSurface}`, `mobile.project.{browse,add,reorder}`, `mobile.computer.rename`, `mobile.files.write`, `mobile.tree.executeCommand`, `mobile.attention.{answer,autoAllowRevoke}`, `mobile.botInbox.{list,reply}`, `mobile.host.status`, `mobile.desktopUpdate.{read,download,install}`, `mobile.preview.{list,open}`, `mobile.workbenchRoot.select`, and `mobile.pullRequest.merge` |

`mobile.agentChat.configure` carries one field-level rule: a `reply` device may switch the model,
effort, and ultracode, but a `permissionMode` or `planMode` change needs `control`, because a
permission level is the standing form of answering approvals (`mobile.agentChat.respond`). The
gateway refuses it from a `reply` device with `FORBIDDEN`.

The method set is explicit. A role grant alone never authorizes a resource: dashboard, Session, and
Terminal reads use principal-scoped queries; an Agent submission also checks the current Primary
Agent endpoint and reserves a durable receipt keyed by device ID, device generation, and
`clientMutationId` before dispatching Terminal input. A request fingerprint rejects reuse of that
identity for different input. Mobile
Session creation checks both the device's Project grant and the current Project record before its
durable write. Local Git mutations and unrestricted `session.create` are outside the gateway
method set; merging a Session's pull request on GitHub is the one remote Git action, described in
[Merging a pull request from mobile](#merging-a-pull-request-from-mobile).

A Project root path never reaches the phone. The gateway reads a Chat Session's root through the
internal `mobile.session.projectRootInternal`, which checks the Session against the device's grant
like any Session read, only to name changed files Project-relative before the projection leaves the
Server.

`mobile.update.check` and `mobile.update.prepare` are granted to every role: they expose only the
update bundle Desktop ships and a short-lived download token for the requesting device; see
[update.md](update.md). Update recovery grants the same two things to a paired, unrevoked device
whose transport version no longer matches, after it proves its credential. It is a separate
pre-authentication exchange outside the dispatcher and method set, so it authorizes nothing else.

`mobile.diagnostics.reportExit` and `mobile.diagnostics.reportHomeNotice` are granted to every role: the phone reports its own previous
abnormal exit or Session home update-banner transitions, and the Server only logs them; see [diagnostics.md](diagnostics.md).

`mobile.computer.routes` is granted to every role: it returns only the private addresses and port the
computer listens on, which every pairing link already carried, so a phone keeps a direct path after
the computer changes networks; see [relay.md](relay.md#route-selection-on-the-phone).

`mobile.connection.diagnostics` and `mobile.connection.speedTest` are granted to every role: they
expose only content-free link metrics and bounded echo/padding frames for the Connection status
screen; see [connection-status.md](connection-status.md).

The read-only panel methods (`mobile.panels.list`, `mobile.tree.children`, `mobile.files.list`,
`mobile.files.read`, and `mobile.files.search`) are granted starting at `view`, since they only project state a device with
access to the Session can already see on the dashboard. Each request re-validates the Session
against the principal's granted Project IDs; `mobile.tree.children` reads the extension tree in that
Session's own scope, so it works whether or not Desktop has the Session focused
([ADR 0019](../adr/0019-extension-view-request-scope.md)). None of the
reads can execute a command or otherwise mutate state. The dispatcher capabilities per role
(`apps/server/src/core/mobile/gateway/role-capabilities.ts`) must cover every allowed method's
required capabilities; a unit test enforces that invariant.

`mobile.project.add` grants the new Project to the requesting device. A live connection adopts a
longer Project list without reconnecting; removing a Project or changing the device identity
still ends the connection.

Pairing defaults to All Projects (`allProjects` on `mobile.pairing.create` and the device record).
Such a device starts with every current top-level Project, and
`apps/server/src/core/mobile/all-projects-grant.ts` appends each top-level Project added later by any
path (Desktop, CLI, import, phone), after every full `state.changed`. The append is additive like
`mobile.project.add`, so the phone sees the new Project on its next dashboard read without
reconnecting. A Project deleted later stays in the grant list as a stale ID. Unchecking All Projects
in Settings pairs a fixed list instead, which a Project added on Desktop never joins. A device that
already holds `MOBILE_MAX_PROJECT_GRANTS` IDs stops gaining Projects and logs
`mobile_gateway.all_projects_grant` with `outcome: capped`.

New pairings always receive `control` for the selected Projects: the Server hardcodes the role at pairing
(`apps/server/src/core/mobile/device-registry.ts`) and no API changes it afterward. `view` and `reply` are defined
and enforced by the gateway but cannot be assigned yet; see [issue #2334](https://github.com/tjx666/caxri/issues/2334). Paired devices live in the Server
database's `mobile_devices` table (gateway preferences in the `mobileGateway` app-state cell), so
an update that rebuilds the database clears them and phones pair again. Revocation rotates the credential and generation, sends a sealed
revocation notice to authenticated connections, and closes them. An old generation cannot resume or
submit another request.

The dashboard returns the current paired device role so the mobile UI can gate Terminal controls.
Desktop queries return a null role. Server authorization remains authoritative: the four
`mobile.terminal.*` control methods (`takeOver`, `release`, `input`, `scroll`) require `control`, the exact active connection and Terminal subscription,
the subscription's Terminal generation, and a fresh principal-scoped Terminal query. A `reply` device
may submit an Agent instruction through `mobile.agent.submit` but cannot take over size or send raw
Terminal keys. `mobile.terminal.scroll` carries only a bounded line count and grid cell; the Terminal
Host encodes the wheel report or cursor keys from its own parsed modes, so it cannot become an
arbitrary-byte input path. Git reads use only `mobile.changes.list` and `mobile.changes.diff`; see
[Mobile Changes](changes.md). No local Git mutation method is granted.
Size leases use the exact connection and subscription as holder; closing that holder cannot release
a newer connection's lease. Terminal observation requires only `view` and never changes Desktop
attachment or size.

## Mobile Session management

`mobile.session.rename`, `mobile.session.setPinned`, `mobile.session.archive`, and
`mobile.session.restore` resolve the Session through the principal-scoped query first, so a Session
outside the device's Project grant reports `NOT_FOUND`. They then call Desktop's own
`session.rename`, `session.setPinned`, `session.archive`, and `session.unarchive` handlers; restore
places the Session at the top of its Project, as Desktop does, and a pin made on the phone is the
same pin Desktop's Pinned group shows. All four require the control role.
Each returns only `sessionId`, and the dashboard carries the new state. `mobile.session.archived` is
a read that lists archived Sessions of granted Projects, newest first, bounded to 64 items within
one frame. `mobile.session.recent` is a read for every role that lists up to 20 active Sessions
across all granted Projects ordered by `lastUserMessageAt` descending, independent of the phone's
active Project filter. `mobile.session.search`, a read for every role, runs Desktop's Session search through
`session.searchInternal` with the device's Project grant as its scope: the search drops other
Projects' Sessions and every external conversation before its result limit, and the reply is cut to
30 rows with snippets clipped around their first match so it fits one frame. A tap on an archived
result restores it through `mobile.session.restore`, so only a control device can open one.

`mobile.session.delete` follows the same rule and calls Desktop's `session.delete`, which removes the
Session's metadata only, never Project files. It skips the native confirmation dialog Desktop opens
on the computer, so the phone asks first in its own sheet. `mobile.session.suggestTitle` is the
read behind Rename with AI: it calls `session.suggestTitle` and returns the suggested name without
saving it, so the user still reviews and saves it through `mobile.session.rename`.

`mobile.agentChat.fork` and `mobile.agentChat.continueInAgent` resolve the Chat Terminal through the
device grant first, then call Desktop's `agentChat.fork` (the whole conversation, or up to the
optional `itemId` a reply's Fork in New Chat names) and `agentChat.continueInAgent`. Each returns the new Session's id so the phone opens it.
`mobile.agentChat.continueInAgent` takes an optional `origin` naming the entry that asked: `menu`
(the default, a manual continuation), `usageLimit` with the failed turn's `turnId` (the usage-limit
card), or `usageGuard` (the usage guard banner). Server Core resolves a repeated `usageLimit` or
`usageGuard` request to the Session it already created, as it does for Desktop's card.
`mobile.agentChat.continuationTargets` lists the other Agents with Desktop's availability reasons
for the Continue in Another Agent picker. All three require the control role.

The Session menu's Agent group follows the same grant-first rule and calls Desktop's own handlers:
`mobile.session.restartAgent` restarts the primary Agent in `resume` mode (`terminal.restart`),
`mobile.session.detach` and `mobile.session.resume` call `session.detach` and `session.resume`
(without a window, so the computer's selected Session stays put), `mobile.session.reopenConversation`
calls `session.reopenConversation`, `mobile.session.handOverToBot` calls `bot.ensure` and then
`bot.session.handOver`, and `mobile.session.takeBackFromBot` calls `bot.session.takeBack`. A
hand-over refusal is a result carrying Desktop's reason, not an error. Restart and Detach end a
running turn, so the phone confirms them in its own sheet. `mobile.session.menuState` is the read
behind the menu: whether Caxri Bot manages the Session, whether the primary Agent holds a
conversation Restart can resume, and the closed conversations Reopen can bring back. All of them
require the control role. Copy Transcript Path, Open in New Window, and Open Project in Editor stay
Desktop-only: they name a path on the computer or open a computer window, which a phone cannot use.

`mobile.terminal.switchSurface` reopens a granted Agent Terminal on the other surface (PTY or
Chat). It resolves the Terminal through the principal-scoped query first, so a Terminal outside
the grant reports `NOT_FOUND` before anything restarts, then calls Desktop's own
`terminal.switchSurface`, which owns the Chat-capability check and the running-turn guard. It
requires the control role, like Stop, because the switch replaces the Agent's process and may end
its turn. Unlike the other `mobile.terminal.*` methods it needs no subscription. Its result is only
`switched` or `turnRunning`; the dashboard carries the new surface.

## Merging a pull request from mobile

`mobile.pullRequest.read` returns the pull request of a Session's delivering repository (the primary
repository's when it has one) from the same `projectStatus.summary` the Desktop Status panel shows:
number, title, URL, lifecycle, check state with the first failed check names, head SHA, and a
`mergeBlocker` (conflicts, failed or running checks, branch protection, a stale base, or unknown
mergeability) derived by `pullRequestMergeBlocker` in `@caxri/protocol`, the rule Desktop's Merge
button also follows.

`mobile.pullRequest.merge` requires the control role, because a merge publishes the Session's work
and Caxri cannot undo it. It re-reads the summary, refuses a pull request that is no longer the
Session's (`NOT_FOUND`) or has conflicts (`CONFLICT`), then calls Desktop's own
`git.mergePullRequest` with the head SHA the phone showed. That handler picks the repository's merge
method and passes `--match-head-commit`, so GitHub refuses the merge if new commits landed after the
phone read the pull request. Any blocker other than conflicts still allows a merge; the phone
first asks for a second confirmation that names it, as Desktop does.

The Status panel on the phone also carries Desktop's per-repository `Merge` buttons, so a submodule
or nested repository's pull request merges from its own row. `mobile.tree.children` projects each
row's inline actions that a phone can run: an extension's own command, `caxri.openExternal`
(opened on the phone), and, for a control device only, `caxri.sendToAgent` (the Status panel's
`Resolve` and `Fix`). Other Renderer-resolved commands such as `caxri.showLogs` are dropped.
`mobile.tree.executeCommand` runs an extension command through the same
`ExtensionService.executeCommand` Desktop uses, scoped to the phone's Session. Because that command
may be the merge, it requires the control role and re-checks the device generation before and
after the command runs.

`caxri.sendToAgent` has no Extension Host handler, so `mobile.tree.executeCommand` resolves it in
Server Core: it refuses a non-control device (`FORBIDDEN`), normalizes the prompt with the shared
`agentPromptText` Desktop uses (`VALIDATION` when it is empty or over the Agent Chat message limit),
and sends it to the Session's primary Agent when that is a Chat through the same `agentChat.send` admission as
`mobile.agentChat.send`, re-checking the device generation before and after. A Session whose
primary Agent is not a Chat answers `CONFLICT`: the phone does not target a Terminal Agent. The result names the
Agent (`Sent to Claude`).

## Switching the Workbench Root from mobile

`mobile.workbenchRoot.list` is open to every role. It admits the Session for the device, then
projects Desktop's `session.workbenchRoots` to a title, branch, main flag, and whether the Session
shows that worktree now; folder paths never leave the computer. A worktree Desktop has not
authorized yet carries no `projectId`.

`mobile.workbenchRoot.select` requires the control role, like the other Session layout changes. It
re-reads the list, refuses a Project that is not one of the Session's authorized worktrees
(`NOT_FOUND`), and calls Desktop's `session.selectWorkbenchRoot`. The phone cannot authorize a new
worktree: that grants a new root on the computer, which stays a Desktop decision.

## Agent usage from mobile

`mobile.agentUsage.read` answers the phone's Agent usage screen, reached from the gauge button in
the Session list header. Every paired role may read it, because it shows account-wide figures and
public status pages, not Session content. For Claude Code and Codex (plus any other provider that
has reported a plan limit) it returns:

- the latest plan-limit reading (`usage.limits`): each window's used percentage and reset time,
  which the phone shows as what is left, a countdown, and the reset's clock time. Codex records it in
  its transcripts; Claude Code reports it only from a running Chat, so the read first asks the
  provider's newest Agent for its usage, which triggers that Chat's refresh for the next poll;
- the output speed of the provider's most recently active Agent in a Session the device may see
  (archived Sessions are skipped), as the recent-responses aggregate Desktop's tok/s chip shows,
  with the Session title it came from;
- the provider's public status page, read on the Server through the same reader as Desktop's Agent
  status tab, without the uptime history and with at most four incidents.

Each part fails on its own: a failed read leaves only that field absent.

## Mobile Session creation

`mobile.session.create` accepts a granted Project ID, an Agent choice, and an optional `surface`;
`chat` starts a Chat-capable Agent as an Agent Chat and is refused with `VALIDATION` for any other
Agent before a Session is written. The access controller
injects the current principal into the internal domain operation; a client cannot provide it. The
domain uses the same Server launch path as Desktop and preserves Desktop's selected Session.

The public result contains only `sessionId`, optional `terminalId`, and an optional bounded
`TERMINAL_START_FAILED` message. A Terminal launch failure after the Session is committed returns
that partial-success result, so the client can open the created Session. Full Session and Terminal
records, local paths, and Agent identities are not returned by this method.

Revocation can finish while Session creation or a short reply is waiting on domain work. The
access controller holds its authority queue only for admission and final authorization checks;
revocation aborts in-flight creates and short replies. The domain checks cancellation immediately before the durable
Session write. If revocation happens after that write, the old connection closes and may lose the
result. After re-pairing, the client must refresh `mobile.dashboard` and reconcile existing Sessions
before offering another create attempt. The submission handler checks cancellation and the exact
Agent endpoint again after reserving its receipt. A confirmed Host acceptance marks it `accepted`;
an uncertain result retains the reservation and returns `unknown`, preventing an automatic second
write. A confirmed rejection removes the reservation so the request may be retried safely. These
bounded receipts establish input admission, not proof that the Agent executed the instruction.

Revocation rejects new operations; it cannot undo effects already admitted to another process.
In particular, an Agent interrupt is authorized and synchronously enqueued to Terminal Host before
the Server can process a later revocation. Physical signal delivery may finish afterward; this is
not a new request admitted using a revoked credential.

## Adding a Project from mobile

`mobile.project.browse` and `mobile.project.add` are `control`-only: they can create a durable
Project record and change what the paired device is allowed to see, so they need the same authority
as Session creation. Both resolve the path parameter against the Mac's own home directory rather
than an arbitrary filesystem root: `mobile.project.browse` lists the visible child directories (git
repository and further-children flags included, dotfolders hidden, bounded to 200 entries) starting
from home when no path is given, or from a home-relative or opaque absolute path otherwise.
`mobile.project.add` reuses the same desktop Project-creation domain service, so a folder that is
already a Project is returned as-is instead of duplicated.

Both methods resolve the submitted path with `realpath` before checking containment, so a `..`
segment and a symlink whose target escapes the home directory are rejected the same way; only a
canonical path that still resolves inside home is accepted. Rejection never logs the attempted path.
After `mobile.project.add` succeeds, the access controller grants the new Project ID to the
requesting device in the device registry, an additive, non-generation-bumping write, so the
device's existing credential keeps working and immediately gains access to the new Project on its
next `mobile.dashboard` read.

The implementation lives in [the access controller](../../apps/server/src/core/mobile/access-controller.ts),
[Project requests](../../apps/server/src/core/mobile/project-requests.ts),
[device registry](../../apps/server/src/core/mobile/device-registry.ts),
[Project browse/add handlers](../../apps/server/src/domains/mobile/project-browse.ts), and
[mobile protocol](../../packages/protocol/src/mobile/mobile-contract.ts).

## Bot Inbox from mobile

`mobile.botInbox.list` and `mobile.botInbox.reply` are `control`-only. The
[Bot Inbox](../caxri-bot.md#bot-inbox) belongs to the owner rather than to one
Project, so it would show a narrower `view` or `reply` grant items from Projects it cannot see; the
`control` role already reaches beyond its grant through `mobile.project.browse`. The list returns
only open items projected to one gateway frame (questions first, bodies and replies shortened, no
merge-only fields). A reply runs in the authority queue like an attention answer and is stored with
source `mobile` through the internal `mobile.botInbox.replyInternal`, whose handler rechecks
the `control` role. Merge and Dismiss have no mobile method. See
[the Inbox requests](../../apps/server/src/core/mobile/bot-inbox-requests.ts) and
[the mobile Inbox contract](../../packages/protocol/src/mobile/mobile-bot-inbox-contract.ts).

## Computer status from mobile

`mobile.host.status` is `control`-only for the same reason as the Inbox: its Session load list spans
every Project on the computer, not only the device's grant. It reads only; there is no mobile method
to stop a Terminal or process. See [Mobile computer status](host-status.md).

## Renaming the computer from mobile

`mobile.computer.rename` is `control`-only: the name it writes is shown on every phone paired with
the computer, not only the caller. It writes the `mobile.computerName` setting through the bounded
`settings.patch` path, so the phone never gains a general Settings write; Desktop edits the same
setting under Settings, Mobile. An empty name restores the system host name. The method carries the
`projects.write` capability a `control` device already holds rather than `settings.write`. When the
name changes from either side, Server Core forwards `settings.changed` to dashboard subscriptions
only after its follower holds the new name, so every paired phone redraws its header without a
refresh. See [the computer name follower](../../apps/server/src/core/mobile/computer-name.ts).

This name is independent of the display name Desktop shows for This Mac under Settings, SSH Host.
That label is a per-Desktop viewer preference stored by Desktop Main, while `mobile.computerName`
is the identity Server Core advertises to its phones, including when no Desktop is attached.
Changing one does not change the other.

## Chat videos from mobile

`mobile.video.read` and `mobile.video.open` are open to every role, but serve only a video that the
named user message of an authorized Chat cites. See [Mobile Chat videos](video.md).

## Page preview from mobile

`mobile.preview.list` and `mobile.preview.open` are `control`-only: the preview proxy forwards every
HTTP method to a local web server, so it can change that server's state like a browser on the
computer. Every proxied request re-checks the device's generation and role. See
[Mobile page preview](preview.md).
