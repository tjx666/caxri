import { isReusableGreenDeltaPath, isReusableGreenSkillPath } from './ci-green-reuse';
import {
    isChatSwitchPerformancePath,
    isProtectedRetryPath,
    NON_MACOS_NATIVE_SOURCE_PREFIXES,
    ordinaryE2ESpecPattern,
} from './ci-path-policy';

export type CIChecksScope =
    | 'affected'
    | 'focused-docs'
    | 'focused-e2e'
    | 'focused-harness'
    | 'focused-skills'
    | 'focused-source'
    | 'full'
    | 'skipped';
type CIE2EProfile = 'control' | 'focused' | 'optimized';

export interface CIExecutionPlanInput {
    /**
     * E2E specs selected for an affected pull request: declared in the PR body, changed by it, or importing its
     * sources. Empty falls back to the launch smoke spec.
     */
    affectedE2ETests?: string[];
    /**
     * Why affected E2E selection failed, for example a malformed `CI-E2E-Tests` line; the PR then uses full hosted
     * checks while an explicit dispatch continues to own full E2E.
     */
    affectedSelectionError?: string;
    changedFiles: string[];
    dispatchE2EProfile?: 'control' | 'optimized' | 'skip';
    eventName: string;
    /**
     * True when the delta touches dependency, toolchain, workflow, or shared E2E infrastructure whose impact an import
     * graph cannot bound, so the pull request uses full hosted checks without starting E2E.
     */
    hasFullValidationPath?: boolean;
    isVerifiedReleaseCommit?: boolean;
    pullRequestDraft?: boolean;
    retryKind?: 'metadata-only' | 'spec-only';
    reusableGreenRun?: CIReusableGreenRun;
    retryMode?: 'e2e-only' | 'e2e-repair';
}

export interface CIReusableGreenRun {
    changedFiles: string[];
    headSha: string;
    runId: number;
}

export interface CIExecutionPlan {
    checksScope: CIChecksScope;
    e2eProfile: CIE2EProfile;
    /**
     * Specs the `focused` profile runs for an affected pull request.
     */
    e2eTests?: string[];
    reason: string;
    /**
     * Whether the non-gating `chat-switch-performance` macOS benchmark job should run on this pull request.
     */
    runChatSwitchPerformance: boolean;
    runE2E: boolean;
    /**
     * Whether `unit-macos` must run on `macos-15` alongside the portable Linux `unit` shards.
     */
    runUnitMacos: boolean;
}

export const SMOKE_E2E_SPEC = 'e2e/smoke.e2e.ts';

/**
 * Shared with `scripts/surface-matrix.ts` so the diff-driven proof matrix classifies documentation and
 * contributor-skill paths the same way the CI scope decision does instead of maintaining a second, driftable
 * classifier.
 */
export function isDocumentationPath(path: string): boolean {
    return path.endsWith('.md') || path.startsWith('docs/');
}

export function isRepoSkillPath(path: string): boolean {
    return path.startsWith('.agents/skills/') || path.startsWith('.claude/skills/');
}

function isRepoHarnessPath(path: string): boolean {
    return (
        isRepoSkillPath(path) ||
        path === 'AGENTS.md' ||
        path === 'CLAUDE.md' ||
        path === '.agents/hooks.json' ||
        path === '.agents/invocation.md' ||
        path === '.claude/skills' ||
        path === '.claude/settings.json' ||
        path === '.codex/hooks.json' ||
        (path.startsWith('.agents/acceptance/') && isDocumentationPath(path))
    );
}

function isAcceptanceSkillPath(path: string): boolean {
    return (
        path.startsWith('.agents/skills/acceptance/') ||
        path.startsWith('.claude/skills/acceptance/')
    );
}

function isProvablyNonMacosNativePath(path: string): boolean {
    if (NON_MACOS_NATIVE_SOURCE_PREFIXES.some((prefix) => path.startsWith(prefix))) return true;
    if (ordinaryE2ESpecPattern.test(path) && !isProtectedRetryPath(path)) return true;
    return (isDocumentationPath(path) || isRepoHarnessPath(path)) && !isAcceptanceSkillPath(path);
}

function shouldRunChatSwitchPerformance(
    input: CIExecutionPlanInput,
    checksScope: CIChecksScope,
): boolean {
    if (input.eventName !== 'pull_request' || input.isVerifiedReleaseCommit) return false;
    if (checksScope !== 'full' && checksScope !== 'affected' && checksScope !== 'focused-source') {
        return false;
    }
    return input.changedFiles.length === 0 || input.changedFiles.some(isChatSwitchPerformancePath);
}

function shouldRunUnitMacos(input: CIExecutionPlanInput, checksScope: CIChecksScope): boolean {
    if (checksScope === 'full') return true;
    if (checksScope !== 'affected') return false;
    return (
        input.changedFiles.length === 0 ||
        input.changedFiles.some((path) => !isProvablyNonMacosNativePath(path))
    );
}

function finalizePlan(
    input: CIExecutionPlanInput,
    plan: Omit<CIExecutionPlan, 'runChatSwitchPerformance' | 'runUnitMacos'>,
): CIExecutionPlan {
    return {
        ...plan,
        runChatSwitchPerformance: shouldRunChatSwitchPerformance(input, plan.checksScope),
        runUnitMacos: shouldRunUnitMacos(input, plan.checksScope),
    };
}

export interface SerializedCIExecutionDecisionInput {
    allChangedFilesCount: number;
    decision: {
        baseRunId?: number;
        e2ePool?: string;
        e2eTests?: readonly string[];
        mode: string;
        reason: string;
        retryKind?: string;
    };
    execution: CIExecutionPlan;
    executionChangedFiles: readonly string[];
    greenReuseReason: string;
    reusableGreenRun?: CIReusableGreenRun;
}

export function serializeCIExecutionDecision(input: SerializedCIExecutionDecisionInput): {
    outputText: string;
    summaryText: string;
} {
    const { decision, execution } = input;
    const retryReason = decision.reason.replaceAll(/[\r\n]+/gu, ' ');
    const greenReuseReason = input.greenReuseReason.replaceAll(/[\r\n]+/gu, ' ');
    const focusedE2ETests = execution.e2eTests ?? decision.e2eTests;
    const focusedE2E = focusedE2ETests?.map((path) => `\`${path}\``).join(', ') ?? 'none';
    const outputText = `${[
        `mode=${decision.mode}`,
        `reason=${retryReason}`,
        `base_run=${decision.baseRunId ?? ''}`,
        `retry_kind=${decision.retryKind ?? ''}`,
        `e2e_tests=${JSON.stringify(focusedE2ETests ?? [])}`,
        `e2e_pool=${decision.e2ePool ?? 'control'}`,
        `checks_scope=${execution.checksScope}`,
        `run_e2e=${String(execution.runE2E)}`,
        `run_unit_macos=${String(execution.runUnitMacos)}`,
        `run_chat_switch_performance=${String(execution.runChatSwitchPerformance)}`,
        `e2e_profile=${execution.e2eProfile}`,
        `changed_files=${JSON.stringify(input.executionChangedFiles)}`,
        `reused_e2e_run=${input.reusableGreenRun?.runId ?? ''}`,
        `reused_e2e_head=${input.reusableGreenRun?.headSha ?? ''}`,
    ].join('\n')}\n`;
    const summaryText = `${[
        '## CI execution plan',
        '',
        `- Mode: \`${decision.mode}\``,
        `- Retry kind: \`${decision.retryKind ?? 'none'}\``,
        `- Retry reason: ${retryReason}`,
        `- Checks: \`${execution.checksScope}\``,
        `- Unit (macOS native): ${execution.runUnitMacos ? 'enabled' : 'skipped'}`,
        `- Chat switch performance: ${execution.runChatSwitchPerformance ? 'enabled' : 'skipped'}`,
        `- E2E: ${execution.runE2E ? `\`${execution.e2eProfile}\`` : 'skipped'}`,
        `- Plan reason: ${execution.reason}`,
        `- Base run: ${decision.baseRunId ?? 'none'}`,
        `- Focused E2E: ${focusedE2E}`,
        `- Failed E2E pool: \`${decision.e2ePool ?? 'control'}\``,
        `- Reused E2E run: ${input.reusableGreenRun?.runId ?? 'none'}`,
        `- Reused E2E head: \`${input.reusableGreenRun?.headSha ?? 'none'}\``,
        `- Green reuse: ${greenReuseReason}`,
        `- Pull-request changed files: ${input.allChangedFilesCount}`,
        `- Current checks changed files: ${input.executionChangedFiles.length}`,
    ].join('\n')}\n`;
    return { outputText, summaryText };
}

function areAllPathsMatching(
    paths: readonly string[],
    isMatch: (path: string) => boolean,
): boolean {
    return paths.length > 0 && paths.every(isMatch);
}

/**
 * Selects the cheapest fail-closed CI path that still validates the event's product risk. `ready_for_review`
 * re-evaluates the same source SHA with `draft=false`, promoting it to full CI.
 */
export function evaluateCIExecutionPlan(input: CIExecutionPlanInput): CIExecutionPlan {
    if (input.retryMode) {
        return finalizePlan(input, {
            checksScope: 'full',
            e2eProfile: 'control',
            reason: `${input.retryMode} is compatibility metadata; explicit dispatch owns full E2E`,
            runE2E: false,
        });
    }

    if (input.eventName === 'workflow_dispatch') {
        const profile = input.dispatchE2EProfile ?? 'skip';
        return finalizePlan(input, {
            checksScope: 'full',
            e2eProfile: profile === 'optimized' ? 'optimized' : 'control',
            reason: 'explicit validation dispatch',
            runE2E: profile !== 'skip',
        });
    }

    if (input.eventName === 'pull_request') {
        const reusable = input.reusableGreenRun;
        if (
            reusable &&
            Number.isSafeInteger(reusable.runId) &&
            reusable.runId > 0 &&
            /^[0-9a-f]{40}$/u.test(reusable.headSha) &&
            areAllPathsMatching(reusable.changedFiles, isReusableGreenDeltaPath)
        ) {
            const isSkillDelta = reusable.changedFiles.some(isReusableGreenSkillPath);
            const isHarnessDelta = reusable.changedFiles.some(isRepoHarnessPath);
            const deltaKind = isSkillDelta
                ? 'repository-skill'
                : isHarnessDelta
                  ? 'repository-harness'
                  : 'documentation';
            return finalizePlan(input, {
                checksScope: isSkillDelta
                    ? 'focused-skills'
                    : isHarnessDelta
                      ? 'focused-harness'
                      : 'focused-docs',
                e2eProfile: 'control',
                reason: `ancestor full-green run ${reusable.runId}; ${deltaKind} delta`,
                runE2E: false,
            });
        }
        if (
            input.changedFiles.some(isRepoHarnessPath) &&
            areAllPathsMatching(
                input.changedFiles,
                (path) => isDocumentationPath(path) || isRepoHarnessPath(path),
            )
        ) {
            const isSkillDelta = input.changedFiles.some(isRepoSkillPath);
            return finalizePlan(input, {
                checksScope: isSkillDelta ? 'focused-skills' : 'focused-harness',
                e2eProfile: 'control',
                reason: 'repository-harness only pull request',
                runE2E: false,
            });
        }
        if (areAllPathsMatching(input.changedFiles, isDocumentationPath)) {
            return finalizePlan(input, {
                checksScope: 'focused-docs',
                e2eProfile: 'control',
                reason: 'documentation-only pull request',
                runE2E: false,
            });
        }
        if (input.pullRequestDraft) {
            return finalizePlan(input, {
                checksScope: 'focused-source',
                e2eProfile: 'control',
                reason: 'draft source pull request',
                runE2E: false,
            });
        }
        if (input.affectedSelectionError) {
            return finalizePlan(input, {
                checksScope: 'full',
                e2eProfile: 'optimized',
                reason: `affected E2E selection failed closed: ${input.affectedSelectionError}`,
                runE2E: false,
            });
        }
        if (input.hasFullValidationPath) {
            return finalizePlan(input, {
                checksScope: 'full',
                e2eProfile: 'optimized',
                reason: 'ready pull request changes global configuration',
                runE2E: false,
            });
        }
        /**
         * Ready source PRs validate only what the diff can reach; an explicit validation dispatch owns the full suite.
         */
        const e2eTests = input.affectedE2ETests?.length
            ? [...new Set(input.affectedE2ETests)].toSorted((left, right) =>
                  left.localeCompare(right),
              )
            : [SMOKE_E2E_SPEC];
        return finalizePlan(input, {
            checksScope: 'affected',
            e2eProfile: 'focused',
            e2eTests,
            reason: 'ready source pull request; affected E2E recorded for explicit validation',
            runE2E: false,
        });
    }

    if (input.eventName === 'push') {
        if (input.isVerifiedReleaseCommit) {
            return finalizePlan(input, {
                checksScope: 'skipped',
                e2eProfile: 'control',
                reason: 'exact release commit reuses merged PR CI',
                runE2E: false,
            });
        }
        const isDocumentationOnlyPush = areAllPathsMatching(
            input.changedFiles,
            (path) => isDocumentationPath(path) || isRepoHarnessPath(path),
        );
        return finalizePlan(input, {
            checksScope: 'full',
            e2eProfile: isDocumentationOnlyPush ? 'control' : 'optimized',
            reason: isDocumentationOnlyPush ? 'documentation-only main push' : 'ordinary main push',
            runE2E: false,
        });
    }

    /**
     * Unknown future event types keep full checks but cannot opt into a full E2E route implicitly.
     */
    return finalizePlan(input, {
        checksScope: 'full',
        e2eProfile: 'control',
        reason: `unknown event ${input.eventName || 'missing'}; running full checks only`,
        runE2E: false,
    });
}
