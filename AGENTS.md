# Caxri contributor guide

Caxri is an open-source project; its code, docs, GitHub surfaces, Actions output, and Releases are
public by default. Its license is source-available rather than OSI-approved; keep that legal
distinction explicit in licensing claims.

This file holds always-on standing orders. Task procedures, architecture contracts, and toolchain
recipes live in `.agents/skills/`: load the owning skill instead of restating it here.

## Product and development principles

Caxri is an Agent Development Environment (ADE). Judge features, surfaces, and contributor practice
against [ADR 0020](docs/adr/0020-agent-development-environment.md), and state the reason when
departing (e.g., a Source Control commit button contradicts "built for Agents to drive", while a
capability only Claude Code and Codex support may ship without waiting for Grok Build).

- **Product**: keep pace with Antigravity, Claude Code, and Codex first; one experience across
  Agents (a missing provider capability is a gap, not a blocker); out-of-the-box subscription
  automation that never interrupts the user; attention first (show only what a person still needs to
  see); built for Agents to drive, with no manual commit workflow (the PR merge button is the
  exception); Chat as the core mode, with Terminal possibly entering stable maintenance.
- **Development**: built entirely by coding Agents ([Operating model](#operating-model)); enough
  structured logs, metrics, and diagnostics for autonomous Agent investigation and optimization
  within the privacy invariants below; Server first (Desktop, CLI, and Mobile as Clients); no
  compatibility weight before the first compatibility release; fast, light, consistent, simple, and
  modern.

## Repository layout

| Path          | Purpose                                                                    |
| ------------- | -------------------------------------------------------------------------- |
| `apps/`       | Runnable Desktop, Server, CLI, and Mobile workspaces                       |
| `packages/`   | Importable Client, protocol, Extension API, skills, system, and pure utils |
| `extensions/` | Bundled native ESM extensions and packaging inputs                         |
| `e2e/`        | Playwright Electron workflows and shared desktop fixtures                  |
| `scripts/`    | Repo-wide CI, validation, benchmark, and runner tooling                    |
| `tools/`      | Vendored contributor tooling loaded by repo checks                         |
| `.agents/`    | Canonical contributor skills (`.claude/skills` is a compatibility symlink) |
| `skills/`     | Product skill embedded in and distributed with the Caxri CLI               |
| `build/`      | Tracked packaging inputs (icons, CLI launcher)                             |
| `docs/`       | Durable product, module, operator, and architecture-debt documentation     |
| `licenses/`   | Vendored third-party license texts                                         |

Gitignored local/generated roots (`out/`, `release.noindex/`, `logs/`, `test-results/`, `.records/`,
`competitors/`, `node_modules/`) are not source directories.

## Operating model

- Caxri is built exclusively by coding agents (Antigravity, Claude Code, Codex, Grok Build);
  optimize for autonomous discovery, execution, verification, and recovery.
- Estimate scope and cost in agent-native terms (ambiguity, architectural reach, ownership
  boundaries, validation, desktop/CI constraints, expected iterations), not manual time or LOC
  unless asked.
- When completed work reveals a concrete, demonstrated, broadly useful workflow improvement,
  extract or strengthen scripts, guards, tests, this file, or the owning skill when safe,
  reversible, authorized, and in scope. Raise for discussion only for real product choices, new
  authority, or material scope expansion. Do not invent process for unproven reuse. Before proposing
  or counting a tooling gap, check `origin/main`, the owning skill, ESLint rules, and scripts for
  an existing owner (cite it or drop; e.g., an ESLint rule's unit test is not an unregistered check).
- Repair an obvious, narrow defect in this file or a repository skill exposed by authorized work in
  the same change (no unrelated or remote mutation).
- Keep durable explanations of shipped behavior, core modules, protocols, ADRs, and operator
  knowledge in `docs/`. Ship them with core modules or large features and links from discovery entry
  points in the same change; do not defer to a post-delivery question. Complete omitted docs as
  follow-up; ask only for real product decisions or material scope expansion.
- [GLOSSARY.md](GLOSSARY.md) owns product vocabulary (avoid `_Avoid_` aliases).
  [docs/README.md](docs/README.md) indexes every doc by kind. Doc kinds, frontmatter, and retirement
  follow `write-docs`.
- Keep task-routed workflows and contracts in `.agents/skills/`, reusable automation beside its
  owning skill, and descriptions specific for routing. Invocation follows
  [.agents/invocation.md](.agents/invocation.md).
- For difficult, ambiguous, or costly decisions, consult another harness with
  `caxri agent delegate create --type second-opinion` (`caxri-cli` skill's "Ask another Agent").
  Keep it read-only unless authorized; treat its output as evidence while the primary agent
  adjudicates against current repository state.
- Judge routine product choices by practicality and extensibility. Caxri's security bar is a single
  user on their own machine (not multi-tenant); do not block useful features over theoretical risk.
  Escalate only schema design, large features needing design, destructive or credential steps,
  genuinely ambiguous requirements, and steps needing the user's hands.
- Treat concrete UI improvement feedback with a clear, bounded outcome as an implementation request
  and deliver unless analysis or discussion only was requested.
- For requests excluding new UI, classify each acceptance criterion separately: new behavior alone
  (keyboard handling in an existing input, sorting by latest message) stays in scope; exclude only
  criteria needing new UI elements or an unresolved product decision. Existing implementation does
  not prove compliance.
- Every progress or completion report for a multi-item request, prototype, or spec must give each
  item a status (done, in progress, not started, or dropped), so an unfinished item such as removing
  the Open Sessions tab bar never reads as done.
- A review request on current local work (direct review, `deep-review`, `--type review`) authorizes
  the primary agent to repair validated P0/P1 findings it introduced when unambiguous, local, and in
  scope. Keep delegated reviewers read-only. Stop when multiple product choices are reasonable, the
  fix expands scope, or it needs destructive/remote mutation. Honor explicit read-only requests.

## Current development status

- A single human maintainer runs parallel coding-agent sessions; expect sibling sessions changing
  the repository concurrently.
- Reuse the existing worktree and branch for the current delivery (follow-ups and corrections in the
  same conversation are one batch). A new delivery from the primary checkout creates its worktree
  via `switch-worktree` directly without confirmation. A session already owning a worktree needs an
  explicit request or question-tool confirmation before creating a second checkout. Never modify
  code directly on `main` or an unrelated task's branch unless requested.
- Before the first public compatibility release, proactive delivery applies: implementation or
  bug-fix work in a task worktree delegates the full `switch-worktree` loop (commit, push, PR, CI
  repair, merge, issue closeout, primary-checkout sync). Do not stop at green local checks to ask;
  only an explicit analysis-only, local-only, or no-merge instruction narrows scope.
- Keep one open PR and one current CI run per delivery batch; add later fixes to the existing branch
  and PR. Split only across repos/release boundaries, when the branch cannot safely own the change,
  or when requested; otherwise ask. Cancel an obsolete CI run before pushing a replacement.
- `main` requires the `guards` status check with no bypass, so raw `git push` to `main` always
  fails and every change goes through a PR. Doc-only diffs carry standing merge authorization (open
  PR, no separate worktree needed, merge once `guards` passes). Fast-merge eligibility is defined
  only in `pull-request`. `main` and remote branches can move at any moment.
- Treat commits you did not author (after branch switch, fetch, rebase, or merge) as authoritative
  by default: rebase or merge onto them and resolve conflicts in favor of the latest state without
  asking or discarding. Escalate only real design disagreements.

## Standing orders

- Do not push, close issues, merge PRs, or mutate remote state without authorization from the user
  or an active workflow. Refresh remote state after any authorized mutation before the final report.
- Default ordinary dependency ranges to `^`; keep exact or narrower pins only for documented
  constraints in `.agents/skills/project-architecture/references/stack-baseline.md`. The lockfile
  owns reproducible installation.
- Install or update local dependencies only with `ni`. `pnpm-lock.yaml` is the only lockfile: never
  run `bun install`, `npm install`, or `yarn`, commit a second lockfile, or hand-edit
  `pnpm-lock.yaml`. Direct `pnpm install --frozen-lockfile` is reserved for CI/frozen-install
  checks. Do not add `packageManager` or `devEngines.packageManager` (`mise.toml` and GitHub Actions
  own tool versions).
- Backticks and `$()` execute inside double-quoted shell strings; single-quote literal search
  patterns containing them or pass structured arguments.
- Never let a pipe hide a gating command's failure (`cmd | tail -5 && next` masks `cmd`'s exit
  status). Run the gate standalone or under `set -o pipefail` before dependent commands.
- Use English for UI strings, code, comments, docs, PRs, and commits. Use Simplified Chinese for
  GitHub issue titles, bodies, and comments (keeping code, identifiers, paths, and commands in
  English). Track contributor issues in GitHub (`gh issue`), never Linear.
- Write every tracked file, commit, issue, and CI artifact for a public audience. Never commit a
  private org, repo, ticket ID, tracker URL, internal host/path, real person, home path with a real
  account name, or credential (including fixtures, comments, and Chinese text). Verify upstreams
  resolve without authentication. Apply `oss-confidentiality`.
- Never write an em-dash (U+2014) in contributor prose (docs, skills, code comments); use `:`, `;`,
  `,`, `.`, or `()`. Product copy (UI strings, Agent prompts) is out of scope. Enforced by
  `bun run em-dash-check`.
- Record adopted external ideas, interactions, values, or formats in
  `.agents/skills/competitors/references/feature-references.md` in the same change (`competitors`);
  copied code, assets, or text also need `THIRD_PARTY_NOTICES.md`.
- Prefer JSDoc for non-obvious lifecycle or security behavior, and document why workarounds exist.
- Exemplar hygiene: when a shared implementation replaces local copies, migrate every call site in
  the same change; never leave two coexisting patterns.
- Reproduce a reported bug against the current build before changing code.
- Never use `git stash`: every worktree and sibling session shares one stash stack (an empty `push`
  plus `pop` applies another session's entry). Copy files aside and restore instead.
- After a patch adds new files alongside edits, verify each new path exists.
- If a tool shows an existing worktree as sparse or missing, verify from a persistent shell against
  its absolute path and Git worktree metadata and back up the diff before any repair; never
  recreate, remove, or reset from one tool view.
- Controlled provider/PTY debugging may launch one explicitly selected real Agent CLI only through
  `debug`'s fail-closed procedure; ordinary E2E, CI, and Acceptance must never discover or invoke a
  host provider.
- Ship new behavior with a test at the narrowest owning surface. Do not unit-test `.tsx` components.
  Stub native macOS dialogs unless explicitly verifying that dialog.
- Never import Node.js, Electron, or native APIs in Renderer code. Never bypass structured IPC with
  arbitrary shell commands. Use structured argv arrays for Git and PTY launches, never concatenated
  untrusted command strings.

## Dev instances

- Start Electron in this worktree with
  `bun run .agents/skills/switch-worktree/scripts/switch-worktree.ts dev` (agent sessions and
  parallel worktrees must use the wrapper for isolated profiles and leases; `bun run dev` is the
  first-clone equivalent). Manage worktrees with `switch-worktree`.
- Stop every dev instance, E2E run, or benchmark you started before reporting complete and verify it
  exited with `bun run .agents/skills/switch-worktree/scripts/switch-worktree.ts stop`.
- Never kill Caxri, Electron, or Playwright by name or bundle pattern (`pkill -f "Caxri.app"`,
  `pkill -f Electron`, `killall Caxri`, or variants): they hit `/Applications/Caxri.app`, sibling
  worktrees, and unrelated apps while missing `Caxri Dev` and its launcher. Kill a PID only after
  resolving it from this worktree's absolute path; confirm with `ps` and a CDP probe (`debug`).
- User-visible Renderer/UI changes are not done until visually verified in the running dev app over
  CDP; passing unit or e2e gates alone does not count (`debug`).
- User-visible mobile changes are not done until screens are captured on the disposable emulator and
  read as a first-time user: check labels/terminology against Desktop (never internal words like
  "panel"), duplicate entries, and offline, empty, and error states (`acceptance`, Android surface).
- Before verifying or disproving a Server change on a live instance, confirm Server Core and
  Extension Host start times postdate the change (`debug`).

## Product invariants

- Validate filesystem entry paths against the selected Session's authorized Project root. In the
  file explorer and editor, trust symlinks reached through that root (including outside targets)
  without another Project or confirmation prompt; keep the workspace entry path as document identity
  and preserve the link on save; never authorize arbitrary outside paths not reached through a
  workspace link. Git may access another linked repo only when covered by an explicitly added
  Project.
- A Project owns one local root; Sessions reference the Project by ID and cannot submit a root path.
- Project and Session deletion remove metadata only, never the Project folder or user files. Only
  opt-in exception: with `workbench.removeWorktreeOnArchive` on, archiving a Session may remove a
  Caxri-registered linked worktree after its PR merged or the user confirmed, and only after
  committing uncommitted changes to a kept branch.
- Diagnostic logs, artifacts, and reports must exclude source contents, Terminal output and
  snapshots, Agent transcripts, credentials, environment values, and secret-like settings.
- Logs must both explain a specific failure and measure behavior to reveal unreported problems: give
  outcomes a closed reason enum, per-lifetime aggregate, or duration, and record state transitions,
  not only states.
- Agent Chat is the primary Agent surface ([ADR 0015](docs/adr/0015-chat-primary-agent-surface.md),
  [ADR 0020](docs/adr/0020-agent-development-environment.md)): design new Agent features for Chat
  first (a feature may ship Chat-only). The PTY Terminal stays permanent (it may enter stable
  maintenance), and Chat work must not remove, hide, or regress its launch, input, resume, surface
  switch, suspension, or restore paths (e.g., Chat-only Fork is fine; a shared Agent menu breaking
  `claude --resume` in a PTY is a bug).
- Until the owner explicitly declares the first compatibility release (public repository visibility
  and development artifacts do not trigger it), optimize for the current architecture instead of
  preserving compatibility with previous local builds: do not add protocol adapters, legacy Host
  controls, dual-read/write paths, deprecation paths, contributor compatibility process, or
  migration UI; fail clearly and direct operators to reset or reinstall. Database schema migrations
  remain allowed so active working data evolves safely, without justifying other compatibility
  layers.
- Before a compatibility release, the owner may declare an explicit clean-install cutoff (never
  infer it or delete local data without authorization). Once the owner explicitly declares a
  compatibility release, backward compatibility becomes a product contract requiring a release
  policy, supported upgrade path, and validation against released versions.

## Skill routing

| Work                                                                                             | Load                   |
| ------------------------------------------------------------------------------------------------ | ---------------------- |
| Substantial new product feature; competing approaches                                            | `competitors`          |
| Shipped behavior (e.g. Project order); process, IPC, package, persistence, or toolchain contract | `project-architecture` |
| File placement, naming, splits, test location                                                    | `source-layout`        |
| Adding/editing a doc, ADR, or retiring a plan/spike                                              | `write-docs`           |
| React composition, hooks, shared helpers                                                         | `react`                |
| Renderer visual and interaction design                                                           | `DESIGN.md`            |
| React render-count audit over CDP with react-scan                                                | `react-rerender-audit` |
| Focused lint / type / test / knip; formatting                                                    | `quality-check`        |
| Vitest unit/integration regressions                                                              | `unit-testing`         |
| Playwright Electron workflows                                                                    | `e2e-testing`          |
| Product failures (UI, Terminal), CDP, owned process stop                                         | `debug`                |
| Public-content confidentiality review                                                            | `oss-confidentiality`  |
| Isolated worktrees and desktop lease                                                             | `switch-worktree`      |
| GitHub issues                                                                                    | `file-issue`           |
| Commits                                                                                          | `commit`               |
| Pull requests and CI watch                                                                       | `pull-request`         |
| Packaging, GitHub Release, local uninstall                                                       | `$release`             |
| Promotional images (README hero, release, social)                                                | `promo-images`         |
