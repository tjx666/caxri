---
kind: living
status: current
---

# Mobile transport

The Mobile gateway is a separate, default-off WebSocket endpoint on a private IPv4 address. Once the
owner turns it on, the device registry remembers that choice (`accessEnabled`) and the next Server
start reopens the gateway on its own; turning it off clears the flag. A failed reopen logs
`mobile_gateway.access_persistence` and leaves access off, as the Settings switch then shows. Pairing
and reconnect use the versioned encrypted handshake in `@caxri/mobile-transport`. Version 4 lets a
reconnect `hello` carry a timing-only `trace` (the route grace the phone used and how long its socket
took to open) and registers a subscription before its authorization check, as described under
[Authority and lifecycle](#authority-and-lifecycle). A mismatched `hello` receives a plaintext
`version-mismatch` frame before authentication; all application frames after authentication are
sealed with the session key and monotonically increasing counters. A paired phone refused by a
newer Desktop can instead open the frozen, version-independent `update-recovery-v1` exchange as the
first frame of a new socket; it proves the pairing credential, returns only the Android update
manifest and download URL, and never becomes an application session. See
[update.md](update.md#update-recovery).

The same HTTP server also serves `GET /mobile/update/<token>` for the update APK. That route carries
no application frames: the bearer token is issued over the sealed channel and the payload is checked
against a sealed MD5; see [update.md](update.md).

Outside the LAN or tailnet, a phone can reach the same gateway through a Relay that splices its
socket to one the Server dials back; the handshake and every frame above stay end to end. See
[relay.md](relay.md).

## Pairing key agreement

Pairing links expire after two minutes and are single-use. X25519 key agreement, the pairing secret,
transcript-bound HKDF keys, mutual confirmation, directional AES-256-GCM frames, monotonic counters,
frame limits, and device generation checks protect the connection (`packages/mobile-transport/src/session-keys.ts`).
Resulting device credentials live in the operating system secure store; pairing secrets remain in
memory only. Every mobile mutation is re-authorized by Server Core: Project grants, device
generation, Primary Agent Terminal identity, waiting state, attention generation,
control-character rejection, and the 1 KiB reply limit are checked immediately before PTY input, so
a stale or optimistic client cannot widen its own authority.

## Application frames

The handshake, `version-mismatch`, and update recovery are JSON text messages. Since version 5,
every frame after authentication is one binary WebSocket message, built by `sealMobilePayload` in
`packages/mobile-transport/src/sealed-frame.ts`:

```text
wire       [version u8][counter u48 BE][AES-256-GCM ciphertext]
plaintext  [flags u8][jsonLength u32 BE][UTF-8 JSON][chunk bytes]
```

The connection ID is not repeated per frame; the AES-GCM additional data binds it, so a frame moved
to another connection fails to open. A payload's top-level `chunk` (`Uint8Array`) travels as raw
trailing bytes with flag bit 0 set, so Terminal output crosses the wire at its own size; the
version 4 encoding hex-encoded it inside the JSON and then hex-encoded the ciphertext inside a JSON
envelope, which put about four bytes on the wire for every Terminal byte. Alma made the same move for its remote connection (JSON plus base64 to a binary inner frame negotiated in the handshake); Caxri bumps the transport version instead of negotiating, since no compatibility release exists yet. Either side closes a
connection that sends a text frame after authentication or a binary frame before it.

The phone seals and opens frames through `sealMobilePayloadWith` and `openMobilePayloadWith` with the
platform's native AES-GCM (`expo-crypto`, wired in
`apps/mobile/src/features/connection/expo-frame-cipher.ts`); the Server keeps the synchronous
pure-JS cipher. Hermes has no JIT: on an Android emulator release build the pure-JS cipher took
10.9 ms to open a 24 KiB Terminal frame and 8.9 ms to seal one, against 0.4 ms and 0.6 ms natively,
with byte-identical frames. Native sealing is asynchronous, so `sendSealed` takes the counter when
called and writes frames in that order, the only order the Server's replay guard accepts.

The shared transport package validates each outer frame. `request.request` and `reply.reply` are
then validated by the protocol package at their respective endpoints. They keep the existing
`CommandRequestEnvelope` and `CommandReplyEnvelope`; `reply.reply.id` is the single correlation key
for commands, subscribe, and unsubscribe.

| Direction       | Frame                                                                          | Meaning                                                             |
| --------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| Client → Server | `request {request}`                                                            | Invoke one authorized command.                                      |
| Client → Server | `subscribe {id,resource}`                                                      | Create a subscription; reply result is `{subscriptionId}`.          |
| Client → Server | `unsubscribe {id,subscriptionId}`                                              | Remove a subscription; reply result is `{}`.                        |
| Client → Server | `heartbeat {nonce}`                                                            | Probe the authenticated connection.                                 |
| Server → Client | `reply {reply}`                                                                | Command or subscription acknowledgement, including protocol errors. |
| Server → Client | `event {subscriptionId,sequence,kind}`                                         | Content-free invalidation or resync notice.                         |
| Server → Client | `stream {subscriptionId,sequence,kind,generation,chunkIndex,chunkCount,chunk}` | Terminal snapshot or live output chunks.                            |
| Server → Client | `heartbeat-ack {nonce}`                                                        | Echo the client's probe nonce.                                      |
| Server → Client | `revoked`                                                                      | Final encrypted revocation notice, followed by close.               |

Resources are `{kind:'dashboard'}`, `{kind:'conversation',sessionId}`, `{kind:'changes',sessionId}`,
`{kind:'extensionViews',sessionId}`, `{kind:'terminal',terminalId}`, `{kind:'agentChat',terminalId}`,
`{kind:'botInbox'}`, and `{kind:'deviceActions'}`. An extension views subscription requires `mobile.tree.children` and an authorized Session;
it receives a content-free `extensionViews.changed` for each `viewContainers.treeChanged` scoped to that Session,
and the phone re-reads the extension tree it is showing in place. Server Core also refreshes a Session's
Git and Status views only while a Desktop window shows it or a phone holds this subscription. A
Bot Inbox subscription receives a content-free `botInbox.changed` for every
`botInbox.changed` Server event and requires the `mobile.botInbox.list` grant. A device actions
subscription is the one event that carries a body: `deviceAction.requested` holds an action for the
phone to run, which it answers with `mobile.deviceAction.complete`; see
[device actions](device-actions.md). An Agent Chat subscription
carries `agentChat.patch` events holding a frame-sized patch, or a content-free `agentChat.changed`
when a patch cannot fit; see [Agent Chat](../agent-chat.md#mobile). The Server chooses opaque subscription IDs. `sequence` starts at
zero for each subscription and increases across both `event` and `stream`. Dashboard and
conversation events use `dashboard.changed` and `conversation.changed`; they carry no Session,
Project, transcript, or Terminal content. Clients re-query an authoritative snapshot after a hint.
Terminal snapshots are UTF-8 JSON of `TerminalSnapshot|null`; output is UTF-8 text. Both split into
at most 24 KiB of raw bytes per `chunk` frame. A subscribe reply is sent before the first
snapshot chunk. Snapshot chunks carry `nextHostSequence`; output chunks carry `hostSequence`.
The client assembles a snapshot before applying later output. Each Terminal subscription has its
own wire sequence, while Host sequence and generation detect source loss or Terminal restart.

Every WebView document-ready event retires the previous observer and requests a new snapshot.
Observer cleanup also drops pending native-to-WebView output. Snapshot replacement queues a hard
reset in xterm's input stream after sizing the grid, so old asynchronous parser writes cannot
appear on the replacement screen. Android recreates the native WebView when its renderer exits.
An explicit renderer failure immediately invalidates the control target and retires the observer;
retry creates a new document. Input stays disabled until its ready event and a fresh snapshot.

## Authority and lifecycle

Server Core checks the live device generation, exact role, and Project grant for every command and
subscription. A dashboard subscription requires `mobile.dashboard`; a Terminal subscription
requires `terminal.preview` and an authorized Terminal; a conversation subscription requires an
authorized Session. Every push checks the current grant and resource again. A changed or revoked
grant cannot turn an old connection into broader access. Revocation closes the socket and removes
all subscriptions; close and gateway disable also clear them. Terminal subscriptions use the Host
observer API, never Desktop attachment. Each Terminal is subscribed at most once per socket and
at most four Terminal observers are retained per socket. Host gaps, generation changes, and Host
exit send `resync-required` and end the affected subscription.
Authorization, event publishing, and client resource routing use exhaustive resource switches so
adding a subscription kind requires an explicit decision at every boundary.

Pairing attempts carry a controller-local generation. A newer attempt, Forget, or unmount invalidates
older work before it can become the active connection. Credential writes share one serialized queue;
if a native write finishes after invalidation, the previous value is restored inside that queue
before another credential operation can run. Obsolete attempts cannot overwrite a newer pairing.

The gateway serializes decrypt and replay-counter checks, then dispatches up to 32 commands or
subscription operations per socket concurrently. A slow command cannot block heartbeat or another
reply. Outbound sealing assigns counters on one synchronous path, preserving replay order even when
command replies finish out of order. Before sending a completed operation, the gateway rechecks
that the same authenticated device and generation are still active. Sends attempted while a socket
or session is already closing raise `MobileSocketClosingError`, so normal close races are not
misreported as `sendFailed`.

The client keeps up to 32 requests in flight and buffers overflow in a bounded 64-entry FIFO wait
queue (`mobile-frame-router.ts`); requests past the queue cap fail individually with `CAPACITY`,
and queued requests that expire before dispatch reject only themselves without closing the socket.
Per-request errors and timeouts never tear down a healthy connection. Active subscriptions are
capped at 32 client-side with a fast `CAPACITY` error, and listener exceptions are isolated from the
read loop.

The client sends a heartbeat every three seconds while foregrounded and treats a missing answer
after eight seconds on direct routes (12 seconds over the Relay) as a connection failure;
authenticated inbound frames defer that deadline (up to twice the window) while outbound heartbeats
keep running so Terminal size leases stay renewed. Late answers to heartbeats sent before background
pauses or timed-out probes are ignored (up to 64 abandoned nonces, and 256 expired reply or retired
subscription IDs). A foreground heartbeat probe that waits more than 1.5 seconds (4 seconds over the
Relay), or an idempotent read that waits more than three seconds (8 seconds over the Relay), fails
only itself: the connection stays open and the phone dials a replacement, aborting that dial at once
if any authenticated frame arrives on the old connection before the replacement is ready. Returning
to the foreground probes only after up to 5 seconds in background, probes and hedges in parallel up
to 15 seconds (25 seconds over the Relay), and restarts after longer gaps; an actual network type
switch while connected also probes and hedges in parallel, and any in-flight recovery action is
aborted on backgrounding, restart, pairing, or forgetting the device. The Server closes a direct
socket after 20 seconds (30 seconds over the Relay) without a valid authenticated client frame, and
tunes accepted LAN sockets with TCP `noDelay` and 10 second `keepAlive`. The per-source LAN
admission window allows 40 attempts per minute. The client considers its view stale after eight
seconds without a valid authenticated Server observation, retains the last snapshot, and disables
mutations until fresh data arrives. On reconnect, a visible view sends its subscribe and then its snapshot read
right behind it, without waiting for the acknowledgement, so the two cost one round trip instead of
two; several subscribes may await acknowledgement at once. The gateway registers a non-Terminal
subscription while it dispatches the subscribe frame, before the asynchronous authorization check,
and a change it observes before the acknowledgement was delivered becomes one content-free
`*.changed` hint right after it, because the read may have taken its snapshot first. An event
arriving during that query triggers another refresh. Background or unmounted views
unsubscribe. A push can reach the socket before its subscribe reply; the client buffers a bounded
number of such frames by subscription ID and replays them when the reply installs the listener.
An early `resync-required` takes precedence over an acknowledgement and restarts subscription and
snapshot recovery.

An authenticated foreground heartbeat also renews any Terminal size lease held by that exact
connection and subscription. The Host restores Desktop's latest desired size on unsubscribe,
socket close, revocation, release, or its independent 12-second lease timeout. Only an explicit
`mobile.terminal.takeOver` request can alter the PTY size; `mobile.terminal.release` returns size
ownership to Desktop. `mobile.terminal.input` and `mobile.terminal.scroll` are fenced to the observed
Terminal generation; scroll needs no size lease.
Terminal Host publishes `terminal.sizeOwnership` with the owner and actual PTY grid on takeover,
mobile size changes, release, timeout, and Desktop attachment. Server Core filters stale Host
generations before relaying the event. Desktop keeps xterm at the mobile-owned grid while reporting
its latest fitted grid for restoration. The ownership event is transient: a late or reconnected
Desktop receives current state from its new attachment instead of replaying an expired lease.

## Backpressure and privacy

Each socket has a bounded inbound frame queue and at most 32 subscriptions. Outbound queues have
both per-subscription and per-socket byte limits, so duplicate subscriptions cannot multiply one
slow socket's backlog without bound. When a queue overflows, the Server serializes one `resync-required` event with `reason:'capacity'`
behind any in-flight send on that subscription (allocating its sequence number inside the tail
continuation so sequences stay strictly monotonic), removes that subscription, and expects the
client to subscribe and query again. Content-free `dashboard.changed` hints coalesce over a 750 ms
window, concurrent `mobile.dashboard` reads with the same principal and normalized query share one
in-flight read (re-checking authority before and after awaiting), and mobile dashboard invalidations
debounce for 150 ms. One slow subscription does not delay another. If the socket itself cannot
accept a sealed frame, the Server ends that socket for recovery.
Snapshot chunks are sent one completed WebSocket write at a time, so a normal 2 MiB snapshot
does not consume the queued output budget. Host output buffered behind a snapshot remains bounded
per subscription and per socket. A Host source gap uses `reason:'source-gap'`; a restart or lost
Host uses `reason:'generation-changed'`.

Dashboard and conversation hints must remain content-free. Terminal bytes go only to a currently
authorized Terminal subscription and never enter the durable recovery journal or diagnostic logs.
The gateway validates resource scope before each push, including after a same-host re-pair changes
Project grants. Live Terminal observation and size ownership are governed by the separate Terminal
observer contract; mobile transport does not resize Desktop's Terminal by subscribing.

Gateway diagnostics record only closed failure reasons, never addresses, raw errors, credentials,
frames, or Terminal bytes. Each reason emits one first-occurrence warning per gateway lifetime;
repeated failures increment fixed counters. A cumulative summary is emitted on the next failure
after a minute, and pending counts are flushed when access is disabled. This bounds log volume
without hiding repeated admission, authentication, frame, or capacity failures.

Every `mobile_gateway.connection_ended` record carries a closed `cause`: `peer-closed` (the phone
sent a close frame), `peer-dropped` (the socket ended with no close frame), `heartbeat-idle` (no client frame for 20 seconds on direct routes or 30 seconds over the Relay,
usually a phone in the background), `server-terminated` (with the
Server's `failureReason`), `revoked`, or `gateway-disabled`. An `outboundCapacity` end also records
the refused frame's `bufferedBytes`, `frameBytes`, and closed `payloadKind` (such as `reply` or
`event:dashboard.changed`), so a large reply can be told from a push burst on a slow link. The Server records its own decision
before the socket closes, because its `terminate()` and a lost network both reach the close handler
as code 1006. `heartbeat-idle` is counted as `heartbeatIdle` in the failure summary but never
raises the first-occurrence warning, since a backgrounded phone is expected to go quiet.

The phone has no structured-log sink, so it states its own reason in the close frame: a
private-range close code from `mobileClientCloseReasons` in `@caxri/mobile-transport` (for example
4001 `heartbeat-timeout`, 4004 `protocol-error`, 4010 `unmounted`). A `peer-closed` record carries
the numeric `closeCode` and, when it is one of these, the decoded `clientReason`. A close without a
code reads as 1005.

The [Conversation guide](conversation.md) covers the authorized timeline snapshot, cursor recovery,
and native mobile rendering behind the content-free hints.
The [Changes guide](changes.md) covers authorized Git snapshots, bounded diffs, and the
content-free `changes.changed` hint.
