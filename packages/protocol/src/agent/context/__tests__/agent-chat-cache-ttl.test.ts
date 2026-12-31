import { describe, expect, it } from 'vitest';

import { agentChatContextReportSchema } from '../../agent-chat-context';
import {
    AgentChatCacheTtlTracker,
    CACHE_TTL_OBSERVE_MIN_TOKENS,
    classifyAgentChatCachePause,
    observeAgentChatCacheTtl,
    recordReportedAgentChatCacheTtl,
    resolveAgentChatCacheTtl,
} from '../agent-chat-cache-ttl';

const MINUTE = 60_000;

describe('classifyAgentChatCachePause', () => {
    it('classifies a large prompt with >= 75% cache hit as kept and a 0-read miss past 5m as gone', () => {
        expect(
            classifyAgentChatCachePause(
                {
                    previousPromptTokens: 80_000,
                    currentPromptTokens: 82_000,
                    cacheReadTokens: 80_000,
                    cacheWriteTokens: 2_000,
                },
                20 * MINUTE,
            ),
        ).toBe('kept');
        expect(
            classifyAgentChatCachePause(
                {
                    previousPromptTokens: 80_000,
                    currentPromptTokens: 82_000,
                    cacheReadTokens: 0,
                    cacheWriteTokens: 82_000,
                },
                20 * MINUTE,
            ),
        ).toBe('gone');
    });

    it('returns undefined for small prompts, partial prefix breaks, short misses, or missing telemetry', () => {
        expect(
            classifyAgentChatCachePause(
                {
                    previousPromptTokens: CACHE_TTL_OBSERVE_MIN_TOKENS - 1,
                    currentPromptTokens: CACHE_TTL_OBSERVE_MIN_TOKENS,
                    cacheReadTokens: CACHE_TTL_OBSERVE_MIN_TOKENS - 1,
                },
                20 * MINUTE,
            ),
        ).toBeUndefined();
        expect(
            classifyAgentChatCachePause(
                {
                    previousPromptTokens: 80_000,
                    currentPromptTokens: 82_000,
                    cacheReadTokens: 20_000,
                    cacheWriteTokens: 62_000,
                },
                20 * MINUTE,
            ),
        ).toBeUndefined();
        expect(
            classifyAgentChatCachePause(
                {
                    previousPromptTokens: 80_000,
                    currentPromptTokens: 82_000,
                    cacheReadTokens: 0,
                    cacheWriteTokens: 82_000,
                },
                4 * MINUTE,
            ),
        ).toBeUndefined();
        expect(
            classifyAgentChatCachePause(
                {
                    previousPromptTokens: 80_000,
                    currentPromptTokens: 82_000,
                    cacheReadTokens: 0,
                    cacheWriteTokens: 0,
                    hasCacheTelemetry: false,
                },
                20 * MINUTE,
            ),
        ).toBeUndefined();
        expect(
            classifyAgentChatCachePause(
                {
                    previousPromptTokens: 80_000,
                    currentPromptTokens: 82_000,
                    cacheReadTokens: 0,
                    cacheWriteTokens: 82_000,
                    samePrefix: false,
                },
                20 * MINUTE,
            ),
        ).toBeUndefined();
    });
});

describe('observeAgentChatCacheTtl and resolveAgentChatCacheTtl', () => {
    it('never overrides an explicitly reported TTL', () => {
        const reported = recordReportedAgentChatCacheTtl({ defaultMinutes: 60 }, 5);
        expect(resolveAgentChatCacheTtl(reported)).toEqual({ minutes: 5, source: 'reported' });
        expect(
            resolveAgentChatCacheTtl(observeAgentChatCacheTtl(reported, 90 * MINUTE, 'kept')),
        ).toEqual({ minutes: 5, source: 'reported' });
        expect(
            resolveAgentChatCacheTtl(observeAgentChatCacheTtl(reported, 20 * MINUTE, 'gone')),
        ).toEqual({ minutes: 5, source: 'reported' });
    });

    it('tightens a default TTL on a shorter miss and never inflates it on a longer miss', () => {
        const initial = { defaultMinutes: 60 };
        // Missing after 2 hours does not inflate a 60-minute default to 120 minutes.
        const longMiss = observeAgentChatCacheTtl(initial, 120 * MINUTE, 'gone');
        expect(resolveAgentChatCacheTtl(longMiss)).toEqual({ minutes: 60, source: 'default' });

        // Missing after 25 minutes proves the cache did not survive 60 minutes.
        const shortMiss = observeAgentChatCacheTtl(longMiss, 25 * MINUTE, 'gone');
        expect(resolveAgentChatCacheTtl(shortMiss)).toEqual({ minutes: 25, source: 'observed' });

        // A shorter miss tightens further.
        const tighter = observeAgentChatCacheTtl(shortMiss, 12 * MINUTE, 'gone');
        expect(resolveAgentChatCacheTtl(tighter)).toEqual({ minutes: 12, source: 'observed' });
    });

    it('extends past the default on a longer hit and clears a stale lower cold bound', () => {
        const tightened = observeAgentChatCacheTtl({ defaultMinutes: 60 }, 25 * MINUTE, 'gone');
        expect(resolveAgentChatCacheTtl(tightened)).toEqual({ minutes: 25, source: 'observed' });

        // A proven hit at 95 minutes invalidates the earlier 25-minute cold bound and raises TTL to 95.
        const extended = observeAgentChatCacheTtl(tightened, 95 * MINUTE, 'kept');
        expect(resolveAgentChatCacheTtl(extended)).toEqual({ minutes: 95, source: 'observed' });

        // A miss shorter than the proven warm lower bound is ignored.
        const ignored = observeAgentChatCacheTtl(extended, 40 * MINUTE, 'gone');
        expect(resolveAgentChatCacheTtl(ignored)).toEqual({ minutes: 95, source: 'observed' });
    });

    it('learns from pauses when no default is configured', () => {
        const kept = observeAgentChatCacheTtl({}, 45 * MINUTE, 'kept');
        expect(resolveAgentChatCacheTtl(kept)).toEqual({ minutes: 45, source: 'observed' });
        const gone = observeAgentChatCacheTtl({}, 20 * MINUTE, 'gone');
        expect(resolveAgentChatCacheTtl(gone)).toEqual({ minutes: 20, source: 'observed' });
    });
});

describe('AgentChatCacheTtlTracker', () => {
    it('tracks live pause hits and misses while skipping compactions, model switches, and multi-call tails', () => {
        const tracker = new AgentChatCacheTtlTracker(60);
        expect(
            tracker.observe({
                at: 0,
                model: 'gemini-4-neon',
                promptTokens: 80_000,
                cacheReadTokens: 0,
                cacheWriteTokens: 80_000,
            }),
        ).toEqual({ minutes: 60, source: 'default' });

        // A miss after 20 minutes with same model tightens TTL from 60 to 20.
        expect(
            tracker.observe({
                at: 20 * MINUTE,
                model: 'gemini-4-neon',
                promptTokens: 82_000,
                cacheReadTokens: 0,
                cacheWriteTokens: 82_000,
            }),
        ).toEqual({ minutes: 20, source: 'observed' });

        // Compaction clears the baseline so the next turn does not register as another miss.
        tracker.markCompacted();
        expect(
            tracker.observe({
                at: 30 * MINUTE,
                model: 'gemini-4-neon',
                promptTokens: 90_000,
                cacheReadTokens: 0,
                cacheWriteTokens: 90_000,
            }),
        ).toEqual({ minutes: 20, source: 'observed' });

        // A trailing call of a multi-tool turn (`canClassifyPause: false`) does not forge a kept reading.
        expect(
            tracker.observe({
                at: 110 * MINUTE,
                model: 'gemini-4-neon',
                promptTokens: 92_000,
                cacheReadTokens: 90_000,
                canClassifyPause: false,
            }),
        ).toEqual({ minutes: 20, source: 'observed' });

        // A genuine single-call hit after 90 minutes extends TTL to 90.
        expect(
            tracker.observe({
                at: 200 * MINUTE,
                model: 'gemini-4-neon',
                promptTokens: 94_000,
                cacheReadTokens: 92_000,
            }),
        ).toEqual({ minutes: 90, source: 'observed' });
    });

    it('accepts arbitrary positive integer cacheTtlMinutes in context reports', () => {
        const parsed = agentChatContextReportSchema.parse({
            generatedAt: 1_000,
            requests: [
                {
                    at: 1_000,
                    input: 100,
                    cacheRead: 80_000,
                    cacheWrite: 1_000,
                    output: 200,
                    cacheTtlMinutes: 25,
                },
            ],
            isHistoryTruncated: false,
            changes: [],
        });
        expect(parsed.requests[0].cacheTtlMinutes).toBe(25);
    });
});
