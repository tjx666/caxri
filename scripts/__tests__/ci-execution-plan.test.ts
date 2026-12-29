import { describe, expect, it } from 'vitest';

import {
    evaluateCIExecutionPlan,
    serializeCIExecutionDecision,
    SMOKE_E2E_SPEC,
} from '../ci-execution-plan';

describe('CI execution plan', () => {
    it('keeps documentation pull requests focused without macOS E2E', () => {
        expect(
            evaluateCIExecutionPlan({
                changedFiles: ['docs/testing.md', 'README.md'],
                eventName: 'pull_request',
                pullRequestDraft: false,
            }),
        ).toMatchObject({ checksScope: 'focused-docs', runE2E: false });
    });

    it('runs repository-skill code through the focused skill gate without macOS E2E', () => {
        expect(
            evaluateCIExecutionPlan({
                changedFiles: [
                    '.agents/skills/switch-worktree/scripts/desktop-lease.ts',
                    '.agents/skills/switch-worktree/scripts/switch-worktree.test.ts',
                ],
                eventName: 'pull_request',
                pullRequestDraft: false,
            }),
        ).toMatchObject({ checksScope: 'focused-skills', runE2E: false });
    });

    it('routes skill Markdown through skill regressions instead of the generic docs gate', () => {
        expect(
            evaluateCIExecutionPlan({
                changedFiles: ['.agents/skills/e2e-testing/SKILL.md'],
                eventName: 'pull_request',
                pullRequestDraft: false,
            }),
        ).toMatchObject({ checksScope: 'focused-skills', runE2E: false });
    });

    it('routes repository harness configuration and bridge changes through focused regressions', () => {
        for (const changedFiles of [
            ['.agents/hooks.json', '.claude/settings.json', '.codex/hooks.json'],
            ['.agents/invocation.md'],
            ['CLAUDE.md'],
            ['.claude/skills'],
        ]) {
            expect(
                evaluateCIExecutionPlan({
                    changedFiles,
                    eventName: 'pull_request',
                    pullRequestDraft: false,
                }),
            ).toMatchObject({ checksScope: 'focused-harness', runE2E: false });
        }
    });

    it('uses focused source checks for drafts and affected tests for ready source pull requests', () => {
        const input = {
            changedFiles: ['apps/server/src/domains/index.ts'],
            eventName: 'pull_request',
        };

        expect(evaluateCIExecutionPlan({ ...input, pullRequestDraft: true })).toMatchObject({
            checksScope: 'focused-source',
            runE2E: false,
        });
        expect(
            evaluateCIExecutionPlan({
                ...input,
                affectedE2ETests: [
                    'e2e/terminal.e2e.ts',
                    'e2e/settings.e2e.ts',
                    'e2e/terminal.e2e.ts',
                ],
                pullRequestDraft: false,
            }),
        ).toMatchObject({
            checksScope: 'affected',
            e2eProfile: 'focused',
            e2eTests: ['e2e/settings.e2e.ts', 'e2e/terminal.e2e.ts'],
            runE2E: false,
        });
    });

    it('routes pull requests touching density-guarded directories to scopes that run the ratchet', () => {
        const changedFiles = [
            'apps/desktop/src/main/new-module.ts',
            'apps/server/src/domains/agent-chat/grok-new.ts',
        ];
        // `affected` and `focused-source` are the scopes where run-ci-focused-checks selects the ratchet by path.
        expect(
            evaluateCIExecutionPlan({ changedFiles, eventName: 'pull_request' }).checksScope,
        ).toBe('affected');
        expect(
            evaluateCIExecutionPlan({
                changedFiles,
                eventName: 'pull_request',
                pullRequestDraft: true,
            }).checksScope,
        ).toBe('focused-source');
    });

    it('falls back to the launch smoke spec when no E2E spec is affected', () => {
        expect(
            evaluateCIExecutionPlan({
                changedFiles: ['apps/server/src/domains/index.ts'],
                eventName: 'pull_request',
                pullRequestDraft: false,
            }),
        ).toMatchObject({ checksScope: 'affected', e2eTests: [SMOKE_E2E_SPEC] });
    });

    it('falls back to full hosted checks for global configuration changes and failed E2E selection', () => {
        const input = {
            changedFiles: ['apps/server/src/domains/index.ts'],
            eventName: 'pull_request',
            pullRequestDraft: false,
        };

        expect(evaluateCIExecutionPlan({ ...input, hasFullValidationPath: true })).toMatchObject({
            checksScope: 'full',
            e2eProfile: 'optimized',
            runE2E: false,
        });
        expect(
            evaluateCIExecutionPlan({ ...input, affectedSelectionError: 'bad CI-E2E-Tests' }),
        ).toMatchObject({
            checksScope: 'full',
            e2eProfile: 'optimized',
            reason: 'affected E2E selection failed closed: bad CI-E2E-Tests',
            runE2E: false,
        });
    });

    it('fails closed to full checks without E2E for an unknown future event', () => {
        expect(evaluateCIExecutionPlan({ changedFiles: [], eventName: 'future_event' })).toEqual({
            checksScope: 'full',
            e2eProfile: 'control',
            reason: 'unknown event future_event; running full checks only',
            runChatSwitchPerformance: false,
            runE2E: false,
            runUnitMacos: true,
        });
    });

    it('does not let future Acceptance source files bypass the type boundary', () => {
        const input = {
            changedFiles: ['.agents/acceptance/helper.ts'],
            eventName: 'pull_request',
        };

        expect(evaluateCIExecutionPlan({ ...input, pullRequestDraft: true })).toMatchObject({
            checksScope: 'focused-source',
        });
        expect(evaluateCIExecutionPlan({ ...input, pullRequestDraft: false })).toMatchObject({
            checksScope: 'affected',
        });
    });

    it('checks only a safe incremental delta after a validated ancestor full-green run', () => {
        expect(
            evaluateCIExecutionPlan({
                changedFiles: [
                    'apps/server/src/domains/index.ts',
                    '.agents/skills/acceptance/scripts/report.ts',
                ],
                eventName: 'pull_request',
                pullRequestDraft: false,
                reusableGreenRun: {
                    changedFiles: ['.agents/skills/acceptance/scripts/report.ts'],
                    headSha: 'a'.repeat(40),
                    runId: 123,
                },
            }),
        ).toEqual({
            checksScope: 'focused-skills',
            e2eProfile: 'control',
            reason: 'ancestor full-green run 123; repository-skill delta',
            runChatSwitchPerformance: false,
            runE2E: false,
            runUnitMacos: false,
        });

        expect(
            evaluateCIExecutionPlan({
                changedFiles: ['apps/server/src/domains/index.ts', '.agents/invocation.md'],
                eventName: 'pull_request',
                pullRequestDraft: false,
                reusableGreenRun: {
                    changedFiles: ['.agents/invocation.md'],
                    headSha: 'a'.repeat(40),
                    runId: 124,
                },
            }),
        ).toMatchObject({
            checksScope: 'focused-harness',
            reason: 'ancestor full-green run 124; repository-harness delta',
            runE2E: false,
        });
    });

    it('ignores an invalid reuse receipt and keeps affected ready-PR coverage', () => {
        expect(
            evaluateCIExecutionPlan({
                changedFiles: ['apps/server/src/domains/index.ts'],
                eventName: 'pull_request',
                pullRequestDraft: false,
                reusableGreenRun: {
                    changedFiles: ['apps/server/src/domains/index.ts'],
                    headSha: 'a'.repeat(40),
                    runId: 123,
                },
            }),
        ).toMatchObject({ checksScope: 'affected', runE2E: false });
    });

    it('runs source main push checks without E2E and skips duplicate gates for release commits', () => {
        expect(
            evaluateCIExecutionPlan({
                changedFiles: ['apps/desktop/src/main/index.ts'],
                eventName: 'push',
                isVerifiedReleaseCommit: false,
            }),
        ).toMatchObject({ checksScope: 'full', e2eProfile: 'optimized', runE2E: false });
        expect(
            evaluateCIExecutionPlan({
                changedFiles: ['package.json'],
                eventName: 'push',
                isVerifiedReleaseCommit: true,
            }),
        ).toMatchObject({ checksScope: 'skipped', e2eProfile: 'control', runE2E: false });
        expect(
            evaluateCIExecutionPlan({
                changedFiles: ['package.json', 'apps/desktop/src/main/index.ts'],
                eventName: 'push',
                isVerifiedReleaseCommit: false,
            }),
        ).toMatchObject({ checksScope: 'full', e2eProfile: 'optimized', runE2E: false });
    });

    it('keeps every automatic main push free of full E2E', () => {
        expect(
            evaluateCIExecutionPlan({
                changedFiles: ['docs/quality-toolchain.md', '.agents/skills/acceptance/SKILL.md'],
                eventName: 'push',
                isVerifiedReleaseCommit: false,
            }),
        ).toMatchObject({ checksScope: 'full', e2eProfile: 'control', runE2E: false });
        expect(
            evaluateCIExecutionPlan({
                changedFiles: [],
                eventName: 'push',
                isVerifiedReleaseCommit: false,
            }),
        ).toMatchObject({ runE2E: false });
    });

    it('keeps legacy repair metadata on full hosted checks without starting E2E', () => {
        expect(
            evaluateCIExecutionPlan({
                changedFiles: ['e2e/session-attention.e2e.ts'],
                eventName: 'pull_request',
                pullRequestDraft: false,
                retryKind: 'spec-only',
                retryMode: 'e2e-repair',
            }),
        ).toEqual({
            checksScope: 'full',
            e2eProfile: 'control',
            reason: 'e2e-repair is compatibility metadata; explicit dispatch owns full E2E',
            runChatSwitchPerformance: false,
            runE2E: false,
            runUnitMacos: true,
        });
    });

    it('turns metadata-only retry trailers into full hosted checks', () => {
        expect(
            evaluateCIExecutionPlan({
                changedFiles: [],
                eventName: 'pull_request',
                pullRequestDraft: false,
                retryKind: 'metadata-only',
                retryMode: 'e2e-only',
            }),
        ).toMatchObject({
            checksScope: 'full',
            e2eProfile: 'control',
            reason: 'e2e-only is compatibility metadata; explicit dispatch owns full E2E',
            runE2E: false,
        });
    });

    it('uses workflow dispatch to compare the same manifest under control and optimized profiles', () => {
        expect(
            evaluateCIExecutionPlan({
                changedFiles: [],
                dispatchE2EProfile: 'optimized',
                eventName: 'workflow_dispatch',
            }),
        ).toEqual({
            checksScope: 'full',
            e2eProfile: 'optimized',
            reason: 'explicit validation dispatch',
            runChatSwitchPerformance: false,
            runE2E: true,
            runUnitMacos: true,
        });
    });

    it('gates macOS unit and Chat switch performance jobs by pull-request surface reachability', () => {
        expect(
            evaluateCIExecutionPlan({
                changedFiles: [
                    'apps/desktop/src/renderer/src/features/agent-chat/chat-panel.tsx',
                    'packages/markdown/src/index.ts',
                ],
                eventName: 'pull_request',
                pullRequestDraft: false,
            }),
        ).toMatchObject({
            checksScope: 'affected',
            runChatSwitchPerformance: true,
            runUnitMacos: false,
        });

        for (const changedFiles of [
            ['apps/mobile/src/features/sessions/session-model.ts'],
            ['apps/cli/src/application.ts'],
            ['extensions/status/src/extension.ts'],
            ['e2e/settings.e2e.ts', 'docs/testing.md'],
        ]) {
            expect(
                evaluateCIExecutionPlan({
                    changedFiles,
                    eventName: 'pull_request',
                    pullRequestDraft: false,
                }),
                changedFiles.join(', '),
            ).toMatchObject({
                checksScope: 'affected',
                runChatSwitchPerformance: false,
                runUnitMacos: false,
            });
        }

        expect(
            evaluateCIExecutionPlan({
                changedFiles: ['apps/server/src/domains/files/__tests__/search.test.ts'],
                eventName: 'pull_request',
                pullRequestDraft: false,
            }),
        ).toMatchObject({
            checksScope: 'affected',
            runChatSwitchPerformance: false,
            runUnitMacos: true,
        });

        expect(
            evaluateCIExecutionPlan({
                changedFiles: ['packages/protocol/src/domain/session.ts'],
                eventName: 'pull_request',
                pullRequestDraft: false,
            }),
        ).toMatchObject({
            checksScope: 'affected',
            runChatSwitchPerformance: true,
            runUnitMacos: true,
        });

        expect(
            evaluateCIExecutionPlan({
                changedFiles: ['package.json'],
                eventName: 'pull_request',
                hasFullValidationPath: true,
                isVerifiedReleaseCommit: true,
                pullRequestDraft: false,
            }),
        ).toMatchObject({
            checksScope: 'full',
            runChatSwitchPerformance: false,
            runUnitMacos: true,
        });
    });

    it('serializes macOS unit and Chat switch performance decisions to Actions outputs and summary', () => {
        const execution = evaluateCIExecutionPlan({
            changedFiles: ['apps/cli/src/application.ts'],
            eventName: 'pull_request',
            pullRequestDraft: false,
        });
        const { outputText, summaryText } = serializeCIExecutionDecision({
            allChangedFilesCount: 1,
            decision: { mode: 'full', reason: 'no retry trailers' },
            execution,
            executionChangedFiles: ['apps/cli/src/application.ts'],
            greenReuseReason: 'not evaluated',
        });
        expect(outputText).toContain('run_unit_macos=false');
        expect(outputText).toContain('run_chat_switch_performance=false');
        expect(summaryText).toContain('- Unit (macOS native): skipped');
        expect(summaryText).toContain('- Chat switch performance: skipped');
    });

    it('selects concurrent full checks only for an explicit optimized dispatch', () => {
        const inputs = [
            {
                changedFiles: ['package.json'],
                eventName: 'pull_request',
                hasFullValidationPath: true,
                pullRequestDraft: false,
            },
            {
                changedFiles: ['apps/desktop/src/main/index.ts'],
                eventName: 'push',
                isVerifiedReleaseCommit: false,
            },
            {
                changedFiles: [],
                dispatchE2EProfile: 'optimized' as const,
                eventName: 'workflow_dispatch',
            },
        ];

        for (const [index, input] of inputs.entries()) {
            const plan = evaluateCIExecutionPlan(input);
            expect(plan).toMatchObject({
                checksScope: 'full',
                e2eProfile: 'optimized',
                runE2E: index === inputs.length - 1,
            });
        }
    });
});
