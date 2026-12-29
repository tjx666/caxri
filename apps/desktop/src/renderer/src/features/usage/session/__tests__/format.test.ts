import type { SessionUsageReport } from '@caxri/protocol';
import { sessionUsageReportSchema } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { translate } from '../../../../i18n';
import {
    didSessionUsageRefreshFail,
    formatClockTime,
    formatLoopDuration,
    formatTps,
    formatTtft,
    hasValidTtft,
    isSessionReportUnpriced,
    sessionCostSegments,
    sessionCoverageNotes,
    sessionHighlightFacts,
    sessionUsageBodyState,
    visibleSessionModels,
} from '../format';

function sampleReport(): SessionUsageReport {
    return sessionUsageReportSchema.parse({
        generatedAt: Date.parse('2026-12-20T12:00:00.000Z'),
        timeZone: 'UTC',
        today: '2026-12-20',
        session: {
            id: 'session-1',
            title: 'Single Session View',
            projectId: 'project-1',
            projectTitle: 'Widgets',
            isArchived: false,
            isDeleted: false,
            isProjectRemoved: false,
            providers: ['claude', 'grok'],
        },
        totals: {
            tokens: {
                input: 1_000,
                output: 500,
                cacheRead: 20_000,
                cacheWrite: 2_000,
                reasoning: 0,
                total: 23_500,
            },
            cost: {
                uncachedInputUsd: 0.1,
                cacheReadUsd: 0.2,
                cacheWriteUsd: 0.3,
                outputUsd: 0.4,
                totalUsd: 1,
                cacheSavingsUsd: 2,
                cacheMissRewriteUsd: 0.25,
                ownCostUsd: 1,
                delegatedCostUsd: 0.5,
                combinedCostUsd: 1.5,
                longContextTokens: 0,
                priorityTokens: 0,
            },
            activeMs: 120_000,
            pullRequestsCreated: 1,
            pullRequestsMerged: 0,
            linesAdded: 0,
            linesDeleted: 0,
        },
        models: [
            {
                model: 'claude-sonnet',
                provider: 'claude',
                tokens: {
                    input: 1_000,
                    output: 500,
                    cacheRead: 20_000,
                    cacheWrite: 2_000,
                    reasoning: 0,
                    total: 23_500,
                },
                costUsd: 1,
                cacheSavingsUsd: 2,
                isPriced: true,
                requests: 5,
                tps: 82.4,
                peakTps: 112.1,
                tpsSamples: 5,
                avgTtftMs: 850,
                p50TtftMs: 740,
                ttftSamples: 5,
                generationMs: 6_000,
                longContextTokens: 0,
                priorityTokens: 0,
            },
        ],
        execution: {
            wallMs: 300_000,
            activeMs: 120_000,
            generationMs: 6_000,
            totalLoops: 2,
            totalSteps: 6,
            avgStepsPerLoop: 3,
            avgLoopMs: 60_000,
            longestLoop: {
                index: 2,
                startedAt: Date.parse('2026-12-20T11:55:00.000Z'),
                endedAt: Date.parse('2026-12-20T11:58:00.000Z'),
                durationMs: 180_000,
                steps: 4,
                toolCalls: 3,
                tokens: 15_000,
                costUsd: 0.7,
                model: 'claude-sonnet',
                provider: 'claude',
            },
            loops: [],
            isLoopsTruncated: false,
        },
        cache: {
            isPerRequestAvailable: true,
            hitRate: 20_000 / 23_000,
            readTokens: 20_000,
            writeTokens: 2_000,
            inputTokens: 1_000,
            misses: 1,
            compactions: 0,
            missTokens: 2_000,
            missUsd: 0.25,
            isHistoryTruncated: false,
            peakContextTokens: 23_000,
            gte180kCalls: 0,
            gte200kCalls: 0,
            contextBuckets: [],
            points: [],
            breaks: [],
        },
        tools: {
            isAvailable: true,
            isOutputBytesAvailable: true,
            totalCalls: 4,
            failedCalls: 0,
            uniqueTools: 2,
            totalOutputBytes: 24_000,
            largeOutputCalls: 1,
            directWaitCalls: 1,
            largestOutput: { tool: 'bash', outputBytes: 18_000, provider: 'claude' },
            tools: [
                {
                    name: 'bash',
                    count: 3,
                    failedCount: 0,
                    outputBytes: 20_000,
                    largeOutputCount: 1,
                    isDirectWait: false,
                },
            ],
            skills: [{ name: 'unit-testing', count: 1 }],
        },
        conversations: [],
        delegated: {
            totalSessions: 1,
            activeSessions: 0,
            costUsd: 0.5,
            tokens: 5_000,
            activeMs: 20_000,
            hasUnpriced: false,
            children: [],
        },
        pullRequests: [],
        limits: [],
        pricing: { source: 'cache', updatedAt: Date.parse('2026-12-19T00:00:00.000Z') },
        coverage: {
            agentSessions: 1,
            unavailable: 0,
            isScanPending: false,
            pendingPullRequests: 0,
            unpricedModels: [],
            providersWithoutTtft: ['grok'],
            providersWithoutTps: ['grok'],
            providersWithoutPerRequestCache: ['grok'],
        },
    });
}

describe('session-usage-format', () => {
    it('formats TPS, TTFT, and clock timestamps cleanly', () => {
        expect(formatTps(undefined)).toBe('—');
        expect(formatTps(84.26)).toBe('84.3 tok/s');
        expect(formatTps(142.8)).toBe('143 tok/s');
        expect(formatTtft(undefined)).toBe('—');
        expect(formatTtft(0)).toBe('—');
        expect(formatTtft(-10)).toBe('—');
        expect(formatTtft(420.4)).toBe('420ms');
        expect(formatTtft(1_460)).toBe('1.5s');
        expect(formatClockTime(Date.parse('2026-12-20T09:05:06Z'), 'UTC', 'en-US')).toBe(
            '09:05:06',
        );
        expect(formatLoopDuration(0, translate)).toBe('0s');
        expect(formatLoopDuration(420, translate)).toBe('<1s');
        expect(formatLoopDuration(9_400, translate)).toBe('9s');
        expect(formatLoopDuration(65_000, translate)).toBe('1m 5s');
        expect(formatLoopDuration(120_000, translate)).toBe('2m');
    });

    it('splits combined cost segments with distinct uncached vs cache-read colors', () => {
        const report = sampleReport();
        const segments = sessionCostSegments(report.totals.cost);
        expect(segments.map((item) => item.key)).toEqual([
            'uncachedInput',
            'cacheRead',
            'cacheWrite',
            'output',
            'delegated',
        ]);
        const uncached = segments.find((item) => item.key === 'uncachedInput');
        const cacheRead = segments.find((item) => item.key === 'cacheRead');
        const output = segments.find((item) => item.key === 'output');
        expect(uncached?.barClass).toBe('bg-muted');
        expect(cacheRead?.barClass).toBe('bg-success');
        expect(output?.barClass).toBe('bg-chart');
        expect(segments.every((item) => !item.barClass.includes('accent'))).toBe(true);
        expect(segments.reduce((sum, item) => sum + item.share, 0)).toBeCloseTo(1);
        expect(isSessionReportUnpriced(report)).toBe(false);
    });

    it('detects manual refresh failures and initial scan skeletons cleanly', () => {
        expect(
            didSessionUsageRefreshFail(
                { data: {}, isError: false, dataUpdatedAt: 100 },
                { isError: true, submittedAt: 200 },
            ),
        ).toBe(true);
        expect(
            didSessionUsageRefreshFail(
                { data: {}, isError: false, dataUpdatedAt: 300 },
                { isError: true, submittedAt: 200 },
            ),
        ).toBe(false);
        expect(
            didSessionUsageRefreshFail(
                { data: undefined, isError: false },
                { isError: true, submittedAt: 200 },
            ),
        ).toBe(false);

        const scanning = sampleReport();
        scanning.totals.tokens.total = 0;
        scanning.coverage.isScanPending = true;
        scanning.pullRequests = [];
        scanning.delegated.children = [];
        expect(sessionUsageBodyState(scanning)).toBe('scanning');

        const empty = sampleReport();
        empty.totals.tokens.total = 0;
        empty.coverage.isScanPending = false;
        empty.tools.isAvailable = false;
        expect(sessionUsageBodyState(empty)).toBe('empty');

        const model = sampleReport().models[0];
        const ghost = { ...model, model: 'unknown', tokens: { ...model.tokens, total: 0 } };
        expect(visibleSessionModels([ghost, model]).map((item) => item.model)).toEqual([
            'claude-sonnet',
        ]);
        expect(hasValidTtft({ ttftSamples: 1, p50TtftMs: 0, avgTtftMs: 0 })).toBe(false);
        expect(hasValidTtft({ ttftSamples: 1, p50TtftMs: 250, avgTtftMs: 250 })).toBe(true);
    });

    it('builds singular/plural highlights and coverage notes', () => {
        const report = sampleReport();
        report.models[0].resolvedModel = 'claude-sonnet-canonical';
        const facts = sessionHighlightFacts(translate, report);
        expect(facts.some((line) => line.includes('claude-sonnet-canonical'))).toBe(true);
        expect(
            facts.some((line) =>
                line.includes('Longest loop: Loop #2 ran 3m across 4 steps and 3 tool calls.'),
            ),
        ).toBe(true);
        expect(facts.some((line) => line.includes('Cache broke 1 time'))).toBe(true);
        expect(facts.some((line) => line.includes('1 delegated Session added'))).toBe(true);
        expect(facts.some((line) => line.includes('not counted as waste'))).toBe(true);

        const pluralReport = sampleReport();
        pluralReport.execution.longestLoop = {
            ...pluralReport.execution.longestLoop!,
            steps: 1,
            toolCalls: 1,
        };
        pluralReport.tools.tools[0].count = 1;
        pluralReport.cache.misses = 3;
        pluralReport.delegated.totalSessions = 2;
        const pluralFacts = sessionHighlightFacts(translate, pluralReport);
        expect(
            pluralFacts.some((line) =>
                line.includes('Longest loop: Loop #2 ran 3m across 1 step and 1 tool call.'),
            ),
        ).toBe(true);
        expect(pluralFacts.some((line) => line.includes('bash (1 call).'))).toBe(true);
        expect(pluralFacts.some((line) => line.includes('Cache broke 3 times'))).toBe(true);
        expect(pluralFacts.some((line) => line.includes('2 delegated Sessions added'))).toBe(true);

        const notes = sessionCoverageNotes(translate, report);
        expect(notes.some((line) => line.includes('TTFT is not recorded by Grok'))).toBe(true);
        expect(notes.some((line) => line.includes('text size'))).toBe(true);
    });
});
