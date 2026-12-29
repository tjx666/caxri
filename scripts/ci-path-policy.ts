/**
 * Path rules shared by the retry policy and the affected pull-request path: which files are CI infrastructure that a
 * focused run must never trust, which changes an import graph cannot bound, and which E2E specs an affected run
 * selects.
 */

const protectedPathPatterns = [
    /^\.github\/workflows\//,
    /^\.github\/actions\//,
    /^\.bun-version$/,
    /^package\.json$/,
    /^(?:mise\.toml|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/,
    /^(?:electron\.vite|eslint|knip|playwright|tsconfig|vite|vitest)(?:\.[^/]+)?$/,
    /^scripts\/(?:doctor-changed|native-spike)\.ts$/,
    /^scripts\/(?:ci-bundle-budget|ci-checks-diff-base|ci-checks-worktree|ci-child-environment|ci-concurrent-validation|ci-concurrent-validation-report|ci-execution-plan|ci-green-reuse|ci-metrics|ci-path-policy|ci-platform-checks|ci-platform-gates|ci-retry-policy|ci-size-comment|ci-size-report|prepare-gitleaks|prepare-public-e2e-receipts|report-e2e-manifest|run-ci-focused-checks|run-ci-parity|run-ci-unit-tests)\.ts$/,
    /^scripts\/performance-baseline[^/]*\.(?:json|ts)$/,
    // Every `run-e2e-*` runner and everything under `scripts/fixtures/` participates in E2E job
    // steps (census fixture included), so protect them by prefix instead of enumerating each file
    // and re-creating the omission that let census infrastructure bypass full validation.
    /^scripts\/run-e2e-[^/]+\.ts$/,
    /^scripts\/fixtures\//,
    /^scripts\/reporters\//,
    /^e2e\/support\//,
    /^e2e\/editor\.performance\.e2e\.ts$/,
    /^e2e\/failure-isolation\.e2e\.ts$/,
    /^e2e\/mobile-acceptance-scenarios\.e2e\.ts$/,
    /^e2e\/mobile-pairing-desktop-acceptance\.e2e\.ts$/,
    /^e2e\/real-agent-smoke\.e2e\.ts$/,
    /^e2e\/renderer\.performance\.e2e\.ts$/,
    /^e2e\/startup\.performance\.e2e\.ts$/,
    /^\.agents\/skills\/(?:quality-check|switch-worktree)\//,
    /^\.agents\/skills\/e2e-testing\//,
    /^\.agents\/skills\/(?:build|release)\//,
    /^build\//,
    /^RELEASING\.md$/,
];

export function isProtectedRetryPath(path: string): boolean {
    return protectedPathPatterns.some((pattern) => pattern.test(path));
}

/**
 * Paths whose change can plausibly move startup, Renderer interaction, or Server request latency. The performance
 * baseline gate (`scripts/performance-baseline-gate.ts`) only compares against `scripts/performance-baseline.json` when
 * a pull request's changed files intersect this set, so an unrelated change (docs, an extension, a CLI-only fix) never
 * pays for a comparison that cannot regress what the baseline measures. This is deliberately broader than the
 * baseline's current single measured scenario (Renderer `session.switch`): the owning process for each performance E2E
 * spec, kept ready for `startup.performance.e2e.ts`, `editor.performance.e2e.ts`, and
 * `agent-chat-switch.performance.e2e.ts` once they gain their own committed baselines.
 */
const performanceRelevantPathPatterns = [
    /^apps\/desktop\/src\/(?:main|preload|renderer)\//,
    /^apps\/server\/src\//,
    /^packages\/client\/src\//,
    /^packages\/protocol\/src\//,
    /^packages\/system\/src\//,
    /^e2e\/(?:agent-chat-switch|editor|renderer|startup)\.performance\.e2e\.ts$/,
    /^scripts\/performance-baseline[^/]*\.(?:json|ts)$/,
];

export function isPerformanceRelevantPath(path: string): boolean {
    return performanceRelevantPathPatterns.some((pattern) => pattern.test(path));
}

export const ordinaryE2ESpecPattern = /^e2e\/[a-z0-9][a-z0-9-]*\.e2e\.ts$/u;

/**
 * Source roots that are architecturally disjoint from every suite in `macosNativeTestFiles` (`vitest.config.ts`).
 * `caxri/architecture-boundaries` forbids cross-application imports and forbids Server from importing
 * `@caxri/markdown`, and `scripts/__tests__/vitest-config-contract.test.ts` verifies that no `macos-native` suite lives
 * in or references these trees.
 */
export const NON_MACOS_NATIVE_SOURCE_PREFIXES = [
    'apps/desktop/src/renderer/',
    'apps/desktop/src/preload/',
    'apps/mobile/',
    'apps/cli/',
    'apps/relay/',
    'extensions/',
    'packages/markdown/',
] as const;

const NON_CHAT_SWITCH_PERFORMANCE_PREFIXES = [
    'apps/mobile/',
    'packages/mobile-transport/',
    'apps/cli/',
    'packages/agent-skills/',
    'apps/relay/',
    'extensions/',
    'packages/extension-api/',
    'skills/',
    '.agents/',
    '.claude/',
    '.codex/',
    '.githooks/',
    'docs/',
] as const;

const NON_CHAT_SWITCH_PERFORMANCE_EXACT_PATHS = new Set([
    '.gitignore',
    '.gitleaks.toml',
    '.markdownlint-cli2.jsonc',
    '.oxlintrc.json',
    'AGENTS.md',
    'CLAUDE.md',
    'DESIGN.md',
    'GLOSSARY.md',
    'README.md',
    'RELEASING.md',
    'THIRD_PARTY_NOTICES.md',
    'components.json',
    'doctor.config.jsonc',
    'eslint.config.ts',
    'knip.json',
]);

/**
 * Fails closed: returns `false` only when `path` is provably outside the Desktop/Server Agent Chat switch runtime
 * (another app, a bundled extension, contributor harness/docs/lint configuration, or a non-performance test). Shared
 * packages, Desktop Main/Preload/Renderer/Shared sources, Server sources, lockfiles, bundlers, and unknown paths stay
 * `true` so uncertain changes still collect a benchmark receipt.
 */
export function isChatSwitchPerformancePath(path: string): boolean {
    if (path.endsWith('.md') || NON_CHAT_SWITCH_PERFORMANCE_EXACT_PATHS.has(path)) return false;
    if (NON_CHAT_SWITCH_PERFORMANCE_PREFIXES.some((prefix) => path.startsWith(prefix))) {
        return false;
    }
    if (ordinaryE2ESpecPattern.test(path) && !isProtectedRetryPath(path)) return false;
    if (path.includes('/__tests__/') || /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(path)) {
        return false;
    }
    return true;
}

/**
 * Workspace manifests, compiler/test configuration, and dependency patches change how every module resolves or runs,
 * which `vitest related` cannot see through the import graph. Together with the retry-protected infrastructure paths
 * they keep a ready pull request on the full suite.
 */
const fullValidationPathPatterns = [
    /(?:^|\/)package\.json$/u,
    /(?:^|\/)tsconfig[^/]*\.json$/u,
    /(?:^|\/)(?:vite|vitest|electron\.vite|playwright)\.config\.[^/]+$/u,
    /^patches\//u,
];

export function isFullValidationPath(path: string): boolean {
    return (
        isProtectedRetryPath(path) ||
        fullValidationPathPatterns.some((pattern) => pattern.test(path))
    );
}

/**
 * Reads the optional `CI-E2E-Tests: ["e2e/example.e2e.ts"]` line an author adds to the pull-request body to name specs
 * the import graph cannot infer. Throws on a malformed or protected entry so the caller falls back to the full suite.
 */
export function parsePullRequestE2ETests(body: string | undefined): string[] {
    const lines = (body ?? '')
        .split(/\r?\n/u)
        .flatMap((line) => /^CI-E2E-Tests:(.+)$/u.exec(line.trim())?.[1]?.trim() ?? []);
    if (lines.length > 1) throw new Error('duplicate CI-E2E-Tests line in the pull-request body');
    const [raw] = lines;
    if (!raw) return [];
    const value: unknown = JSON.parse(raw);
    if (
        !Array.isArray(value) ||
        value.some(
            (path) =>
                typeof path !== 'string' ||
                !ordinaryE2ESpecPattern.test(path) ||
                isProtectedRetryPath(path),
        )
    ) {
        throw new Error(
            'CI-E2E-Tests in the pull-request body must be a JSON array of ordinary E2E spec paths',
        );
    }
    return [...new Set(value as string[])];
}

/**
 * Unions declared, changed, and source-importing specs. Protected specs (performance, real Agent, failure isolation)
 * never run on the affected path; changing one already routes the pull request to the full suite. The policy job has no
 * dependency install, so it passes no `related` specs; the E2E job adds them before running.
 */
export function selectAffectedE2ETests(input: {
    changedFiles: readonly string[];
    declared: readonly string[];
    existingSpecs: ReadonlySet<string>;
    related: readonly string[];
}): string[] {
    return [
        ...new Set(
            [...input.declared, ...input.changedFiles, ...input.related].filter(
                (path) =>
                    ordinaryE2ESpecPattern.test(path) &&
                    !isProtectedRetryPath(path) &&
                    input.existingSpecs.has(path),
            ),
        ),
    ].toSorted((left, right) => left.localeCompare(right));
}
