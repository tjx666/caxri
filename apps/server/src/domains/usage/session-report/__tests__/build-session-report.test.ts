import type { ProjectRecord, SessionRecord } from '@caxri/protocol';
import { sessionUsageReportSchema } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import type { AgentSessionUsageRow, PullRequestOutcomeRow } from '../../../db';
import type { ModelPrice } from '../../pricing';
import type { UsageRecord } from '../../record';
import { buildSessionUsageReport } from '../build-session-report';
import type { ConversationAnalysis } from '../types';
import { createEmptyAnalysis } from '../types';

const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const PRICE: ModelPrice = [1e-6, 5e-6, 1e-7, 1.25e-6, 2e-6];
const priceOf = (model: string) =>
    model === 'claude-x' || model === 'codex-x' ? PRICE : undefined;

function usageRow(overrides: Partial<AgentSessionUsageRow>): AgentSessionUsageRow {
    return {
        provider: 'claude',
        agentSessionId: 'conv-1',
        sessionId: 'session-1',
        projectId: 'project-1',
        terminalId: 'terminal-1',
        cwd: '/work/widgets',
        boundAt: NOW,
        sourceFingerprint: 'v1|1:1',
        scannedAt: NOW,
        usageJson: '{}',
        ...overrides,
    };
}

function record(
    at: number,
    model: string,
    input: number,
    output: number,
    cacheRead = 0,
): UsageRecord {
    const hour = Math.floor(at / 3_600_000) * 3600;
    return {
        version: 3,
        models: [model],
        tokens: [[hour, 0, input, output, cacheRead, 0, 0, 0, 0]],
        activity: [[hour, 60_000]],
        pullRequests: ['https://github.com/acme/widgets/pull/42'],
        firstAt: at,
        lastAt: at + 60_000,
    };
}

describe('buildSessionUsageReport', () => {
    it('remaps interleaved loop indices and cache break indices across conversations and validates schema', () => {
        const project = {
            id: 'project-1',
            rootPath: '/work/widgets',
            title: 'Widgets',
        } as ProjectRecord;
        const session = {
            id: 'session-1',
            projectId: 'project-1',
            title: 'Audit cache breaks',
            createdAt: NOW - 3_600_000,
        } as SessionRecord;
        const childSession = {
            id: 'child-1',
            projectId: 'project-1',
            title: 'Delegated helper',
            createdAt: NOW - 1_800_000,
        } as SessionRecord;

        const claudeAnalysis: ConversationAnalysis = createEmptyAnalysis('claude', {
            isToolDataAvailable: true,
            isOutputBytesAvailable: true,
            isPerRequestCacheAvailable: true,
            isTpsAvailable: true,
            isTtftAvailable: true,
        });
        claudeAnalysis.loops.push(
            {
                startedAt: NOW - 600_000,
                endedAt: NOW - 540_000,
                durationMs: 60_000,
                steps: 2,
                toolCalls: 1,
                tokens: 10_000,
                costUsd: 0.05,
                model: 'claude-x',
            },
            {
                startedAt: NOW - 300_000,
                endedAt: NOW - 200_000,
                durationMs: 100_000,
                steps: 4,
                toolCalls: 2,
                tokens: 20_000,
                costUsd: 0.12,
                model: 'claude-x',
            },
        );
        claudeAnalysis.defaultCacheTtl = { kind: 'exact', minutes: 60 };
        claudeAnalysis.requests.push(
            {
                at: NOW - 590_000,
                model: 'claude-x',
                input: 100,
                cacheRead: 0,
                cacheWrite: 20_000,
                cacheWrite1h: 20_000,
                output: 200,
                afterCompaction: false,
                cacheTtlMinutes: 60,
                cacheTtlSource: 'exact',
                contextFloorK: 0,
                loopLocalIndex: 0,
            },
            {
                at: NOW - 290_000,
                model: 'claude-x',
                input: 100,
                cacheRead: 1_000,
                cacheWrite: 19_000,
                cacheWrite1h: 0,
                output: 300,
                afterCompaction: false,
                contextFloorK: 0,
                loopLocalIndex: 1,
            },
        );
        claudeAnalysis.skills.set('unit-testing', 1);
        claudeAnalysis.tools.set('bash', {
            count: 3,
            failedCount: 1,
            outputBytes: 20_000,
            largeOutputCount: 1,
        });
        claudeAnalysis.largestOutput = { tool: 'bash', outputBytes: 20_000 };

        const codexAnalysis: ConversationAnalysis = createEmptyAnalysis('codex', {
            isToolDataAvailable: true,
            isOutputBytesAvailable: true,
            isPerRequestCacheAvailable: true,
            isTpsAvailable: false,
            isTtftAvailable: true,
        });
        codexAnalysis.loops.push({
            startedAt: NOW - 450_000,
            endedAt: NOW - 400_000,
            durationMs: 50_000,
            steps: 1,
            toolCalls: 1,
            tokens: 5_000,
            costUsd: 0.02,
            model: 'codex-x',
        });
        codexAnalysis.defaultCacheTtl = { kind: 'unlimited' };
        codexAnalysis.requests.push({
            at: NOW - 440_000,
            model: 'codex-x',
            input: 5_000,
            cacheRead: 0,
            cacheWrite: 0,
            cacheWrite1h: 0,
            output: 100,
            afterCompaction: false,
            contextFloorK: 0,
            loopLocalIndex: 0,
        });

        const analyses = new Map<string, ConversationAnalysis>([
            ['claude:conv-1', claudeAnalysis],
            ['codex:conv-2', codexAnalysis],
        ]);
        const unpricedEntry = {
            row: usageRow({ provider: 'grok', agentSessionId: 'conv-3' }),
            record: record(NOW - 120_000, 'grok-unpriced', 1_000, 200, 0),
        };
        const pullRequests: PullRequestOutcomeRow[] = [
            {
                url: 'https://github.com/acme/widgets/pull/42',
                state: 'open',
                title: 'Add single-Session Usage view',
                openedAt: NOW - 100_000,
                mergedAt: null,
                additions: 120,
                deletions: 30,
                checkedAt: NOW,
            },
        ];

        const report = buildSessionUsageReport({
            sessionId: 'session-1',
            timeZone: 'UTC',
            now: NOW,
            session,
            sessions: [session, childSession],
            projects: [project],
            entries: [
                {
                    row: usageRow({ provider: 'claude', agentSessionId: 'conv-1' }),
                    record: record(NOW - 600_000, 'claude-x', 200, 500, 1_000),
                },
                {
                    row: usageRow({
                        provider: 'codex',
                        agentSessionId: 'conv-2',
                        sessionId: 'other-session',
                    }),
                    record: record(NOW - 450_000, 'codex-x', 5_000, 100, 0),
                },
                unpricedEntry,
            ],
            analyses,
            delegatedChildren: [
                {
                    sessionId: 'child-1',
                    costUsd: 0.25,
                    tokens: 50_000,
                    activeMs: 30_000,
                    sessionCount: 1,
                    isPartial: false,
                    isActive: true,
                    providers: ['claude'],
                },
            ],
            pullRequests,
            limits: [
                {
                    provider: 'claude',
                    observedAt: NOW,
                    planType: 'max',
                    windows: [
                        {
                            windowMinutes: 10_080,
                            usedPercent: 45,
                            resetsAt: NOW + 86_400_000,
                            scope: 'weekly',
                        },
                    ],
                },
                {
                    provider: 'grok',
                    observedAt: NOW,
                    windows: [
                        {
                            windowMinutes: 10_080,
                            usedPercent: 10,
                            resetsAt: NOW + 86_400_000,
                            scope: 'weekly',
                        },
                    ],
                },
                {
                    provider: 'antigravity',
                    observedAt: NOW,
                    windows: [
                        {
                            windowMinutes: 10_080,
                            usedPercent: 5,
                            resetsAt: NOW + 86_400_000,
                            scope: 'weekly',
                        },
                    ],
                },
            ],
            priceOf,
            pricing: { source: 'bundled' },
            isScanPending: false,
        });

        expect(sessionUsageReportSchema.parse(report)).toEqual(report);
        // Chronological interleaved order: claude#0 -> 1, codex#0 -> 2, claude#1 -> 3.
        expect(report.execution.loops.map((loop) => loop.index)).toEqual([1, 2, 3]);
        expect(report.execution.longestLoop?.index).toBe(3);
        expect(report.cache.breaks).toHaveLength(1);
        expect(report.cache.breaks[0].loopIndex).toBe(3);
        expect(report.cache.points[report.cache.breaks[0].index].breakKind).toBe('prefix');
        expect(
            report.conversations.find((item) => item.provider === 'codex')
                ?.isResumedFromOtherSession,
        ).toBe(true);
        expect(report.conversations.find((item) => item.provider === 'claude')?.hasUnpriced).toBe(
            false,
        );
        expect(report.conversations.find((item) => item.provider === 'grok')?.hasUnpriced).toBe(
            true,
        );
        expect(report.delegated.children.at(0)?.sessionId).toBe('child-1');
        expect(report.totals.cost.combinedCostUsd).toBeGreaterThan(report.totals.cost.ownCostUsd);
        expect(report.pullRequests.map((item) => item.state)).toEqual(['open']);
        expect(report.limits.map((item) => item.provider)).toEqual(['claude', 'grok']);
        expect(report.coverage.providersWithoutTps).toEqual(['codex']);
        expect(report.tools.skills).toEqual([{ name: 'unit-testing', count: 1 }]);
        expect(report.tools.largeOutputCalls).toBe(1);
        expect(report.cache.cacheTtl).toEqual({ kind: 'exact', minutes: 60 });
        expect(report.models.find((item) => item.model === 'claude-x')).toMatchObject({
            cacheTtl: { kind: 'exact', minutes: 60 },
            unitPrice: {
                inputPerMillionUsd: 1,
                outputPerMillionUsd: 5,
                cacheReadPerMillionUsd: 0.1,
                cacheWritePerMillionUsd: 1.25,
                cacheWrite1hPerMillionUsd: 2,
            },
        });
        expect(report.models.find((item) => item.model === 'codex-x')?.cacheTtl).toEqual({
            kind: 'unlimited',
        });
    });

    it('drops zero-token ghost model rows and ignores non-positive TTFT samples', () => {
        const analysis = createEmptyAnalysis('codex', {
            isToolDataAvailable: false,
            isOutputBytesAvailable: false,
            isPerRequestCacheAvailable: true,
            isTpsAvailable: true,
            isTtftAvailable: true,
        });
        // A ghost model row with TTFT=0 and no recorded tokens must not leak into report.models.
        analysis.ttftByModel.set('unknown', [0]);
        analysis.ttftByModel.set('codex-x', [0, 620]);

        const report = buildSessionUsageReport({
            sessionId: 'session-1',
            timeZone: 'UTC',
            now: NOW,
            sessions: [],
            projects: [],
            entries: [
                {
                    row: usageRow({ provider: 'codex', agentSessionId: 'conv-1' }),
                    record: record(NOW - 60_000, 'codex-x', 500, 100, 0),
                },
            ],
            analyses: new Map([['codex:conv-1', analysis]]),
            delegatedChildren: [],
            pullRequests: [],
            limits: [],
            priceOf,
            pricing: { source: 'bundled' },
            isScanPending: false,
        });

        expect(report.models.map((item) => item.model)).toEqual(['codex-x']);
        expect(report.models[0]).toMatchObject({
            ttftSamples: 1,
            p50TtftMs: 620,
            avgTtftMs: 620,
        });
    });
});
