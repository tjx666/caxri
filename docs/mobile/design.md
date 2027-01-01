---
kind: living
status: current
---

# Caxri Mobile Design

## Purpose

Caxri Mobile is a remote control for Agent Sessions running on the owner's own computer. Over the
local network or Tailscale, the owner can see which Session needs them, read the Agent conversation,
watch and drive the live Terminal, send instructions, stop an Agent, start a new Session, and review
the resulting changes.

The mobile Project panel supports bounded text-file edits from a `control` device. The phone's
Settings screen only describes this device, its pairing, and its version (with an update check and
links to release notes, issue reports, and the source); app configuration and multi-pane
Terminal layouts stay on Desktop.

## Principles

1. Put attention before navigation. A waiting or failed Session must be understandable at a glance.
2. Reliability is a feature. Recover the connection quickly, never lose a draft, and never claim a
   delivery the Server did not confirm.
3. Server Core owns authority. Hiding a control is presentation, not policy; every mobile request is
   re-authorized against the device grant, Project, Session, and current Agent generation.
4. Never disturb Desktop. Observing, creating, or sending from mobile does not change Desktop's
   selected Session, Terminal attachment, or Terminal size. The only exception is an explicit,
   server-leased Terminal take-over (see [Terminal](#terminal)).
5. Prefer one obvious action per state. Do not reproduce Desktop command density.
6. A tablet adds panes, not flows. Every task has the same steps on phone and tablet.

## Scope

In scope:

- Pairing over LAN or Tailscale IPv4, fast reconnect, and foreground recovery.
- Session home ordered by attention, with a Project filter.
- Session screen showing **Conversation** or **Terminal**, with a side panel for **Changes** and
  **Project** (Files, Status, and extension panels), mirroring Desktop's Secondary Side Bar.
- Composer with image attachments, `/` actions, `@` file completion, and a Stop action.
- Claude Code permission and question cards in Conversation, scoped to the exact blocking hook.
- Creating a Session in a granted Project, and adding a Project from a `control` device.
- Previewing a Session's local web page (a dev server) in the in-app browser from a `control`
  device; see [Mobile page preview](preview.md).
- Phone layout plus a tablet split layout.

Current implementation boundary: live Terminal observation and control are Android-only. iOS
shows an unavailable state for this segment and for Conversation's Terminal fallback. This is a
remaining platform gap, not a change to the cross-platform product target.

Deferred, with reasons recorded in [Deferred](#deferred): offline outbox, system push and Live
Activities, multiple hosts, voice beyond the system keyboard, light theme, and iPad keyboard
shortcuts.

## Connectivity

The implemented encrypted frame, subscription, and heartbeat contract is documented in
[Mobile transport](transport.md).

- Accepted gateway addresses are private IPv4 (RFC1918), loopback, and Tailscale IPv4
  (`100.64.0.0/10`). The Server, pairing link, and client apply the same classifier. Tailscale IPv6
  and MagicDNS hostnames are deferred.
- Pairing advertises every eligible address, Tailscale first when present because it survives Wi-Fi
  changes. A relayed Tailscale path (DERP) is acceptable: WireGuard keeps it encrypted end to end and
  the Caxri frame encryption still applies.
- Connect to candidate addresses in parallel, keep the first socket that opens, close the rest, and
  only then send the handshake. A pairing handshake is single-use and must never be raced.
  React Native Android ignores `close()` on a socket that is still connecting
  ([react-native#35554](https://github.com/facebook/react-native/issues/35554)), so a losing,
  timed-out, or cancelled socket that opens late is closed again at that point and never carries a
  hello. Otherwise it idles until Server's handshake deadline and counts as a false
  `handshakeTimeout`.
- Foreground recovery: when the app returns to the foreground, probe the current connection. If the
  app was in the background for more than 10 seconds, open a new connection at once instead of
  waiting for the backoff timer. If the probe goes unanswered, keep the connection and dial a
  replacement beside it; whichever proves alive first stays (see `transport.md`). Android vendors such as HyperOS cut background
  sockets aggressively, so foreground recovery is the primary path, not an edge case.
- A connection that ends after staying up at least 10 seconds reconnects at once. One that ends
  sooner keeps the backoff count growing instead of resetting it, so a screen that closes every
  connection right after it opens backs off instead of reconnecting until Server's per-source
  admission limit (`admissionRate`) locks the phone out for about a minute.
- While in the background, stop all polling and subscriptions.
- A connection becomes stale after five seconds without a valid server observation. Stale content
  stays visible; every mutation is disabled with its reason. Remove the stale banner as soon as a
  fresh authenticated observation arrives. Never clear the last valid view during reconnect.
- Version mismatch is a terminal state, not a retry loop. Copy: `Update required` /
  `This app and Caxri on your computer use different versions. Update both to the latest build.`

### Recovery budget

On a healthy network, returning to the foreground shows a fresh (non-stale) Session list within
2 seconds, and a Wi-Fi ↔ Tailscale handoff recovers within 5 seconds without user action.

## Authority

The implemented device grants, method matrix, and cancellation behavior are documented in
[Mobile authorization](authorization.md).

- A device grant carries a role: `view`, `reply`, or `control`. Each role maps to an explicit method
  set on the Server; every method additionally checks Project scope, Session ownership, and the
  current Agent or Terminal generation.
- New pairings grant `control` for the selected Projects. An existing device is never silently
  upgraded; pairing again is the upgrade path.
- Sessions created from mobile launch with the same Agent settings Desktop uses (owner decision,
  2026-09-24). The launch policy is enforced in Server Core, never by hiding UI.
- A Terminal take-over, Stop, and new Session are `control` actions. Reading output, the conversation,
  and changes is `view`.
- Revoking a device on Desktop ends its connection, subscriptions, and any Terminal lease
  immediately.

## Navigation

```text
/                         Pairing entry (no paired host)
/h/[hostId]               Session home
/h/[hostId]/s/[sessionId] Session screen (conversation | terminal, side panel: changes | panels)
/h/[hostId]/new           New Session
/h/[hostId]/add-project   Add Project (control devices only)
/h/[hostId]/status        Computer status (control devices only)
/h/[hostId]/usage         Agent usage
/h/[hostId]/inbox         Needs you (Caxri Bot inbox)
/h/[hostId]/archived      Archived Sessions
/h/[hostId]/search        Session search (titles, folders, IDs, and messages)
/h/[hostId]/settings      This device: role, pairing, version and update check, GitHub links, forget the computer
/browser?url=…            In-app browser, over whatever opened it
```

Routes carry `hostId` from the start even though only one host is supported, so multiple hosts can be
added without moving screens. Query keys include the same host identity.

### In-app browser

Every link the phone renders (Markdown links in Agent replies, pull request, issue, and acceptance
report cards, Caxri Bot inbox's pull request chip) goes through `openLink`
(`apps/mobile/src/lib/open-link.ts`). An `http` or `https` link opens the in-app browser: the page
sits above a compact 48dp docked bottom toolbar (so fixed or sticky page footers and bottom actions
are never covered) offering Close, Back while the page has history, a pill naming the page (its
title, else its host, with a lock for `https`) whose menu copies the link, shares it, or opens it in
the system browser, and Reload (Stop while loading).
Android Back walks the page's history before closing. Closing returns to the same scroll position,
because the route is pushed over the screen that opened it. Any other scheme, including one a page
navigates to, goes to the app the system assigns. The WebView keeps its own cookies, so a sign-in
persists, but it has no bridge into the app: no injected script and no message handler. A
private repository page therefore needs one sign-in inside the browser.

A page that fails to load shows the app's own error message under the same toolbar, so Reload stays
a tap away. Every WebView starts with network loads blocked (`patches/react-native-webview.patch`),
which keeps the Terminal's inline document offline; a WebView given an `http` or `https` source
lifts that block before loading, so only the in-app browser reaches the network. Behind the page
the WebView paints white, as a browser does, rather than the app's dark theme, so a page that sets
no background of its own keeps its default dark text readable.

## Session home

```text
┌───────────────────────────────┐
│ (All) (caxri) (website) … ⋮   │  Project filter chips, computer menu
│ [!] Caxri Bot · 2 items need… │  Bot Inbox entry, only while it has items
├───────────────────────────────┤
│ PINNED                        │
│ [✳] release-notes             │
│ NEEDS ATTENTION               │
│ [✳] fix-login              ●  │  Agent tile, title, status glyph
│     caxri · 2m                │  Project (omitted when filtered) · age
│ WORKING                       │
│ [◎] refactor-git           ◌  │
│ IDLE                          │
│ [>_] docs-pass                │
│                         ( + ) │  New Session button
└───────────────────────────────┘
```

- Groups match Desktop's Activity view: `PINNED`, `NEEDS ATTENTION`, `WAITING`, `FAILED`,
  `RECENTLY FINISHED`, `WORKING`, `IDLE`, each with the same heading glyph. The rules and order
  come from `packages/protocol/src/domain/session/session-activity-group.ts`, shared with Desktop (see
  [Activity view](../activity-view.md)). Pinned Sessions keep Desktop's pinned order; a pinned
  Session that needs attention, is working, waiting, or failed is listed again in that group. Rows
  inside a group follow Desktop's in-group order (newest arrival in the group first), and the row's
  age reads the Session activity clock. The row keeps no trailing buttons; its actions sit behind
  a left swipe (see the swipe rule below). The
  one difference from Desktop: a finished Session past the 15-minute window moves to `IDLE`
  instead of leaving, because the home list is the phone's only Session list.
- Tapping a group heading collapses the group to its heading with its Session count and opens it
  again. `PINNED`, `RECENTLY FINISHED`, and `IDLE` show their newest five Sessions and a
  `Show 10 more` row, stepping by ten with Desktop's sidebar window
  (`packages/protocol/src/domain/session/session-list-window.ts`); a tablet keeps the selected
  Session in sight below the window. The groups that ask for the user always list everything. The
  choices last while the app stays on that computer (`MOB-CHAT-28`).
- Pin and Unpin live in the row's long-press sheet beside Rename and Archive, for control devices
  only; they write the same pin Desktop shows.
- Rows lead with the Agent's brand glyph and carry one status glyph that mirrors Desktop's Session
  indicator: an amber dot for unread attention, a spinner while running, an alert icon for a
  failure, and nothing once settled. State labels (`Waiting for you`, `Working`, `Failed`,
  `Completed`, `Idle`, `Unknown`) stay in the accessible name instead of the visible row. Do not
  expose provider lifecycle jargon.
- Filter chips list granted Projects in Desktop order; `All` is the default. The choice survives
  navigation within the app session. The strip shows only Projects active in the last 14 days (the
  later of a Project's newest Session activity and its last visit), plus the chosen one. A trailing
  `More` chip, present only while some Projects are hidden, opens a `Projects` sheet that lists
  every granted Project. Dragging a chip to reorder lands it beside the shown chip it was dropped
  next to; hidden Projects keep their places in Desktop's order.
- The list reads `mobile.dashboard` for the chosen filter: the Server applies the Project filter,
  so a filtered list reaches every Session of that Project. The first read answers up to 15 rows
  per group, chosen round-robin across `PINNED`, attention, working, and idle so a large backlog in
  one group never hides a new Session in another. Every reply stays within one 48 KB frame budget.
  Each reply also carries `groupTotals`, the per-group count on the Server. Group headings show that
  count. A group with rows the phone has not loaded gets a `Show 10 more` row, even a group that
  otherwise lists everything. Revealing past the loaded rows makes the phone read `page:
{group, offset}` (up to 50 rows each) until the group holds what was revealed. Later polls repeat
  those pages, so a background refresh keeps the revealed rows. Choosing another Project starts
  every group's window over and keeps what was collapsed. A filter for a Project the device can no
  longer see falls back to `All`. The saved offline copy is the unfiltered first read, narrowed on
  the phone.
- The Server neither sends nor counts the delegated and second-opinion Sessions the home list hides
  (`isSessionListedOnMobileHome`). It still answers `mobile.session.show` for them, so a link to
  one opens.
- The New Session button is a round button that sits bottom-right above the system gesture inset.
- The home has no title row: the phone pairs one computer, so its name would only cost a row. The
  computer menu names it in a caption above its actions (Agent usage, Computer status, Archived
  Sessions, Add Project, Settings), and a lost connection shows the stale-connection banner instead
  of a status dot.
- On a control device, a `Caxri Bot · N items need you` row sits under the filters while the Bot
  Inbox has open items and opens it; with none it is absent rather than an empty menu entry.
- Do not reorder rows while the user is touching or scrolling the list; reconcile after the
  interaction ends.
- A sideways swipe on the list never changes the Project filter; only a chip, or the `Projects`
  sheet, does. A newly chosen Project starts at the top of its list. The filter strip scrolls to
  center the selected chip, and its highlight glides to the new chip in `240ms` (`MOB-CHAT-27`).
- Swiping a Session row left reveals its actions: **Done** (Mark as Done, Desktop's Activity row
  check) while it has Pending Attention, then **Archive**. Done needs reply or control access and
  Archive needs control, both on a live list; a row with neither does not swipe. Only a tap on an
  action runs it, Archive offers the usual Undo toast, and one row is open at a time (opening
  another row or scrolling closes it). A right drag on an open row closes it
  (`MOB-SESSION-ROW-MARK-DONE-01`). The screen reader reaches the same actions on the row.
- Empty state: `No Sessions yet` / `Start one here or on your computer.` with a `New Session` action.

## Session screen

```text
┌───────────────────────────────┐        ┌───┬───────────────────────────┐
│ ‹ ✳ fix-login  (⇡ #42) ● [▮]³ ⋮│        │░░░│ (± Changes 3) (📁) (◎)  ✕ │
├───────────────────────────────┤        │░░░├───────────────────────────┤
│                               │  [▮]→  │░░░│ 3 files changed · +42 −8  │
│     Conversation or Terminal  │        │░░░│ M src/login.ts      +12 −3│
│                               │        │░░░│ …                         │
├───────────────────────────────┤        │░░░│                           │
│ ( (+) Message Claude…   (↑) ) │        │░░░│                           │
└───────────────────────────────┘        └───┴───────────────────────────┘
 [▮]³ = side panel, 3 changed files       side panel drawer over the Session
```

- The body shows one content segment, **Conversation** or **Terminal**. Default: **Conversation**
  when the Agent's conversation is available, otherwise **Terminal**. A plain shell Session with no
  Agent has no Conversation, and a Chat has no Terminal. An Agent Terminal that offers both switches
  from the ⋮ menu (`Show Terminal`, `Show Conversation`), which names the one not on screen. Remember
  the last segment per Session for the app session.
- **Changes** and the Project views sit behind the header's side panel button, as Desktop's Secondary
  Side Bar holds them. The button carries the changed-file count as a badge when it is non-zero and
  reopens the view the Session last showed, Changes the first time. On a phone the panel is a drawer
  from the right edge over the whole Session, about 88% wide, with a scrim on the strip it leaves.
  The scrim, the close button, and Android Back close it; a view that uses Back itself (an open diff,
  a nested folder) goes back within the view first. The Chat or Terminal stays mounted under it, so
  closing it returns to the same place. While a Chat behind the drawer waits on the user, the close
  button carries a warning dot. A wide tablet docks the same panel beside the content instead
  ([Layout](#layout)).
- The side panel's tabs are icon tabs: Changes, then one per Project view. The selected tab adds its
  label, and every tab keeps an accessible name. A Project view tab shows the icon its container
  declares, resolved through the same glyph table as Desktop's Secondary Side Bar tabs
  (`viewContainerIconGlyph` in `@caxri/protocol`), so Files and Status keep their Desktop glyphs. A
  container the phone cannot draw (an extension image, which the Server does not project, or an
  unknown id) shows one generic package glyph, never Status's.
- Switching between Conversation and Terminal, or between side panel tabs, slides the new body in
  from the side the selection moved toward while it fades in; the first segment of a Session does
  not move because the screen transition already animates it. A populated Conversation stays hidden
  until its list has scrolled to the latest message, so it plays the slide itself once it is
  positioned instead of spending it on an empty frame. Android Acceptance `MOB-MOTION-01` reads the
  entry side of every switch from its recording.
- The composer stays under the content, side panel or not, for every device that can send. A
  `control` device keeps it on Terminal too, although it can type into a taken-over Terminal: Ask
  Agent drafts land there, the Terminal keyboard cannot compose Chinese, and a Session without a
  Conversation has no other place for a multi-line prompt, an image, or Stop. Opening the drawer
  closes the keyboard, since the drawer covers the composer.
- Mark read happens automatically when the Session screen is visible and fresh; the menu keeps a
  manual action for accessibility.
- The phone remembers the Sessions it opened for each pairing, across a cold start. When another
  of them is still listed, the ⋮ menu leads with **Previous Session** naming it, and long-pressing
  Back opens it too, the phone's counterpart of Desktop's most-recently-used switch. Choosing it
  replaces the detail with a fade instead of pushing one, so the two Sessions toggle and Back still
  lands on the list in one step. The list stays on the phone and never moves Desktop's history.
  Android Acceptance `MOB-SESSION-PREVIOUS-01` covers it.
- When the Session's work has a pull request, the header shows a chip with its glyph and number,
  tinted by readiness: green when ready, red for failed checks, conflicts, or a closed pull request,
  amber when branch protection or a stale base may make GitHub refuse, gray while checks run or for
  a draft, and purple once merged. Tapping it opens a sheet with the title, a status card
  (readiness and the failed check names), a Merge button, and Open on GitHub. Every merge goes
  through a confirmation page, so a stray tap never merges: for a ready pull request it names only
  the pull request, any other blocker is named on it, and failed checks turn the button into Merge
  anyway; conflicts and drafts disable it with the reason. Only a connected `control` device can
  merge, and the sheet says why otherwise. Android Acceptance `MOB-CHAT-24` and `MOB-CHAT-25` cover
  the failed-checks confirmation and the ready pull request's confirmation.

### Composer

- The composer is one rounded capsule, after LobeHub Mobile's. Collapsed it is a single `52dp` row:
  `+`, the input, and Send (or Stop), the buttons `44dp` circles inset `4dp` from the capsule's
  edge. A Chat composer expands to two rows while the input is focused, holds a draft or
  attachments, edits a sent message, or shows the command list: the input spans the top row, and
  the row below holds `+`, the model and permission chips with the usage ring, and the send
  controls. A running turn alone keeps it collapsed, since Stop takes Send's place. The input keeps
  its place among its siblings across the switch, so focusing it never drops the keyboard. Every
  line about the composer (why it cannot send, `Stopping…`, a failed send or attach) sits right
  above the capsule with the other notices, so the capsule and its Send or Stop never move when a
  line appears.

  ```text
  collapsed  ( (+)  Message Claude Code…        (↑) )
  expanded   ( Fix the login form|                  )
             ( (+)  [Opus · high] [🛡 Ask]       (↑) )
  ```

- One multiline input, 1–6 visible lines, then it scrolls. The Send button is the only way to send:
  the Return key inserts a newline. This keeps Chinese and other IME composition safe.
- Placeholder: `Message <Agent name>` when idle or waiting; `Reply while <Agent name> works` while
  running. Messages are typed into the Primary Agent Terminal and
  submitted with the Terminal's Enter path; what the Agent does with input during a turn is the
  Agent's own behavior, so the UI never promises queuing.
- While the Agent is running and the draft is empty, the Send button becomes **Stop** (square icon,
  danger color, label `Stop Agent` on the Terminal composer and `Stop <provider>`, such as
  `Stop Claude Code`, in a Chat). Send and Stop are the composer's primary action, a `44dp` circle
  whose `4dp` hit slop restores the `52dp` capsule's touch height. Stop interrupts only the current
  Agent endpoint and never sends a raw Ctrl-C to a shell.
- The byte counter appears only past 75% of the limit.
- Drafts are kept per Session and survive segment switches, navigation, reconnects, and the system
  ending the app in the background: the newest 50 unsent drafts (1,000,000 characters in total,
  as on Desktop) are saved beside the [read cache](#read-cache) under the same pairing scope, one
  second after typing pauses and at once when the app goes to the background. A draft typed since
  launch wins over a saved one; sending or clearing a draft removes it.
- `+` opens the `Add to Chat` sheet (`Attach` on the Terminal composer), after LobeHub
  Mobile's: a row of source tiles (`Photos`, `Camera`, `Files`, and `Paste` for a pasted image),
  then, in a Chat, a card of the Chat's settings with their current values (`Model` with its effort,
  `Permissions` with plan mode, and `Session usage` with the context share). A choice slides the
  sheet away first and only then opens the photo picker, the camera, or the setting's own sheet, so
  neither system UI nor a second sheet covers one still on screen (`MOB-COMPOSE-02`). Offline, for a
  `view` device, or with every slot taken, the sheet drops its tiles and still names the settings,
  on disabled rows while they cannot change. A Chat composer offers the same tiles and strip, for up to 20 images and
  20 MB together (Desktop's `MAX_AGENT_CHAT_IMAGES` and combined limit), when the
  provider takes images in a Chat (Claude Code and Codex); an image alone is a valid message
  (`MOB-CHAT-05`). The strip scrolls sideways once it outgrows the composer and follows the newest
  image. Each thumbnail's remove button is a `22dp` circle inside a `44dp` target that stays within
  its cell, because Android drops touches outside a view's bounds; a preparing image shows a
  spinner. Past 75% of the combined limit the composer notes `Images use 16.2 of 20 MB.`, and an
  image that would cross it is refused with `Images in one message must add up to 20 MB or less.` A provider that does not (Grok Build) still takes files, so its tiles stay and a photo goes as a
  file; only `Paste` leaves, since a pasted image has no file to fall back to. A sent image opens full screen; when the provider's record has
  no original (always for Codex) the viewer shows the thumbnail and says `Showing a preview. The
full-size image is not available.` (`MOB-CHAT-07`), and with neither it says `This image is no
longer available.` without a Retry (`MOB-CHAT-08`). The viewer pages through the message's
  images with a horizontal swipe and a `2 / 3` counter, and a downward swipe closes it. Both apply
  only to a fitted image: a zoomed image pans instead. A screen reader pages with the image's adjust
  actions (increment for the next image, decrement for the previous), and its hint names them.
- A Chat sends optimistically, as Desktop does (shared rules in `agent-chat-pending.ts` of
  `@caxri/protocol`): the message shows at once, faded with `Sending…`, at the end of the timeline
  or in the queue card where it is going to land, and the composer clears and stays editable. The
  row hands over to the real message when the projection shows it. A failed send removes the row,
  puts the text and images back ahead of anything typed since, and says `Your message was not
sent. Try again.` After the user's own send the timeline scrolls to the newest row, even when
  they had scrolled up (`MOB-CHAT-FOLLOW-01`). An answered approval or question leaves at once and
  a question's answers show in the timeline; a failed answer brings the card back with its error.
- While a turn runs a Chat composer shows a compact `Steer` button beside Send (which reads Queue),
  adding the draft to the running turn instead of the queue; long-pressing Send still does the same,
  and no hint line repeats it. A draft expands the capsule, so the input keeps the whole top row
  however many send controls sit below it.
- The Chat's queue card offers Steer (or `Send now`) and Edit on each row. Swiping a row left reveals
  `Delete`, and only a tap on it deletes; a screen reader reaches Delete as a row action. While the
  keyboard is up the card collapses to its one-line header (`Queued 3`) with a toggle that shows the
  rows, and the timeline keeps a minimum height however much is docked above the composer.
- Typing `/` at the start of a Chat draft lists matching commands in `48dp` rows above the
  capsule, in place of the usage and context notices. Past six matches a last row says `Keep typing to narrow`. With no match
  the list stays open on Desktop's `No matching command or skill`; Send then holds the draft once and
  says `No such command. Tap Send again to send as text.`, and a second tap sends it as text. A
  command the Server refuses reads Desktop's `/<name> could not run`.
- Terminal delivery states:
  - `Sending…`: input disabled, draft kept.
  - Delivered to the Terminal: clear the draft.
  - Failed before reaching the Server: keep the draft, show the reason, allow retry.
  - Unknown (connection dropped after sending): keep the draft and show `Couldn't confirm delivery.
Check the Terminal before sending again.` Never resend automatically.
- When the connection is stale, the composer keeps the draft and names the disabled reason.
- The expanded Chat capsule's lower row carries the chips after `+`: `Model · Effort` for the next turn
  (`Fake Codex · High`, with Desktop's names), a shield chip only while the permission level differs
  from the provider's default or plan mode is on, and, after the chips, the context ring. Chips draw
  at `32dp` and reach `48dp` through their hit slop. The ring has no chip fill, because it reports
  usage rather than offering a choice, and its full track stays visible so a small share never reads
  as a spinner; it takes the same hit slop and opens the Session usage sheet. The model and shield chips open one `Chat settings` sheet with
  `Model`, `Reasoning effort`, and `Permissions` sections that apply on tap and a `Done` button; the
  shield chip opens it scrolled to Permissions. The sheet stays open after a model is chosen so its
  efforts show right away. While a turn runs the sheet says `Applies to the next turn.` Without
  access or a connection the chips are read-only, and an open sheet disables its lists and names the
  reason. In a new Chat, focusing the input or the `+` sheet's `Model` row reaches the model before
  the first message. A change
  the provider refuses keeps the current choice checked and shows Desktop's `Unable to switch the
model.` with `Try again.` in the sheet (`MOB-CHAT-09`). The plan's 5-hour and weekly limits sit in
  the Session usage sheet beside the context and cost. See [Agent Chat](../agent-chat.md#mobile).

### Conversation

The Server turns the Agent's own conversation record into a read-only timeline. The client never
parses provider files.

- User messages: right-aligned bubbles on the raised surface color, max 85% width.
- Agent replies: full-width Markdown, rendered natively. Code blocks scroll horizontally and never
  wrap, including while the reply still streams. Their Copy button (named `Copy code`) stays hidden
  and takes no room until a tap on the block shows it in the top-right corner; it copies the whole
  block and hides again after copying or another tap, while a long press still opens the message
  sheet. Inline code uses the monospace face. A block quote carries `Copy quote` the same way only
  when it spans several lines or exceeds 120 characters; a shorter quote keeps its full width.
- Long-pressing a user bubble or an Agent reply opens a message sheet: `Copy Message` copies its
  whole text (a reply as its Markdown source), and `Select Text` shows that text selectable so any
  part can be copied. Message text in the timeline is not selectable itself, because on Android a
  selectable text claims the long press. A live Chat reads the whole text through
  `mobile.agentChat.readMessage`, since the window keeps only the tail of a long message. On a Chat
  a reply or control device also gets `Edit from Here` on its own messages: the composer takes the
  message's text under a caption naming the turns it replaces (`Editing an earlier message · 3 turns
will be replaced`) with `Cancel`, which restores the held-back draft. Sending calls
  `mobile.agentChat.rewind`, which rewinds only the conversation; the phone never reverts files.
  A message with images, a steered one, or any message while a turn runs shows the action dimmed
  with Desktop's reason.
- Tool calls: one row each: icon, verb, and a one-line summary (`Ran npm test`, `Edited
src/auth.ts`), plus duration once it reaches a second; a sub-second duration is never shown, on a
  row, a group, or a turn. Consecutive settled tool calls collapse into one group row (`Ran 4
commands · 12s`); a failed member puts a failure glyph on the group. Tapping expands the group;
  tapping a row opens its bounded detail. A tool still running stays out of the group as its own
  row: it keeps its glyph (no spinner) and reads as one line, the present-tense verb and subject
  (`Running pnpm test`), under a highlight that sweeps across it every 2.2 s, Desktop's
  `.activity-shimmer`. The phone draws the same gradient (an SVG linear gradient masked to the
  glyphs with `@react-native-masked-view/masked-view`), so the band fades smoothly instead of in
  visible steps. Reduced motion leaves the line static.
- Tool detail opens in a bottom sheet capped at 65% of the screen height. Its title and `Close` stay
  in place while long output scrolls inside the sheet (`MOB-MOTION-03`).
- A terminal Agent's thinking is hidden. A turn divider shows the turn's duration (`Worked for 2m
1s`, or `Worked` under a second).
- A Chat draws Desktop's Chat timeline in the same list. Reasoning is a `Thinking` row while it
  streams and a `Thought` row after, titled by its latest bold heading; its detail is the text.
  Back-to-back thoughts merge into one row titled by the latest. As on Desktop, a settled run with a
  single tool call shows that call as its own row instead of a one-call summary, while the running
  turn's trailing run keeps its summary, names the current step, and stays marked running between
  fast calls, so a second call joining it does not reshape the row. Work rows follow Desktop's: a change shows `+N -M`, a command shows a `Background` tag and a
  non-zero `Exit N`, and a step that failed, was declined, or was interrupted shows its own glyph.
  A command's detail is titled by the Agent's description when there is one and shows the command
  highlighted as shell, then its output highlighted by what printed it (a diff, JSON, or a file's
  language) in a box capped at 320dp that scrolls, `Exit code N`, and the background note. A
  change's detail lists each file with its colored status letter, `+N -M`, and a diff that scrolls
  sideways. A finished turn ends under its final reply with what it left behind: an `Edited
<file>` or `Edited N files` card that expands to every file's diff, and a card for each pull
  request, issue, or acceptance report the Agent filed that opens it in the in-app browser. Its work and
  commentary fold behind a `Worked for X`, `Failed after X` (danger), or `Stopped after X`
  (warning) row over a hairline, placed where the work began; a tap anywhere on its full-width,
  `48dp` row shows or hides them, substantive intermediate phase replies stay outside the fold and
  split the work before and after them into separate fold rows, a turn that ended on a one-line
  reply or none keeps its earlier answer of several lines in view, or else starts with its work
  shown, as on Desktop, and a running turn never folds. The final reply of a finished turn ends with an action bar: `Copy`,
  `Share` (the system share sheet), and a More button whose menu heads itself with when the reply
  was sent (`Today 17:59`, `Yesterday 09:12`, or the date) and offers `Fork in New Chat` (control
  devices; it forks the conversation through this turn), `Retry` (sends the turn's message again
  through `Edit from Here`, refused for the same reasons), and `Select Text`; an action that cannot
  run now stays listed, dimmed with its reason. When the turn's web tools searched or fetched pages
  (a tool call's `sources`), the bar ends with up to three stacked site icons beside `Sources`,
  which opens a sheet listing each page's site over its title, opened in the in-app browser. When
  Server Core recapped a reply nobody watched land
  (`currentAgentChatAwayRecap`), a quiet card after the last reply says `While you were away`, how
  long ago, and the recap, with a close button; it is closed per recap in app memory, leaves when the
  Chat replies again, starts a turn, or a message is on its way, and is absent offline with no copy
  (`MOB-CHAT-AWAY-RECAP-01`). The Agent's plan
  is a one-row card above the composer (`Plan`, the current step, a segment per step, `2/5`) that
  expands to its steps. Below it one quiet status row leads with what the turn is
  doing and carries a badge of the running subagents and background shells (a glyph and count per
  kind); once the turn ended, the running work leads the row instead
  (`Still running in the background: bun run dev`). The badge, or that row, opens a sheet listing each with its glyph, title,
  elapsed time, and status glyph; a task opens its command and live output tail in the same sheet,
  and a control device gets `Stop` beside each running task the provider can stop. A Chat without
  tasks shows no badge. A subagent's own timeline row follows its task rather than the tool call
  that started it: a muted second line says what it is doing (`Using Grep`, or the provider's
  progress line), and the trailing glyph shows the task's status, with the elapsed time only once it
  ended so a long subagent never redraws the timeline every second. The row's sheet adds a
  `Subagent` section with the task's status, `Stop`, its type, model, and usage
  (`general-purpose · haiku · 12.3k tokens · 2 tool uses`), and its transcript in order: each
  message, and each step as a read-only work row (`MOB-CHAT-26`). The line above the composer says
  what the Chat is doing with Desktop's
  words under the same sweep (`Mapping the terrain…`, `Compacting context…`) and, after a second, how long
  the turn has run; waiting on the user shows a still question glyph in the warning color instead.
  Since that line already spins, the Session header's status slot stays empty for a running Chat;
  the Chat stays on screen under the side panel, which covers the header on a phone anyway.
- Content the Agent's harness injects as a user turn (background task notifications, slash-command
  echoes, local command output) renders as a compact event row: status icon and a short title,
  expandable detail, never as the user's own bubble. Reminder-only turns are hidden.
- Auto-follow new content only while the reader is at the bottom. Otherwise show a round
  jump-to-latest button; never pull the reader down. From the second user message a `Your
messages` button stacks above it and opens a sheet of the user's messages to jump back to
  ([Mobile Conversation](conversation.md#returning-to-an-earlier-message)).
- Truncated history starts with `Earlier messages are available on your computer.`
- Unsupported Agents or missing records fall back to Terminal with `Conversation view isn't available
for this Agent. Showing the Terminal.` A plain shell never shows this notice.
- Markdown headings are scaled for a chat bubble (19/17/16/15), not document sizes.

### Terminal

- A live Terminal rendered by xterm inside a WebView whose assets ship with the app. The WebView has
  no network access; the native side owns the authenticated connection and forwards batched output.
- The Terminal fills the segment. Status that must interrupt (loading, stale, stopped, view only,
  errors) floats as a compact chip at the top instead of stacking rows under the output. While the
  phone itself is offline the app-wide `Reconnecting…` notice already explains the frozen frame, so
  the stale chip only appears when the connection is up but Terminal updates stopped.
- **Observe** (default): the Terminal keeps Desktop's columns and rows. The default scale has a
  readable minimum; a tall grid scrolls vertically and starts at the latest output. A wide grid
  pans horizontally. Pinch zoom can shrink the view to fit the whole grid.
  Observing never resizes the PTY.
- **Scrolling**: a vertical drag scrolls xterm's own scrollback for a normal-screen shell. An
  alternate-screen or mouse-reporting application, such as a full-screen Agent TUI, `vim`, or `less`,
  keeps no xterm scrollback, so on a control device the drag is forwarded as wheel input through
  `mobile.terminal.scroll`, the same way a Desktop wheel reaches the application. This scrolls the
  shared screen that Desktop also shows, and needs no takeover. View and reply devices scroll only
  local scrollback and never send `mobile.terminal.scroll`.
- One displayed row of finger travel sends one wheel line, so an application that moves one line per
  wheel step follows the finger; a flick released while moving keeps gliding. Android Acceptance
  `MOB-TERM-SCROLL-FEEL-01` measures this against a synthetic full-screen application for both SGR
  wheel reports and cursor-key scrolling.
- **Take over**: a control device takes the lease automatically once the Terminal is ready and the
  phone grid size is known, without raising the keyboard. The automatic attempt happens once per
  subscription. A floating `Release` button hands the size back, and a released Terminal stays
  released (including across resubscribe and network recovery) until the reader leaves the Terminal.
  View and reply devices stay watch-only. The floating `Take over` button (shown while released)
  resizes the PTY to the phone through a Server lease and opens the system keyboard. The phone keeps the text size it showed while
  observing, so the leased grid holds as many cells as fit at that size instead of switching to a
  large full-size font. Pinching while leased changes the text size, and the lease is then re-applied
  at the new grid so the content reflows to fill the phone. Desktop mirrors the leased grid until
  release. Because the phone types through a native input, the WebView never holds focus; while
  leased it jumps to the latest output and draws a blinking block cursor itself instead of xterm's
  unfocused outline. Tapping the Terminal reopens the keyboard; when the
  keyboard changes the visible size, the lease is re-applied with the new size and the phone resizes
  its own grid to match, because the observer stream carries output only. Leaving the screen,
  backgrounding, disconnecting, or revocation releases the lease on the Server and restores the
  previous size. Any size change the phone did not request (Desktop resize, release, lease expiry)
  resyncs observers so the next snapshot carries the new grid.
- While taken over, the only chrome is one row above the keyboard: a horizontally scrolling key bar
  (`Esc`, `Tab`, `Ctrl` sticky toggle, `↑`, `↓`, `←`, `→`, `1`, `2`, `3`, `Enter`, `Paste`), a keyboard
  toggle, and `Release` (✕). Keys send exact bytes; `Ctrl` applies to the next key, including the
  next typed character.
- Typed characters go straight to the PTY in order. The Terminal keyboard disables IME composition,
  so composed text such as Chinese is sent through the Conversation composer instead.
- Output follows the bottom unless the reader scrolled up; then a round jump-to-latest button
  appears.

### Project

Mirrors of Desktop's Secondary Side Bar for the Session's Project: **Files**, **Status**, and any
extension panel, each as its own tab in the side panel. Desktop's Git panel is omitted because the
Changes tab already shows the same data. Files browses the Project root (symlinks reached through the root
included) and opens bounded text previews; binary and oversized files say so. A `control` device can
edit and save a bounded text file (`mobile.files.write`, see [Conversation](conversation.md)); other
roles see why editing is unavailable. An unsaved edit and the folder position survive switching
tabs, and Android Back walks the editor, preview, and folders before leaving the Session, confirming
before it discards an edit. Status and extension panels render the same tree nodes Desktop shows.
A tap on a row only expands it; on a `control` device the row's inline actions (such as each
repository's `Merge` in Status, submodules included) appear as pills tinted like Desktop's and run
through `mobile.tree.executeCommand`, asking first when the provider attached a confirmation. Merging
the primary repository's pull request from its row also turns the header's pull request chip merged,
because the chip re-reads after every Status panel change. A conflicting pull request's `Resolve`
(and a failed check's `Fix`) sends Desktop's prepared prompt to the Session's Agent Chat, then
switches the phone to that Chat; a failure keeps the panel and shows the reason in a toast. The Project views are available to every role. Offline with nothing cached, it asks the
reader to reconnect instead of showing an empty folder or a spinner. A loading folder or tree item
waits 500 ms before it shows its spinner, so one that answers at once never flashes it.

### Changes

- Mode chips: `Working Tree`, `Last Commit`, `Pull Request`, as in Desktop's Source Control. Outside
  Working Tree the commit or pull request is named under the header, and a muted notice counts the
  uncommitted changes the mode hides with a `Show` action back to Working Tree.
- Header: `3 files changed · +42 −8`, plus a refresh action. Outside a Git repository only the
  empty state shows.
- File rows: status letter (`M`, `A`, `D`, `R`, colored like Desktop's Source Control) with a text
  label for accessibility, path with the file name emphasized, and line counts.
- Tapping a file opens its diff: unified view, monospace, line numbers, horizontal scroll, added and
  removed lines marked by both color and a `+`/`−` gutter. The Git preamble (`diff --git`, `index`,
  `---`/`+++`) is hidden when the patch has hunks. Binary and oversized files show
  `This file is too large or not text. Review it on your computer.`
- In Working Tree mode, an `Ask Agent to commit` chip fills the composer with `Commit the current
changes with a clear message.` and closes a phone's side panel drawer so the draft is in view. The
  user sends it; nothing is sent automatically.

## New Session

```text
┌───────────────────────────────┐
│ ✕  New Session                │
│ Agent                         │
│ [✳ Claude]      [◎ Codex]     │  brand glyph chips; catalog displayName
│ [𝕏 Grok Build]  [>_ Shell]    │
│ Open as                       │  Chat-capable Agents only
│ [💬 Chat]       [>_ Terminal] │
│ Project                       │
│ [🔍 Filter Projects        ]  │  only with more than 6 Projects
│ 📁 caxri                    ✓ │
│ 📁 website                    │
│ ┊ + Add Project            ┊  │  control devices only
│ [        Create Session     ] │
└───────────────────────────────┘
```

- Agent comes first so it is visible without scrolling however many Projects exist.
- Only granted Projects are listed, most recently used first. Unavailable Agents are shown disabled
  with a short reason.
- The Project starts on the Session list's selected Project chip, or the most recently used Project
  under `All`; a Project picked here wins until another chip is chosen. When the new Session lands in
  a Project other than the selected chip, the chip moves to that Project so the list shows it.
- `Open as` picks the new Agent's surface. It defaults to the computer's `Open Agents in Chat`
  setting, a pick here applies only to this screen and never writes that setting, and it is hidden
  for Shell, which always opens in a Terminal. A Chat streams its reply as it is written; a Terminal
  Agent's Conversation updates block by block from the Agent transcript.
- Create opens the new Session screen. A Terminal Session focuses the composer, so the first
  instruction is typed there; a Chat Session opens its Agent Chat view. Desktop's selected Session
  does not change.
- Failures keep the choices and explain the error; the button shows progress while creating.

## Add Project

A `control` device can add a folder from the computer's home directory as a Project. The screen
browses child folders starting at home (hidden folders omitted, Git repositories marked); choosing
`Add` creates the Project through the same path Desktop uses and grants it to this device, so it
appears in the Project filter immediately. Git repositories and folders without subfolders carry an
`Add` action on their row; any other folder is added from the footer after opening it. Folders outside home, including through symlinks, are
rejected by the Server. `view` and `reply` devices never see the entry point.

## Layout

- **Phone**: single list-to-detail flow when the window is narrower than `700dp` or its short side is
  below `600dp`. The short-side rule keeps landscape phones out of the tablet layout.
- **Tablet**: at `700dp` wide with a short side of at least `600dp`, show the Session list at `320dp`
  and the Session screen beside it, separated by one semantic border. Selection uses a left accent
  and accessible selected state, not background color alone.
- **Wide tablet**: at `1100dp` and wider, the side panel (Changes and Project) docks as a right pane
  beside Conversation or Terminal instead of covering them; the header button toggles it.
- Keep readable text columns at or below `680dp`. Pairing content is capped at `520dp`.
- Foldables (second priority): folding or unfolding keeps the selected Session, segment, drafts, and
  scroll position.
- Use system safe areas on every edge. Primary actions never sit under gesture or navigation insets.

## Language

The app renders in English or Simplified Chinese, following the phone's system language with
Desktop's rule; there is no in-app language switch. Every visible string, accessibility label, and
Chat presentation label goes through the shared resources; see [Internationalization](../i18n.md#mobile).

## Type and spacing

- Body text starts at `15sp`; core body copy uses `16sp / 24sp`.
- Screen titles use `22sp`; detail titles use `17sp`; metadata uses `13sp`; compact state labels use
  `11–12sp`. Never disable system font scaling.
- Interactive targets are at least `48dp`, except key-bar keys and a Chat question's option rows
  at `44dp`; primary actions use `52–56dp`. The composer's Send and Stop are `52dp`; approval,
  question, and request buttons are `48dp`.
- Base spacing is `4dp`; common gaps are `8`, `12`, `16`, `24`, and `32dp`.
- These scales are code, not prose: `apps/mobile/src/theme/scale.ts` exports `mobileType` (title 22,
  heading 17, body 15, meta 13, caption 12, and the uppercase section label), `mobileSpace`,
  `mobileRadius` (`md` 12 for every card, button, and banner; `lg` 16 for a sheet's top corners;
  `pill` for chips), and `mobileControl` (chip 32 lifted to 48 by its hit slop, row 48, primary 52).
  A size, gap, or radius between steps is a design change: make it in `scale.ts` and here first,
  never as a one-off number in a feature's styles.

## Shared components

Every new surface composes these primitives from `apps/mobile/src/components/` before writing its
own styles. A feature that needs a variant extends the primitive instead of copying it, so the next
feature finds one way to draw each job.

| Job                                     | Component                                                  | Rule                                                                                                                                                                                                                                                      |
| --------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Text action                             | `Button`                                                   | `primary` once per screen, sheet, or card; `outline` for every other answer; `success` and `danger` only when the outcome is that state.                                                                                                                  |
| Glyph-only action                       | `IconButton`                                               | Mandatory accessible name; `onDisabledPress` explains a disabled control; `toolbar` for a header's trailing actions; Android presses show a borderless ripple.                                                                                            |
| Bounded surface                         | `Card`                                                     | One radius, border, and fill. `attention` (amber border) only for what blocks the Agent on the user, so one thing on screen is loud.                                                                                                                      |
| Pill                                    | `Chip`                                                     | Project filters, header chips, path chips, inline card actions.                                                                                                                                                                                           |
| Group heading                           | `SectionLabel`                                             | Uppercase, muted, one size everywhere.                                                                                                                                                                                                                    |
| Usage bar                               | `Meter`                                                    | Always paired with a number.                                                                                                                                                                                                                              |
| Pushed screen header                    | `ScreenHeader`                                             | `back` or `close`, fixed for the screen's life.                                                                                                                                                                                                           |
| Remote state                            | `ScreenState`                                              | `loading`, `empty`, `error`, `offline`; an offline state always offers a way back.                                                                                                                                                                        |
| Top notice                              | `NoticeBanner`                                             | At most one per screen, the most severe state.                                                                                                                                                                                                            |
| Notice needing nothing from the user    | `NoticeIsland`                                             | Floating top-center capsule, no layout height: reconnecting (tap reconnects), saved list copy.                                                                                                                                                            |
| Confirmation                            | `ConfirmSheet`                                             | Replaces the system `Alert`; the button names the verb; `danger` only when something is lost.                                                                                                                                                             |
| Result feedback                         | `Toast` (`showToast`)                                      | The same top-center capsule as `NoticeIsland` (`IslandCapsule`), which steps aside while it shows; a new toast replaces the old; results only (copied, could not open), ~3 s, errors 6 s, one action such as Undo 8 s. Confirmation stays `ConfirmSheet`. |
| Menu on a tapped control                | `PopoverMenu` + `PopoverAction`                            | Short anchored menus (a header's ⋮, a chip's choices).                                                                                                                                                                                                    |
| Actions on one object, choices, details | `BottomSheet` + `SheetTitle`, `SheetAction`, `SheetCancel` | Long-press menus, pickers, inspectors; `Cancel` for menus, `Done` when choices apply as tapped.                                                                                                                                                           |

A multi-step task (New Session, Add Project) is a full screen, not a sheet.

## Color and state

- Use Desktop's canonical Dracula palette from `@caxri/protocol`. Mobile components map those shared
  colors to semantic roles through `useMobileTheme()` instead of copying raw values.
- Follow-system appearance, a light theme, and an in-app appearance switch are deferred until they
  can share one reviewed semantic mapping with Desktop. Native system chrome and the splash
  background stay dark Dracula.
- Body, muted, primary-action, and danger color pairs must retain WCAG AA contrast in automated tests.
- Never rely on color alone. Every status includes a label and, where useful, a shape or icon.
- `loading`, `empty`, `error`, `offline/stale`, and `ready` are first-class states on every remote
  surface. A read that cannot start because the phone is offline says so and offers a way back; it
  never shows a spinner that cannot end (Session deep link, New Session Projects, Project views).
- A screen that throws renders a generic `Something went wrong` screen with `Try again`. It never
  shows the error message or stack, which can carry Session, path, or Terminal details.

## Accessibility

- Every interactive element has a stable `testID`, an accessibility role, a concise label, and a
  result-oriented hint when the action is not self-evident.
- Decorative marks are hidden from the accessibility tree. Group status icon and label as one
  announcement.
- Support TalkBack traversal in visual order and reduced motion. No state change depends on a
  transient animation.
- Live Terminal output and streaming conversation content are never accessibility live regions;
  background output must not interrupt TalkBack.
- Test default and enlarged text on phone and tablet widths before delivery.

## Testing position

- Pure cryptography, frame replay protection, protocol projection, sorting, reconnect state,
  parsing, and policy checks run in Vitest without React Native mocks.
- The guarded Android acceptance test launches the real Desktop and Server with a fake Agent, pairs
  through the encrypted gateway, taps only stable `testID` controls, and proves the exact bounded
  PTY write and resulting state transition.
- Device receipts contain only stable identifiers, enabled/clickable flags, counts, and timings.
  They exclude visible copy, source, Terminal output, Agent transcripts, credentials, and
  environment data.
- Android and iOS native builds are both exercised locally. Android currently owns the automated
  interaction path because ADB offers explicit device selection and deterministic system control.

## Client data flow

- One connection owner per host owns retry, backoff, and foreground recovery. Query code never
  retries writes on its own.
- Adopt TanStack Query for request/response views (Session list, Projects, Changes) and migrate the
  dashboard in the same change. Server events are invalidation hints; the authenticated Server
  response is the source of truth.
- Terminal bytes and conversation updates arrive through Server subscriptions and never enter the
  query cache. Only the bounded [read cache](#read-cache) below keeps a copy on the device.
- Only visible views subscribe or poll. Leaving a screen or backgrounding the app ends its
  subscriptions.
- The device credential lives in the secure store. Apart from it, only the read cache persists
  remote data on the device, and only the saved drafts persist the user's unsent input.

### Read cache

A cold start or a phone without a connection shows what the phone last read instead of a spinner:
the Session list, and the newest messages of recently opened Conversations and Chats. It is a read
cache only; nothing is sent from it (see the offline outbox under [Deferred](#deferred)).

- Each saved copy is labeled: `Showing Sessions saved 5m ago.` in an island over the list and
  `Showing messages saved 5m ago.` at the top of a Conversation or Chat, above any state notice.
  The app-wide `Reconnecting…` notice and every disabled mutation keep explaining why it is not
  live. While the screen below labels its saved copy, the banner's body reads only `Replies are
paused until Caxri reconnects.` instead of repeating `Showing the last known state.`
- The first live read replaces the saved copy as a whole; the label disappears with it. A saved
  copy is never merged into live history, because it has no cursor into it.
- What is kept: the Session dashboard as the Server returned it, and per Conversation or Chat the
  newest 50 items, for at most 20 Conversations and Chats (least recently saved go first). A Chat
  is cut at a turn boundary: a turn the limit would split is left out whole unless it is the only
  one, so the saved copy shows the same turn cards the live read does (`MOB-CHAT-29`).
  Conversation tool and system-event details, Chat command and tool output, file diffs, image
  previews, and pending approvals or questions are dropped before writing: like diagnostics, the
  cache keeps no Terminal output or source. It never holds the device credential, pairing links,
  or any key. A saved Chat keeps the model in use, so the composer names it as Desktop does, and
  keeps each image's place as an empty tile until the connection returns and the thumbnail loads.
- Entries are files in the app's private document directory, each tagged with the pairing scope
  (host, device, generation) that read it. An entry from another scope or an older format reads as
  a miss. Forgetting the computer, a revoked device, and a new pairing delete the whole cache, and a
  write still pending at that moment is dropped. A start that finds no stored pairing also deletes
  it, for an app the system ended between losing its credential and clearing the cache.
- A copy is written only under the pairing it was read under, and only while that pairing is
  current: a read that outlives a pairing change, or a write still pending at that moment, is
  dropped rather than saved under either pairing.
- Writes trail the live view by one second and flush when the app goes to the background. Every
  read or write failure counts as a miss, so a broken file never blocks the live view.
- The store is the shared device store (`packages/protocol/src/device-store`), the same engine the
  Desktop Renderer's Editor backups use; see [client-local data](../client-local-data.md).

## Performance budgets

- Terminal output is written to xterm in batches, at most once per frame.
- The Session list and Conversation are virtualized.
- Switching segments never blocks input; a busy Terminal cannot stall navigation.

## Pairing

- The first screen says `Pair with Caxri` and `Connect to Caxri running on your computer.` Its two
  actions are `Scan pairing code` and `Paste pairing link`; the footnote points to
  `Settings → Mobile` on the computer. Only buttons that open another screen carry a trailing
  chevron; the scan and paste screens go back through a header chevron.
- Camera access is optional. Refusal keeps paste pairing reachable and never blocks the rest of the
  app.
- Pairing links and one-time secrets are never written to app-owned durable storage. Copy places the
  complete two-minute, single-use link on the system clipboard; persist only the resulting bounded
  device credential in the operating system secure store.
- The client stores the addresses advertised at pairing time. With Tailscale available, the stable
  Tailscale address keeps working across Wi-Fi changes; without it, a changed LAN address requires
  pairing again. Automatic LAN discovery stays deferred.

## Deferred

| Capability                      | Why it waits                                                                                                                                                                      |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Offline outbox                  | Bounded Agent-submit receipts can remain unknown and do not prove Agent execution; automatic resend is unsafe. The [read cache](#read-cache) shows saved content but never sends. |
| System push and Live Activities | Requires a push service outside LAN/Tailscale; designed together with notification privacy (#499).                                                                                |
| Multiple hosts                  | Routes and query keys already carry `hostId`; the UI waits for demand.                                                                                                            |
| Voice beyond system dictation   | The system keyboard's dictation already works in the composer.                                                                                                                    |
| iPad keyboard shortcuts         | Tablet layout ships first; hardware-keyboard behavior follows.                                                                                                                    |

## Open verification gates

- Release-build startup and frame benchmarks on at least one Android phone-class device and one iOS
  simulator/device, with app-owned first-interactive instrumentation.
- Sleep/wake, network handoff, and reconnect coverage before background notifications.
- A device automation layer such as Maestro only when a second critical native workflow justifies
  another dependency and its installation is explicitly approved.
