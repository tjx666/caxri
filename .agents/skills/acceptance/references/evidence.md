# Caxri evidence contract

Every Caxri Acceptance case names exactly one surface (`desktop`, `cli`, or `mobile`) and stores its artifacts
inside the current immutable round's `assets/` directory. A cross-device delivery may include both,
but each case belongs to the surface whose user outcome it asks the reviewer to decide.

## Evidence media

| Type           | Use when                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------ |
| `screenshot`   | Settled desktop or device state, layout, styling, or visual hierarchy is the claim               |
| `dom_snapshot` | Desktop Renderer structure supports the visual observation                                       |
| `gif`          | A short transition or state change is the claim                                                  |
| `video`        | A longer interaction, streaming sequence, or multi-step flow needs continuous proof              |
| `text`         | Focused command output, sanitized receipts, or computed observations support non-visual behavior |
| `markdown`     | Structured reasoning or a concise human-readable analysis supports the observation               |
| `terminal`     | One command execution: published from a `capture`/`import` bundle, never authored by hand        |

The `requiredEvidence` declaration is binding. A final screenshot cannot replace
a required temporal recording, and prose cannot replace a required screenshot.
Every `video` you capture carries chapters (your steps, the claims you verified
on specific frames, and the anomalies you noticed) so the reviewer can seek to
each one instead of watching the whole clip: [video-chapters.md](./video-chapters.md).
The Caxri evidence schema has no `transcript` type. Save transcript-like
event-order evidence as `.txt` and declare it as `text`; use `.md` or
`.markdown` only when the declared type is `markdown`.
Save `dom_snapshot` evidence as `.html` or `.htm`. The interactive
`agent-browser snapshot -i` output supplies element references but is not the
report artifact; serialize the smallest relevant Renderer subtree by following
[agent-browser.md](agent-browser.md), then inspect the saved document.

## Description is mandatory for every artifact

- Reference artifacts from `cases[].evidence` as
  `{ "path": "...", "description": "..." }`, with the path relative to the report
  directory, for example `assets/terminal-layout.png`. The bare-path form is
  rejected because a filename alone tells a reviewer nothing about what the
  artifact shows.
- Write a concise, factual Simplified Chinese sentence identifying the file's
  contents and their relevance to the check, including the action, observed
  state, or target where useful. The reviewer should know why to open it without
  inspecting the payload. A filename, path, id, “JSON”, or “证据” alone is
  insufficient. Do not invent conclusions or put the verdict in the description.
- Example: `assets/terminal-layout-dom.html` → “终端布局稳定后的 DOM 快照，用于核
  对视口尺寸与容器边界。” Describe each artifact separately instead of repeating the
  check title for every file.

## Artifact rules

- Every pass, fail, or blocked observation needs the evidence that supports that
  status.
- Structured data (render counts, startup timings, benchmark or before/after
  metrics, distributions, tables) uses the native visualizations in
  [report.md](report.md#structured-visualizations), not a generated PNG. Keep the
  raw CSV/JSON, trace, or profile as `evidence` beside it.
- Inspect every image, clip, and generated document before citing it.
- A redacted screenshot must still show the state being claimed. A uniform masked row does not prove
  which Session is selected, even with a matching state receipt. Preserve a privacy-safe selection
  marker whose pixels differ for a different selected Session, and inspect both states.
- Passing video evidence must survive the report finalizer's duration, frame-count,
  and visible-variation checks. A short or static frame sequence is not a recording.
- Never copy media from a blocked or failed round into a passing case, and never copy earlier-round
  artifacts into a follow-up round's `assets/` as fresh outcomes. The only file a follow-up round
  may reuse from an earlier round is an unchanged `before` baseline image inside a `before`/`after`
  comparison pair for a check actually re-verified in this round, paired with freshly captured
  `after` evidence. The finalizer compares immutable round history and rejects disallowed media
  reuse, as well as one video attached to multiple passing cases.
- Never upload credentials, cookies, tokens, private user data, unrelated host
  windows, notifications, or a developer's resident Caxri state.
- Pairing links and QR payloads are credentials. Mobile raw accessibility trees can also contain
  Terminal previews, Session names, Project paths, keyboard suggestions, or pairing data; use
  Caxri's sanitized Android semantic/result receipts and review iOS hierarchy text before citing it.
- Terminal fixture rows can contain private output. Keep the raw preflight input in a temporary
  directory outside the report and its `assets/` tree, delete it after preflight, and cite only the
  schema v2 receipt. The receipt may retain grid identity, row widths, border booleans, and error
  codes; it must not retain rendered row text or any other unreviewed Terminal content.
- Never include a complete `caxri://` pairing URL, QR image, device credential, X25519 key, AES-GCM
  nonce, token, or secret-like value in evidence paths, files, observations, or `report.md`. Do not
  upload unfiltered ADB `logcat` or Simulator logs. Prefer allowlisted receipts; if private material
  entered a capture, invalidate it and rerun the isolated case instead of editing it into a pass.
- Capture mobile screenshots and recordings from the device framebuffer. Android Studio or
  Simulator host-window crops include unrelated chrome and do not prove native device pixels.
- Native sheets and app-modal windows are manual evidence by default. Do not capture or interact with
  them; hand the exact checklist to the user. The narrow exception in
  [native-dialogs.md](native-dialogs.md) requires an explicit current user request.
- Prefer a focused artifact over an unfiltered log or full-session recording.
- Reference the smallest sufficient evidence set. Do not attach reasoning and
  execution text for an interaction already proven by its focused recording and
  settled screenshot/DOM state; reserve the two-text-artifact protocol for
  genuinely non-visual claims.
- Retain source frames while a derived GIF or video is awaiting review.

## Non-visual behavior

When terminal, Runtime, IPC, persistence, or security behavior cannot be proven
by pixels alone, attach two separate `text` artifacts on the check whenever that
check is included or re-verified in a round (do not ask a reviewer to join an
explanation from an older round with fresh execution output; unaffected checks
are omitted from follow-up rounds altogether):

1. a concise reasoning artifact containing the claim, setup, method, expected
   result, interpretation, and limitation;
2. an execution artifact containing the exact command or interaction, relevant
   raw observations, exit or status values, and their mapping to the expectation.

With an `lh` that provides `lh acceptance run evidence capture|import`, publish
the execution artifact as a `terminal` evidence bundle under `assets/` (see
[../surfaces/cli.md](../surfaces/cli.md#terminal-evidence)): its record carries
the exact command, cwd, exit status, and timing, so the reasoning artifact stays
the only place for interpretation. A `terminal` evidence entry satisfies a
required `text` or `terminal` item; a requirement with
`"provenance": "execution"` accepts only a `captured` or `imported` bundle.

For every mobile case, including `fail` and `blocked`, include the report-bound
`assets/<case-id>-mobile-device.json`; finalization checks its platform, app id, explicit device
identity, source commit, final lifecycle launch id, and `passed | failed | blocked` status against
the frozen case result. A `readonly_checkpoint` case carries its frozen checkpoint id instead of a
lifecycle launch id. Its `artifacts` array must bind every cited mobile screenshot or recording by
relative path, SHA-256, type, and matching Android or iOS Simulator framebuffer source. A case blocked
before launch records the selected target and unavailable build identity without claiming the app
ran. For the guarded
Android reply case, the generated APK-hash/device receipt plus state-isolation
and bounded-result receipts are the execution evidence; its generated PNG and MP4 are the visual and
temporal evidence. Do not add a raw Playwright trace or device log. These artifacts
support the real selected product surface; they do not create another surface or replace required
visual/temporal evidence.
