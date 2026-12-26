---
kind: living
status: current
---

# Mobile connection status

The Connection status screen shows live Relay health, segmented latency, throughput history,
recent disconnect reasons, and an on-demand active speed test on the phone. Its goal is to let
anyone tell whether slowness or drops come from the phone's network, the Relay server, or the
computer's own uplink.

## Entry and access

Every paired device role (`view`, `reply`, and `control`) can open the screen from two places:

- The Session home header menu (**Connection status**), route `/h/[hostId]/connection`.
- Settings under **Computer** by tapping the **Status** row.

## Data sources and polling

While the screen is focused and the app is in the foreground:

- **Client telemetry store** (`apps/mobile/src/features/connection/telemetry/`): keeps bounded
  in-memory ring buffers of E2E heartbeat/probe RTT samples (60), rolling 1-second encrypted frame
  byte buckets (60), handshake timings, reconnect count, and lifecycle events (40). Traffic updates
  throttle notifications to 500 ms.
- **Relay `/health` probe** (synchronized every 3 seconds, even while disconnected): fetches the
  Relay's public `/health` endpoint (`status`, `protocolVersion`, `hosts`, `connections`,
  `standbys`, plus optional `pending`, `uptimeMs`, `bufferedBytes`, and `maxBufferedBytes`)
  directly from the phone and records Phone to Relay HTTP RTT.
- **Server diagnostics** (`mobile.connection.diagnostics`, synchronized every 3 seconds while
  connected): reads active route (`lan` or `relay`), Server socket `bufferedAmount`, handshake
  breakdown, and Relay connector state (`standbyReady`, `pingRttMs`, `reconnectCount`). Polling
  triggers a cooldown-gated WebSocket ping on the computer's Relay control socket.
- **Foreground latency probe** (synchronized every 3 seconds while connected, paused during active
  speed tests): sends an application heartbeat probe without touching Server Core domain queries or
  closing the socket on timeout.

Both `mobile.connection.diagnostics` and `mobile.connection.speedTest` are registered in
`fastMobileReadMethods` so a slow transfer chunk never trips deferred-mutation teardown.

## Active speed test and privacy

Running the speed test executes three bounded phases over the existing encrypted socket:

1. Five sequential idle `ping` probes (median RTT and jitter).
2. Adaptive `download` chunks (8 KiB up to 32 KiB, below the 44 KiB frame cap, up to 4 concurrent
   requests, stopped at 3.5 s or 4 MiB).
3. Adaptive `upload` chunks with the same bounds.

All diagnostics remain content-free and in-memory: Relay `/health`, Server diagnostics, and mobile
telemetry never expose IPs beyond the paired endpoint host, credentials, tickets, or Session data.
When connected over the Relay, Android APK updates still download directly from GitHub Releases
instead of through the Relay (see [relay.md](relay.md)), and the screen displays that note beside
the speed test.
