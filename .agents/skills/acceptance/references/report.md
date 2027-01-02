# Caxri structured Acceptance rounds

Publish each Caxri verification attempt as an immutable structured report. The
acceptance root freezes one requirement shared by all rounds. Each report is an
immutable `round-<n>` child:

```text
<acceptance-root>/
├── requirement.txt
└── round-<n>/
    ├── result.json
    ├── proposal.md
    ├── report.md
    └── assets/
```

`result.json` is the rendered report and source of truth. `report.md` starts with
a visible Chinese “no additional notes” statement; replace it with concise round
notes, follow-ups, or limitations when needed, and do not duplicate the case
table there.

`proposal.md` is this round's own note to the reviewer: what the round delivers
and where you want their eyes, the way a person writes a pull request
description: a few sentences, in Simplified Chinese. `ingest` posts it into the
acceptance's discussion as a message on this round, so it is the first thing a
reviewer reads and they can answer it in place. It is NOT the verification
write-up: do not restate the checks or the verdict, those are `result.json` and
`report.md`. The first round says what the delivery is; later ones say what
changed since the feedback. `finalize` refuses the scaffolded placeholder, so
every published round carries a real note.

## Contents

- [Language contract](#language-contract)
- [Initialize from the frozen plan](#initialize-from-the-frozen-plan)
- [Record observations](#record-observations)
- [Closed vocabularies](#closed-vocabularies)
- [Structured visualizations](#structured-visualizations)
- [Finalize before publication](#finalize-before-publication)
- [Publish immutable history](#publish-immutable-history)
- [Render locally when not signed in](#render-locally-when-not-signed-in)
- [Before and after evidence](#before-and-after-evidence)
- [Video chapters](#video-chapters)

## Language contract

Write human-facing Acceptance content in Simplified Chinese. This includes the
immutable requirement, report title and entry, plan title/category/method/
expected behavior, case name/category/observation, summary conclusion, evidence
descriptions, comparison labels, video chapter labels and notes, visualization titles, and the `report.md` and
`proposal.md` prose. Keep stable ids, enum values, code identifiers, branches,
commits, commands, and artifact paths in English.

## Initialize from the frozen plan

Before executing a product surface, freeze a `plan.json` array. Each item
contains:

```json
[
  {
    "id": "issue-42-terminal-layout",
    "title": "终端内容填满工作区",
    "category": "终端布局",
    "verifier": "agent",
    "method": "启动隔离的 Caxri 并检查稳定后的终端布局",
    "expected": "终端视口周围不出现应用背景色条",
    "requiredEvidence": ["screenshot", "dom_snapshot"],
    "fixturePreflight": "terminal",
    "agentFixture": "agent-features-v1",
    "stateIsolation": { "mode": "isolated" },
    "surface": "desktop"
  }
]
```

Use stable ids tied to the owning GitHub issue. A planned item with no matching
case remains visibly unexecuted; never delete it to make coverage look complete.
**A visual item's `method` states its fixture data**: the item counts, title
lengths, and state mix the screenshot will show, matching what real users see
(for example, several groups with several items each including long titles, or a
populated settings view rather than an empty state). An empty or single-item
fixture is allowed only when that state is itself the criterion, and `method`
says so. **Each item follows the user's operation chain to its last screen**:
`method` reads as user action -> screen it opens -> next action, and `expected`
is the result on that final screen. When a step opens a dialog, drawer, or
preview that offers a further action, the item continues through it rather than
stopping where the container opens. Record each item's **expectation basis**
(a code location `path:line`, a design, or current behavior) in the
requirement-to-case mapping ([acceptance-checker.md](acceptance-checker.md#shared-contract)).
Every round's review notes also record the non-sensitive test data identifiers
later rounds reuse (fixture ids, seeded records, and seeding commands; never
passwords, tokens, or credentials) so a follow-up round reuses them instead of
recreating them, and before recapturing a visual case in a follow-up round the
primary writes its fixture data into that round's review notes and seeds to it.
Use `surface: "desktop"` for macOS Electron and `surface: "mobile"` for Android or iOS. The
scaffold defaults an omitted surface to `desktop`, copies each planned surface into its case
placeholder, and derives the top-level `surfaces[]` list. Finalization rejects a case whose surface
drifts from the frozen plan.

Every mobile plan item also freezes its exact target:

```json
{
  "mobileDevice": {
    "appId": "com.caxri.mobile",
    "deviceId": "emulator-5554",
    "platform": "android"
  },
  "surface": "mobile"
}
```

Its case evidence must include `assets/<case-id>-mobile-device.json`. Finalization parses that
receipt and rejects a different platform, app id, device id, report commit, or final lifecycle
launch. For `readonly_checkpoint`, it instead requires the frozen checkpoint id and no lifecycle
receipt. When `assets/<case-id>-result.json` is cited, finalization binds it to the same commit and
isolation identity. A mobile plan may freeze media provenance, for example
`{"type":"screenshot","source":"android-framebuffer"}` and
`{"type":"screenshot","source":"isolated-desktop-renderer"}`. A source-qualified requirement
needs a cited media entry with the same `source`, so a Desktop image cannot satisfy an Android
image requirement. Every cited Android or iOS screenshot or recording must have one matching device
receipt entry:

```json
{
  "path": "assets/MOB-ACC-02-android.png",
  "sha256": "<64 lowercase hex characters>",
  "source": "android-framebuffer",
  "type": "screenshot"
}
```

The device artifact list must match the cited device media exactly. Finalization recomputes each
hash, requires framebuffer provenance to match the frozen platform, and accepts mobile screenshots
only as PNG framebuffer bytes. When the case also cites isolated Desktop media, include
`assets/<case-id>-desktop-capture.json` and tag each Desktop media evidence entry with
`"source":"isolated-desktop-renderer"`. That receipt must bind the same case, report commit,
launch id, mobile device serial, removed Desktop profile, process start identity, CDP target, and
selected Session identity. It lists exactly the `before` and `after` PNGs, plus an optional
full-duration `assets/MOB-E2E-01-desktop.mp4` for `MOB-E2E-01`. Each listed media path and hash is
verified separately; the Desktop files cannot enter the device artifact list. The optional Desktop
video may be visually static because it proves a stable selection. Only a verified Desktop capture
receipt grants that exception; duration and frame-count checks still run, and the probed duration
must match the receipt within 750 ms. Its recording receipt also binds the exact start/end interval,
2 Hz encoded sample count, at least two live Renderer samples, and a maximum 1500 ms gap between
live captures. `MOB-E2E-01` may carry an Android framebuffer recording up to 180 seconds only when
that canonical video is in its verified device receipt. The usual 120-second limit remains for
other videos, and the Android journey still needs enough distinct frames to show real interaction.

Create the round scaffold only after the plan is frozen:
Read the full commit from `git rev-parse HEAD` in the report's worktree immediately before `init`;
never transcribe or infer it from a short hash. Read back `result.json.commit` and compare it with
`git rev-parse HEAD` before executing a case. Correct an unpublished, unexecuted scaffold before
the guarded runner starts if they differ.

```bash
bun run .agents/skills/acceptance/scripts/report.ts init \
  --dir "$REPORT_DIR" \
  --plan "$PLAN_PATH" \
  --title "$TITLE" \
  --entry "$ENTRY" \
  --requirement "$REQUIREMENT" \
  --branch "$BRANCH" \
  --commit "$COMMIT" \
  --pull-request "$PR_NUMBER"
```

The command refuses to overwrite an existing round. It creates `result.json`, a
Chinese default `report.md`, a `proposal.md` placeholder, `assets/`, and one
visible `TODO` case placeholder per plan item. The round must be inside this
repository's `.records/` directory and its name must match
`round-<positive integer>`. The first round writes the shared `requirement.txt`;
later rounds and finalization must match it exactly.

If a non-product repair changes the exact delivery head before the round is
finalized or published, rebind the generated scaffold through the structured
command instead of projecting or patching `result.json` manually:

```bash
bun run .agents/skills/acceptance/scripts/report.ts rebind-head \
  --dir "$REPORT_DIR" \
  --from-commit "$OLD_HEAD" \
  --commit "$NEW_HEAD" \
  --entry "$ENTRY" \
  --reason "$REBIND_REASON"
```

The command atomically checks the expected old head, updates `commit`, `entry`,
and `createdAt`, and appends an audit record.

An already-finalized round may still follow the head, because finalization is a
local recompute and only the LobeHub ingest is irreversible. That path needs
`--allow-finalized`, and the command then resolves both revisions with
`git rev-parse` and reads the real `<old>..<new>` diff with rename detection
off, refusing unless every changed path is under `.agents/`. It drops the
round's `summary`, so the round cannot be published before you re-run
`finalize`. A free-text `--reason` never substitutes for that check.

Publication is recorded remotely, not in `result.json`, so this command
cannot detect it; `--allow-finalized` is you stating the round is unpublished.
Never rebind a published immutable round, and a product-affecting repair always
requires a fresh round with fresh product-surface evidence.

## Record observations

Replace each generated `cases[]` placeholder with the observed result:

```json
{
  "id": "issue-42-terminal-layout",
  "name": "终端内容填满工作区",
  "category": "终端布局",
  "surface": "desktop",
  "status": "pass",
  "observation": "终端与工作区使用对比色后，没有观察到未覆盖的背景色条",
  "evidence": [
    {
      "path": "assets/terminal-layout.png",
      "description": "切换到首个 Session 后的终端截图，视口四周没有露出应用背景色条。"
    },
    {
      "path": "assets/terminal-layout-dom.html",
      "description": "同一时刻的终端 DOM 快照，用于核对视口尺寸与容器边界。"
    }
  ]
}
```

Every evidence entry is an object with `path` and a non-empty, reviewer-facing
`description`. Describe the file's contents and why it matters for this check:
a filename, path, id, or a generic word like “证据” is not sufficient, and the
bare-path form is rejected rather than falling back to the filename. Describe
each artifact separately instead of repeating the check title for every file.

`status` is `pass`, `fail`, or `blocked`. A blocked case is not a pass. Every
status needs evidence, and every artifact path is relative to the round directory.
For isolated and restart cases, include the adapter-generated
`assets/<case-id>-state-isolation.json`; finalization requires completed cleanup and, for restart,
one exact profile identity across launches. A plan with `fixturePreflight: terminal` must also
include the ready `assets/<case-id>-fixture-preflight.json` receipt, bound to the report commit and
final launch id.

`blocked` is the status for a case whose planned observation could not be made, so finalization
asks it for what it does have rather than for what it could not produce. It does not have to
satisfy the plan's `requiredEvidence` medium, and it may omit the launch, fixture preflight, Agent
fixture, and mobile device receipts when the case was blocked before that step ever ran. The moment
one of those receipts exists on disk the case did execute, so it must declare that receipt and pass
the full check; `pass` and `fail` are unchanged and still owe every planned medium and receipt.
Without this, one honest blocked case would make the whole round impossible to finalize and
publish.

A blocked case still owes at least one real evidence file that supports its observation: the
covering focused test's result, a log excerpt, the extracted copy. The launch, fixture preflight,
and Agent fixture receipts do not count: they record that the adapter's own machinery ran, not what
the product did. The mobile device receipt does count, because it carries the target's `outcome`.

For a mobile action that succeeded on the selected device but missed a specific observation frozen
in the plan, set the formal case to `"status": "blocked"` and add
`"blockedReason": "plan-evidence-gap"`. Describe the missing observation concretely and cite a
supporting artifact beyond adapter and device receipts. The device receipt must exist and retain
`"status": "passed"`; the formal round remains `partial`. This exception does not relax the
frozen case, device, commit, launch, cleanup, or media provenance and hash checks. Without this
reason, a blocked case still requires a blocked device receipt when the device was reached.

When an execution fails before its planned media can be bound, use `"status": "blocked"` with
`"blockedReason": "execution-failed-before-evidence"` only for a mobile case. Keep the device
receipt's real `"status": "failed"`, cite it and one case-prefixed, sanitized `.txt` diagnostic
summary, and state the observed interruption and missing proof concretely. The device receipt must
have zero artifacts; the case cannot cite any screenshot, video, Desktop capture receipt, or mobile
result receipt. Orphan files on disk are not evidence. The frozen case, device, commit, launch, and
cleanup checks still apply, and the round is `partial` until a later round proves the outcome.

A plan may declare `agentFixture: "agent-features-v1"` for fake Claude Code or Codex processes,
`agentFixture: "agent-delegation-v1"` for visible Claude/Codex/Grok task delegation with a synthetic caller,
`agentFixture: "agent-chat-v1"` for Claude Code and Codex Agent Chat backed by the protocol fakes,
or `agentFixture: "grok-build-v1"` for fake Grok Build. Launch with the matching `--agent-fixture` value and include
`assets/<case-id>-agent-fixture.json` in the case evidence. Finalization requires the receipt to
match the frozen id and every fixture launch to have completed owned-profile cleanup.

Two Main fixtures are armed only by the launched case's own declaration, never by a Main-side case
list. Declare `themeImportFixture: true` for a desktop case that clicks **Import Theme** so the
file choice comes from the per-profile command file; `init` fails, naming the case id, when a
desktop item's id, title, method, or expected text mentions theme import or a theme file without
the declaration. `false` records that the case deliberately does not use the fixture; only such a
case, launched with the native-dialog authorization marker, may reach the real open panel. Declare
`updateFixture: "available"` for a desktop case that must show the update notification or dialog;
Main swaps GitHub discovery for one fixed release and keeps download and install disabled. Both
declarations are desktop-only, and the launcher re-validates them before any lifecycle receipt is
written.

An isolated case may retry after a ready launch when setup, fixture preflight, or evidence capture
fails. Stop and fully clean the previous launch first, then start again with a fresh isolated
profile. The lifecycle receipt preserves every attempt; finalization accepts the history only when
at least one launch became ready and every attempt completed cleanup.

A launch the launcher could not complete itself is closed by `stop-electron.ts` with a
`forcedCompletion` record naming the source and reason. A launch the launcher completed while a
detached Server generation still held the profile records `cleanupCompleted: false` honestly; once
`stop-electron.ts` removes that profile it records `cleanupCompleted: true` with a `deferredCleanup`
marker (and the same marker on the case's Agent fixture receipt), so finalization accepts the case. If a launch is still pending after the instance is gone,
close it with an explicit reason instead of editing the file:

```bash
bun run .agents/skills/acceptance/scripts/report.ts repair-lifecycle \
  --dir .records/acceptance/<report>/round-1 --case-id <case-id> --reason "<why the launcher never completed>"
```

For an isolated case the repair verifies the profile directory is already gone before it records
cleanup; a restart launch is closed without claiming cleanup of its shared profile.
It also closes an isolated launch that completed with `cleanupCompleted: false`, marking it
`deferredCleanup` once the profile is verified gone; an Android profile is verified by clearing the
app on its emulator.

## Closed vocabularies

The pipeline acts on these values; they are not labels.

| field                           | values                                                                                                                           | what it does                                                                                                                                                                                                    |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `verifier`                      | `program` / `agent` / `llm` (default `agent`)                                                                                    | How the verdict is reached. A command-asserted check is `program`; calling it `agent` hides what actually judged it.                                                                                            |
| `requiredEvidence`              | `screenshot` / `gif` / `video` / `text` / `markdown` / `dom_snapshot` / `terminal`; object form adds `"provenance": "execution"` | The artifact this check **must** produce. Finalization fails a `pass`/`fail` case whose required medium is missing, and with `"provenance": "execution"` requires a `captured` or `imported` `terminal` bundle. |
| `surfaces` / per-case `surface` | `desktop` / `cli` / `mobile`                                                                                                     | The product surface a check ran **on**. A test kind (`unit`, `e2e`) or runtime mode is not a surface.                                                                                                           |

`category` names the user-facing requirement area (e.g. `终端布局`, `配对恢复`):
never a technical surface. `method` / `expected` stay free Chinese prose; they
render under the check next to the outcome.

### What is not an acceptance check

The repo's own gates (Vitest, Playwright E2E, coverage, `type-check`, lint,
format, a clean build, "CI passes") are never `plan[]` / `cases[]` items, under
any phrasing; they are one line in `report.md`. Treat a plan containing one as
invalid and rewrite it before initializing a round; never depend on downstream
publication behavior to correct the plan. Full rule: [SKILL.md](../SKILL.md).

## Structured visualizations

For metrics, time series, render-count or benchmark comparisons, distributions,
matrices, and tables, use native Acceptance visualizations instead of generating
a PNG: put review-sized values in `cases[].datasets`, declare the view in
`cases[].visualizations`, and retain the raw CSV/JSON, benchmark output, trace,
or profile in `evidence`. Native renderers preserve machine-readable values,
accessibility, theme adaptation, and consistent comparison semantics. Generate a
static chart only when no supported renderer can represent the result, and
explain that limitation in the case observation.

```json
{
  "id": "issue-51-session-switch-renders",
  "datasets": [
    {
      "id": "render-counts",
      "fields": [
        { "key": "metric", "type": "string" },
        { "key": "before", "type": "number" },
        { "key": "after", "type": "number" }
      ],
      "rows": [{ "metric": "会话切换渲染次数", "before": 11, "after": 2 }]
    }
  ],
  "visualizations": [
    {
      "id": "render-comparison",
      "type": "metric-comparison",
      "version": 1,
      "dataset": "render-counts",
      "title": "会话切换前后的渲染次数",
      "encoding": { "label": "metric", "before": "before", "after": "after" }
    }
  ]
}
```

Supported version-1 renderers and their encodings:

| Renderer            | Required encoding                                              | Optional encoding                                                                         |
| ------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `metric-comparison` | `label`, `before`, `after`                                     | `beforeSamples`, `afterSamples`, `direction`, `statistic`, `target`, `unit`               |
| `line-chart`        | `x`, non-empty `series[]`; each series requires `field`        | series `label`, series `style` (`muted` \| `primary` \| `accent`), `xLabel`, `yLabel`     |
| `bar-chart`         | `category`, non-empty `series[]`; each series requires `field` | series `label`, `valueLabel`                                                              |
| `scatter-plot`      | `x`, `y`                                                       | `color`, `label`, `xLabel`, `yLabel`                                                      |
| `heatmap`           | `x`, `y`, `value`                                              | none                                                                                      |
| `table`             | none; `encoding` itself may be omitted                         | non-empty `columns[]`; `highlights[]` entries require `field` and `mode` (`min` \| `max`) |

Dataset field `type` is one of `boolean`, `category`, `number`, `string`, or
`temporal`; field keys and dataset/view ids must be unique, rows may contain only
declared keys with string, number, boolean, or null values, and one case's
combined inline rows are limited to 10,000. Every encoding key that names a field
must reference a field that dataset declared; `xLabel`, `yLabel`, `valueLabel`,
`unit`, `statistic`, and `direction` are free prose, not field names.
Finalization checks all of this locally so malformed visualization data cannot
reach publication or degrade the evidence attached to an otherwise valid
round.

## Finalize before publication

After every placeholder has an observed `pass`, `fail`, or `blocked` result,
finalize the report locally:

```bash
bun run .agents/skills/acceptance/scripts/report.ts finalize \
  --dir "$REPORT_DIR" \
  --requirement "$REQUIREMENT"
```

The finalizer requires case ids and order to match the frozen plan, verifies
that referenced files exist under `assets/`, checks every declared evidence
medium and its reviewer-facing description, validates any declared datasets and
visualizations, refuses the scaffolded `proposal.md` placeholder, validates
Simplified Chinese report prose, and writes `summary` from the case statuses.
Pass `--conclusion` only when the generic Chinese conclusion is not precise
enough. It never writes observations or changes case verdicts.

Evidence type follows Caxri's publication schema. Supported required types are
`screenshot`, `gif`, `video`, `text`, `markdown`, `dom_snapshot`, and `terminal`.
In particular, save a required DOM snapshot with `.html` or `.htm`, Markdown
with `.md` or `.markdown`, text or transcript-like output with `.txt`, and a
`terminal` command run as a bundle directory under `assets/` created by
`lh acceptance run evidence capture|import` (which also satisfies a required
`text` item; `{ "type": "terminal", "provenance": "execution" }` accepts only a
`captured` or `imported` bundle). The schema does not define a `transcript`
evidence type.

## Publish immutable history

Validate the round, including the account's enforced report language, without publishing:

```bash
lh acceptance run ingest "${REPORT_DIR%/}" --dry-run --json
```

Create the standalone Acceptance with the first round:

```bash
ROUND_DIR="${REPORT_DIR%/}"
REQUIREMENT_PATH="$(dirname "$ROUND_DIR")/requirement.txt"
if [ ! -s "$REQUIREMENT_PATH" ]; then
  echo "Frozen Acceptance requirement is missing: $REQUIREMENT_PATH" >&2
  false
else
  FROZEN_REQUIREMENT="$(cat "$REQUIREMENT_PATH")"
  lh acceptance run ingest "$ROUND_DIR" \
    --source agent-testing \
    --requirement "$FROZEN_REQUIREMENT" \
    --json
fi
```

`--requirement` records the durable goal of the whole acceptance on the first
ingest only; it is immutable afterwards. `--source agent-testing` is already the
default and stays explicit here so later readback can match it. Do not pass
`--subject`: Caxri rounds are standalone, and a subject is only for a Task,
Topic, or Document the caller explicitly named. The command uploads cases,
evidence, `report.md`, and `proposal.md`, and returns `roundUrl` for this
round's view (`?r=<n>`, or `null` when no round index is available) and
`acceptanceUrl` for the stable "All rounds" acceptance page. In the final chat
reply, copy `roundUrl` verbatim as the single handoff link (falling back to
`acceptanceUrl` only when `roundUrl` is `null` or omitted, and normalizing a
LobeHub Cloud subdomain to `https://lobehub.com`); do not print both URLs. Keep
the roundless `acceptanceUrl` for whole-acceptance entry points such as a PR
body.

Preserve the returned Acceptance id and URL. Append every repair as a new round:

```bash
lh acceptance run ingest "$REPORT_DIR" \
  --source agent-testing \
  --acceptance "$ACCEPTANCE_ID" \
  --json
```

Never overwrite or delete a published round. If a round was accidentally created as a separate
standalone Acceptance, leave it in place and publish the corrected round into the intended id.

Before a repair, read only the decision fields needed for routing, then fetch
actionable feedback. Avoid loading the full aggregate into chat context because
it can contain unrelated identities and signed artifact URLs:

```bash
lh acceptance view "$ACCEPTANCE_ID" --json |
  jq '{status: .acceptance.status, userDecision: .rounds[-1].run.userDecision}'
lh acceptance feedback "$ACCEPTANCE_ID" --actionable --json
```

- Never overwrite a prior round or hide a failed attempt.
- Reuse rejected or affected stable ids. A semantic replacement declares its complete
  `supersedes` lineage.
- **Follow-up rounds contain only this round's delta:** put only checks added or
  re-verified in this round into both `plan[]` and `cases[]`; omit unaffected
  checks regardless of `userReview` state so the acceptance page preserves their
  earlier-round evidence and provenance automatically, and never copy
  prior-round artifacts into `assets/` as fresh outcomes (only an unchanged
  `before` baseline paired with fresh `after` evidence may be reused for a
  re-verified check).
- In the final chat handoff, print the single `roundUrl` (`?r=<n>`, falling back
  to `acceptanceUrl` only when `roundUrl` is `null` or omitted), never local
  report paths or internal run-page URLs; keep the roundless `acceptanceUrl` for
  whole-acceptance entry points such as a PR body.

## Render locally when not signed in

When `lh acceptance preflight --json` reports `mode: "local"` (this machine never
signed in to LobeHub), or the user asks to keep the report local, the round is
identical (same frozen plan, capture, `finalize`, `proposal.md`, and checker)
but it is rendered instead of ingested, and nothing is uploaded:

```bash
ROUND_DIR="${REPORT_DIR%/}"
lh acceptance run validate "$ROUND_DIR" --json
lh acceptance run render "$ROUND_DIR" \
  --requirement "$(cat "$(dirname "$ROUND_DIR")/requirement.txt")" \
  --json
```

`validate` replaces the ingest dry run. The render writes `acceptance.json` and
`report.html` into the acceptance root, beside `requirement.txt`, built from every
round of that root with the same check screening, evidence coverage, and round
history as ingest; `publicationStatus: partial` means the same as a partial
ingest. Never edit `acceptance.json`, `reviews.json`, or `report.html` by hand:
the CLI owns them, and a render rewrites the page. A later round joins the
history by being written into the same acceptance root.

The reader reviews in the page itself and clicks **Save reviews** to download
their decisions. `lh acceptance feedback <acceptance-root> --json` and
`lh acceptance view <acceptance-root> --json` pick up the newest download, file it
as `reviews.json`, and answer in the same shape as a published acceptance
(`--reviews <file>` names the download explicitly). Comments, mentions,
approvals, and shared links do not exist locally.

When others must review, the user signs in with `lh login`, and the existing
rounds are published in order with
`lh acceptance publish <acceptance-root> --json`, which returns the
`acceptanceUrl`. Later rounds then use the normal `ingest --acceptance` path with
the id recorded in `acceptance.json`. Never re-run cases just to share them.

## Before and after evidence

For the same view in two states, use a comparison pair with a shared id:

```json
[
  {
    "path": "assets/before.png",
    "description": "修复前的终端视口，右侧和底部各露出一条应用背景色。",
    "comparison": {
      "id": "terminal-layout",
      "role": "before",
      "layout": "horizontal",
      "label": "修复前：残留 12px 背景色条"
    }
  },
  {
    "path": "assets/after.png",
    "description": "同一 Session 修复后的终端视口，四周没有残留背景色条。",
    "comparison": {
      "id": "terminal-layout",
      "role": "after",
      "layout": "horizontal",
      "label": "修复后：无背景色条"
    }
  }
]
```

Use `horizontal` for normal full-window comparisons and `vertical` only when
preserving the width of a shallow region matters.

A comparison pair means the same view, reached by the same operation and held
in the same state, on the pre-change code (`before`) and the delivered code
(`after`). Two states of one build, such as loading versus loaded or empty
versus filled, are ordinary evidence, not a pair; a skeleton change pairs the
old skeleton with the new one. Sequential interaction steps are ordinary ordered
evidence, not a comparison pair. Capture the `before` half from a build of the
merge base (for example a separate worktree at `origin/main`) and prove it runs
the old code by reading the changed value, not by trusting the checkout. In a
follow-up round, a re-verified check may reuse an unchanged `before` baseline
image from an earlier round paired with freshly captured `after` evidence; never
reuse an earlier round's `after` or standalone evidence to re-publish an
unaffected check.

A mobile case cannot carry that pair in one round: finalization binds every
cited Android or iOS screenshot to the round's own device receipt and frozen
commit. Capture the baseline as its own earlier round of the same case instead,
frozen at a commit that adds only the case and its fixtures (the product code
still equals the merge base), and run the delivered commit as the next round.
The baseline round records the old UI honestly, usually as `fail`, and each
round's `report.md` names the other. A `fail` case needs a `failed` device
receipt, and the runner writes `failed` only when the scenario throws: capture
the baseline screenshots first, then throw on the missing behavior. Every
`captureScenarioFrame` call (`e2e/support/mobile-scenario-capture.ts`) rewrites
the artifact manifest, and the runner binds it into the receipt either way, so
those screenshots stay citable in the failed round. For example, `MOB-CHAT-BARE-LINK-01` ran
on its test-only commit, showed the reply URL as plain text, then passed on the
fix in round 2.

## Video chapters

A `video` evidence entry takes `chapters`: `step` (an action, with `label`),
`check` (a claim true of that frame, with `note`), and `flag` (an anomaly you
noticed and disclose, with `note`), each at `t` seconds. The page puts them on
the player's timeline and captions each claim over its frame:

```json
{
  "path": "assets/session-switch.mp4",
  "description": "连续切换三个 Session 的录屏，用于检查终端视口是否始终铺满工作区。",
  "chapters": [
    { "kind": "step", "t": 6, "label": "第 3 次切换" },
    { "kind": "check", "t": 7.9, "note": "第 3 次切换后这一帧终端视口铺满工作区" }
  ]
}
```

Derive `t` from logged marks, never from memory, and disclose every anomaly as a
`flag`: [video-chapters.md](./video-chapters.md).
