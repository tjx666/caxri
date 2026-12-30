# Codync (leepokai/Codync)

_Researched 2026-12-30 against release 2.66.1 (commit `d31bb8a`)._

- **Positioning**: Open-source, agent-agnostic alternative to Grok Bot, Muse, and Dots. Turns local coding agents
  (Claude Code, Codex, Gemini CLI, Cursor, Copilot, OpenCode, Pi, Grok Build, and ~40 ACP registry agents) into
  persistent named _bots_ messaged from iPhone, Android, macOS, Windows, Linux, or a terminal UI (`codync-host tui`).
  Intentional non-IDE chat-first model: no built-in file explorer, editor, or Git diff workbench.
- **Tech stack**: Single Rust host binary (`codync-host`, Rust 2024, SQLite + global `rev` sync, `axum` HTTP/SSE +
  WebSocket), thin Electron desktop app (`apps/desktop/`, replaced SwiftUI macOS and GTK4 Linux apps in 2.7.0 because
  long streaming Markdown stalled SwiftUI lazy stacks), native SwiftUI iOS app (`apps/ios/`), native Kotlin/Jetpack
  Compose Android app (`apps/android/`), Rust `ratatui` TUI (`host/src/tui/`), Cloudflare Workers + Durable Objects
  relay (`cloud/`), separate APNs/FCM push worker (`relay/`), and self-hosted Node.js `private-relay/`.
- **License**: Apache-2.0.

## Architecture highlights

- **Host-owns-all + ACP registry + native adapters**: `host/crates/agent/src/registry.rs` caches the official ACP
  registry (`cdn.agentclientprotocol.com/registry/v1/latest/registry.json`, 24 h TTL) and auto-fetches ~40 adapters
  (archive, `npx`, or `uvx`). For Claude Code and Codex, Codync replaced external registry adapters with in-binary Rust
  adapters (`codync-host agent-native claude|codex`, `host/crates/agent/src/native/`) speaking ACP to the host actor
  and native streaming JSON / `codex app-server` v2 to the CLI, passing long prompts/configs via temp files under
  `launch/` to avoid Windows `cmd` length/newline limits.
- **containerd-style Agent Shim (`host/crates/agent/src/shim.rs`)**: Runs each agent behind a versioned copy of the
  host binary (`codync-host agent-shim <socket>`) in its own session (`setsid` or `systemd-run --user --scope`).
  Stdout lines are numbered; host acks every 300 ms only after persisting actor state. On host restart, crash, or
  update, live agents keep running for up to 10 min (`UNATTENDED`), preserving open approval/question cards. PID files
  store shim + agent + child PIDs with start timestamps and a boot marker so reused PIDs are never signaled.
- **Prompt-cache preservation and compaction (`docs/architecture/agent-prompt-and-cache.md`)**:
  - **Frozen instruction snapshot**: rendered once per session (`kv` `context.<bot>`) and kept byte-identical; forks
    copy parent instructions and MCP toolsets byte-for-byte.
  - **Warm patch (`<warm_patch>`)**: while the cache is warm, memory/profile/connector updates ride in the next user
    message instead of mutating tools/system and busting the prefix.
  - **Compact-first rebase (`host/src/agent/bot/rebase.rs`)**: runs compaction _before_ restarting with updated
    tools/instructions so the summary reads the warm cache. When background work is active, compacts in-place
    (`host/src/agent/bot/in_place.rs`) with a keep-list of active job IDs instead of killing background tasks.
  - **Live TTL inference & compiled facts (`cache_ttl.rs`, `prompt_caches.json`)**: resolves cache TTL from reported
    fields, env settings, observed pause-turn read/write ratios, or compiled-in provider facts; computes idle
    compaction size from a breakeven cost formula instead of a fixed constant.
  - **Two-layer Markdown memory (`codync-mem`)**: `<data>/shared-memory/` + `<data>/bots/<id>/bot-memory/` with
    token-budgeted `MEMORY.md` indices, unified `memory` MCP server, and substring search (no vector RAG).
- **Ordered fallback chain & offline probe (`host/src/agent/fallback/`)**: Per-bot chain of
  `(backend, loginProfile, model, modelOptions)` steps supporting same-CLI model downgrade, multi-account login
  profiles (isolated via `CLAUDE_CONFIG_DIR` / `CODEX_HOME` without changing `HOME`), and cross-provider failover with
  computer-wide shared cooldowns (`rest.rs`) and parked per-login sessions (`park.rs`). Before failing over on
  possibly-network errors (`Overloaded`, `SignedOut`, `NotStarting`), probes TCP 443 (`network.rs`, 3 s timeout);
  offline pauses the chain with zero rests instead of cascading failovers.
- **No-LLM usage reading (`host/src/usage/`)**: Reads Claude limits via `claude -p /usage` (blanking gateway/cloud env
  vars via `--settings`), statusline HTTP ingest (`POST /ingest/statusline`), and ACP `_claude/rateLimit` events;
  Codex via `account/rateLimits/read`; Antigravity via `agy usage --json` or cached `/usage`; Copilot via headless
  `account.getQuota` (30 min throttle). All usage brakes are opt-in per bot under Limits.
- **Unified OS sandbox + two-axis permission taint (`codync-sandbox`, `host/src/access.rs`)**: Compiles one policy to
  macOS Seatbelt (`sandbox-exec`), Linux `bwrap` (with seccomp blocking `AF_VSOCK`/`io_uring`), Linux Landlock
  fallback, or Windows MXC `ProcessContainer`, plus turn-end `Snapshot` restore for locked paths where the kernel
  cannot enforce immutable subpaths. Separates agent **Mode** from caller **Level** (`deny < read < ask < auto <
allow`) and propagates taint across peer/group/remote turns (`UNDER_CEILING`).
- **Worktree filling (`host/src/chat/work/fill.rs`)**: Copies `.worktreeinclude` ignored paths via `cap-std` open
  directory handles and macOS `fclonefileat(NOFOLLOW)` (no TOCTOU), symlinks `sharedFolders` (like `node_modules`),
  and writes them into `.git/info/exclude` so `git add -A` never commits them.

## Standout product and UX patterns

- **Unified multi-bot rounds & parallel unseen fan-out (`host/src/chat/rounds/`)**: Every multi-party exchange
  (bot-to-bot, group chat, thread-to-bot) runs in ephemeral cache-preserving forks (`session/fork`); only conclusions
  return to home chats. When multiple bots are `@`-mentioned (or `@all`), earlier responders answer in parallel
  without seeing each other and the last-named bot waits, reads all replies, and synthesizes. Codync's own 20-run
  benchmark (`docs/design/agent-collaboration-research/our-own-test.md`) reported 33% faster completion and 27% fewer
  tokens on Claude Code (26% faster on Codex), while cutting agreement with a wrong premise from 17/20 (sequential) to
  1/20.
- **Host-owned Dev Servers (`host/src/dev_servers/`)**: Host supervises dev server/watch child processes (max 5 per
  bot, host env without agent API keys) so they survive idle agent stops or session switches and clean up with
  worktree deletion. Automatically detects listening ports and computes local/LAN/Tailscale URLs.
- **Notch Island (`apps/desktop/src/main/island.ts`)**: Opt-in floating macOS notch / top-edge HUD showing working
  count, inline approval cards (`Option+Y`/`Option+N` while shown), choices, usage, and quick voice/text input.
- **Up-after-Stop & Double Esc (`docs/features/rewind.md`)**: Pressing Up in an empty composer right after stopping a
  turn rewinds that turn and restores the user's message and attachments into the composer; double Esc (500 ms) stops
  the innermost running turn.
- **Mobile, Relay, Sealed Push, Remote Screen, Voice, and Store Gate**:
  - **Relay (`cloud/`, `private-relay/`, `docs/reference/remote-relay.md`)**: Mandatory post-quantum X-Wing
    (`ML-KEM-768 + X25519`) + Ed25519 + ChaCha20-Poly1305 E2EE over Cloudflare Durable Objects (with WebSocket
    Hibernation), 1.5 s direct LAN/Tailscale race, E2EE Offline Mailbox (24 h TTL), 6-digit commit-then-reveal SAS
    multi-computer access grants, and P2P host-to-host `iroh` QUIC (`codync-network`).
  - **Private Push (`relay/`, `apps/ios/NotificationService/`)**: Push worker holds APNs/FCM keys and issues opaque
    AES-GCM tickets; host seals notification payloads with X-Wing to the phone's `pushKey` (1300 B plaintext cap);
    iOS Notification Service Extension decrypts locally into Communication Notifications (`INSendMessageIntent`) with
    bot avatars. Dynamic Island uses custom timer-digit TTF fonts to animate at 1 fps within ActivityKit limits.
  - **Remote Screen & Computer Use (`apps/screen-macos/`, `cua-driver`)**: WebRTC hardware H.264 with DTLS 1.3 PQC and
    dual reliable/unordered input channels; macOS `CodyncScreen.app` isolates Screen Recording and Accessibility grants
    so agent shells cannot inherit them.
  - **On-device speech (`apps/speech-apple/`)**: Uses Apple's `SpeechTranscriber` (`SpeechAnalyzer` on iOS 26 / macOS
    26 Apple Silicon) with fallback to `DictationTranscriber` / `SFSpeechRecognizer`, plus a zero-permission macOS
    double-tap Command global voice shortcut via JXA `NSEvent` monitoring.
  - **Store-lag Release Gate (`tools/release-gate.py`, `docs/reference/compatibility.md`)**: Holds GitHub `latest`
    promotion and Homebrew cask updates until both App Store and Google Play publish a version meeting `MIN_APP`, and
    tests wire-shape snapshots (`wire_shape.rs`) so breaking fields require a `MIN_APP` bump.

## Engineering and eval tooling

- **`tools/pr-prove.mjs`**: For `fix:` PRs, runs the base branch's check script to prove new/edited tests pass on the
  fix and fail (without compile breakage) when non-test files are reverted to base.
- **`tools/ci-burn-in.mjs`**: Automatically runs added/edited E2E specs 10x (Playwright) or 3x (Android Maestro) with
  zero retries to catch flakes before merge.
- **`tools/semgrep/capabilities.yml`**: Diff-only Semgrep rules that flag newly added subprocess/network/filesystem
  capabilities relative to the base branch.
- **`tools/agent-upstream/`**: Nightly/PR checks against the live ACP registry using `@copilotkit/aimock` to catch
  adapter regressions and leaked agent processes without spending provider tokens.
- **`tools/conversation-eval/` & `tools/memory-eval/`**: Real-agent multi-bot scenario benchmarks (17 scenes) and
  52-case bilingual (`zh-Hant` / English) memory and prompt-cache hit-rate evaluations.
- **`tools/phone-text-fit.mjs` & `docs/design/visual-language/text-that-fits.md`**: Static Swift/Kotlin/CSS linters
  plus screenshot overflow checks enforcing wrap-vs-truncate contracts across narrow viewports and large text.

## Relevance to Caxri

- **Already covered in Caxri**: Server-first multi-client architecture, idle Chat prompt-cache compaction
  (`docs/session-compaction.md`), usage-limit recovery cards with auto-continue after reset and cross-Agent
  continuation (`docs/agent-usage-continuation.md`), blind-splice E2EE Relay with direct-route racing
  (`docs/mobile/relay.md`), Caxri Bot / Delegated Sessions / Consult / Peer Inbox, and mobile dev-server preview proxy
  (`docs/mobile/preview.md`).
- **Highest-value references for future Caxri work**:
  1. **Private Push & Live Activity (`#499`)**: Codync's opaque-ticket push worker + per-device sealed payload + iOS
     NSE local decryption is a concrete privacy-preserving pattern matching Caxri's payload-blind Relay boundary.
  2. **Chat provider survival across Server Core restarts/updates**: `agent-shim` (versioned shim + numbered stdout
     acked after SQLite persistence + PID-with-start-time reaping) solves mid-turn survival for Chat processes where
     Caxri's `Terminal Host` currently covers only PTYs.
  3. **Cache-safe context updates & compact-first rebase**: `<warm_patch>`, compact-before-restart rebase, in-place
     compaction beside background work, and live cache-TTL inference extend Caxri's idle Chat compaction.
  4. **Parallel unseen fan-out + synthesizer**: Directly applicable to Caxri's multi-Agent Consult / review /
     second-opinion flows to cut latency and prevent sycophantic confirmation bias.
  5. **Automated fallback chain & offline probe**: Model/profile/provider failover with shared computer cooldowns and
     TCP 443 offline detection before tripping rests complements Caxri's usage-limit continuation.
  6. **Engineering & CI gates**: `pr-prove.mjs` (reversion proof for `fix:` PRs), `ci-burn-in.mjs` (E2E flake burn-in),
     and `semgrep/capabilities.yml` (diff-only capability audit) align directly with Caxri's agent-native operating
     model.
