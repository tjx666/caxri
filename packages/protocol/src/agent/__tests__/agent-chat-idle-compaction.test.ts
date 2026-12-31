import { describe, expect, it } from 'vitest';

import { usageLimitedUntil } from '../../domain/usage-contract';
import { agentChatIdleCompactionAt, agentChatIdleCompactionFloor } from '../agent-chat-usage';

const respondedAt = 1_000_000;
const usage = { totalTokens: 80_000, cacheTtlMinutes: 60, lastResponseAt: respondedAt };

describe('agentChatIdleCompactionAt', () => {
    it('is 54 minutes into a one-hour cache for a large Claude or Grok Build context', () => {
        expect(agentChatIdleCompactionAt(usage, 'claude')).toBe(respondedAt + 54 * 60_000);
        expect(agentChatIdleCompactionAt(usage, 'grok')).toBe(respondedAt + 54 * 60_000);
    });

    it('never applies to Codex, a short cache, a small context, or a Chat with no response', () => {
        expect(agentChatIdleCompactionAt(usage, 'codex')).toBeUndefined();
        expect(agentChatIdleCompactionAt(usage, undefined)).toBeUndefined();
        expect(
            agentChatIdleCompactionAt({ ...usage, cacheTtlMinutes: 5 }, 'claude'),
        ).toBeUndefined();
        expect(
            agentChatIdleCompactionAt({ ...usage, totalTokens: 79_999 }, 'claude'),
        ).toBeUndefined();
        expect(
            agentChatIdleCompactionAt({ totalTokens: 250_000, cacheTtlMinutes: 60 }, 'claude'),
        ).toBeUndefined();
        expect(agentChatIdleCompactionAt(undefined, 'claude')).toBeUndefined();
    });

    it('compacts Antigravity from 150k before the cache expires, with no eager turn-end compaction', () => {
        const at = (totalTokens: number) =>
            agentChatIdleCompactionAt({ ...usage, totalTokens }, 'antigravity');
        expect(at(149_999)).toBeUndefined();
        expect(at(150_000)).toBe(respondedAt + 54 * 60_000);
        expect(at(180_000)).toBe(respondedAt + 54 * 60_000);
        expect(at(250_000)).toBe(respondedAt + 54 * 60_000);
        expect(agentChatIdleCompactionAt({ ...usage, totalTokens: 500_000 }, 'claude')).toBe(
            respondedAt + 54 * 60_000,
        );
    });

    it('moves past a used-up plan limit that resets before the cache expires, and drops one that resets later', () => {
        const minute = 60_000;
        const hold = (resetMinutes: number, lastResponseAt = respondedAt) => ({
            lastResponseAt,
            resetsAt: respondedAt + resetMinutes * minute,
        });
        // A reset before the usual due time changes nothing.
        expect(agentChatIdleCompactionAt(usage, 'claude', hold(30))).toBe(
            respondedAt + 54 * minute,
        );
        expect(agentChatIdleCompactionAt(usage, 'claude', hold(56))).toBe(
            respondedAt + 56 * minute + 30_000,
        );
        expect(agentChatIdleCompactionAt(usage, 'claude', hold(59.6))).toBeUndefined();
        expect(agentChatIdleCompactionAt(usage, 'claude', hold(90))).toBeUndefined();
        // A hold recorded for an earlier response no longer applies once the Chat replied again.
        expect(agentChatIdleCompactionAt(usage, 'claude', hold(90, respondedAt - minute))).toBe(
            respondedAt + 54 * minute,
        );
    });

    it('honors price-derived idleCompactionMinTokens and skips models with no cache discount', () => {
        expect(agentChatIdleCompactionFloor('claude')).toBe(80_000);
        expect(agentChatIdleCompactionFloor('grok')).toBe(80_000);
        expect(agentChatIdleCompactionFloor('antigravity')).toBe(150_000);
        expect(agentChatIdleCompactionFloor('codex')).toBeUndefined();

        // A model whose price breakeven is 100k does not compact at 90k, and compacts from 100k on.
        expect(
            agentChatIdleCompactionAt(
                { ...usage, totalTokens: 90_000, idleCompactionMinTokens: 100_000 },
                'grok',
            ),
        ).toBeUndefined();
        expect(
            agentChatIdleCompactionAt(
                { ...usage, totalTokens: 100_000, idleCompactionMinTokens: 100_000 },
                'grok',
            ),
        ).toBe(respondedAt + 54 * 60_000);

        // `null` signals no cache discount: idle compaction never runs even for a huge context.
        expect(
            agentChatIdleCompactionAt(
                { ...usage, totalTokens: 500_000, idleCompactionMinTokens: null },
                'claude',
            ),
        ).toBeUndefined();
    });
});

describe('usageLimitedUntil', () => {
    const now = 1_000_000;
    const window = (usedPercent: number, resetsAt?: number, scope?: 'session' | 'weekly') => ({
        windowMinutes: 300,
        usedPercent,
        ...(resetsAt !== undefined && { resetsAt }),
        ...(scope && { scope }),
    });

    it('is the latest reset of a used-up window', () => {
        expect(
            usageLimitedUntil(
                { windows: [window(100, now + 10, 'session'), window(100, now + 20, 'weekly')] },
                now,
            ),
        ).toBe(now + 20);
        expect(
            usageLimitedUntil(
                { windows: [window(100, now + 10, 'session'), window(100, now + 20, 'weekly')] },
                now,
                'session',
            ),
        ).toBe(now + 10);
    });

    it('lets a request through below 100%, after the reset, on credits, or without a reading', () => {
        expect(usageLimitedUntil({ windows: [window(99, now + 10)] }, now)).toBeUndefined();
        expect(usageLimitedUntil({ windows: [window(100, now)] }, now)).toBeUndefined();
        expect(usageLimitedUntil({ windows: [window(100)] }, now)).toBeUndefined();
        expect(
            usageLimitedUntil(
                { windows: [window(100, now + 10)], credits: { unlimited: false, balance: 5 } },
                now,
            ),
        ).toBeUndefined();
        expect(usageLimitedUntil(undefined, now)).toBeUndefined();
        expect(
            usageLimitedUntil({ windows: [window(100, now + 10)] }, now, 'weekly'),
        ).toBeUndefined();
    });

    it('judges model groups apart: limited only while every group is used up', () => {
        const grouped = (group: string, usedPercent: number, resetsAt: number) => ({
            ...window(usedPercent, resetsAt, 'session'),
            group,
        });
        expect(
            usageLimitedUntil(
                {
                    windows: [
                        grouped('Gemini', 100, now + 10),
                        grouped('Claude & GPT', 40, now + 30),
                    ],
                },
                now,
            ),
        ).toBeUndefined();
        expect(
            usageLimitedUntil(
                {
                    windows: [
                        grouped('Gemini', 100, now + 10),
                        grouped('Claude & GPT', 100, now + 30),
                    ],
                },
                now,
            ),
        ).toBe(now + 10);
    });

    it('narrows model groups to the Chat model when one matches', () => {
        const grouped = (group: string, usedPercent: number, resetsAt: number) => ({
            ...window(usedPercent, resetsAt, 'session'),
            group,
        });
        const geminiExhausted = {
            windows: [grouped('Gemini', 100, now + 10), grouped('Claude & GPT', 40, now + 30)],
        };
        expect(usageLimitedUntil(geminiExhausted, now, undefined, 'gemini-4-neon')).toBe(now + 10);
        expect(
            usageLimitedUntil(geminiExhausted, now, undefined, 'claude-sonnet-4-6'),
        ).toBeUndefined();
        // An ungrouped account-wide window still applies alongside a matched group, and an unmatched model falls back.
        expect(
            usageLimitedUntil(
                {
                    windows: [
                        grouped('Gemini', 100, now + 10),
                        window(50, now + 20, 'weekly'),
                        grouped('Claude & GPT', 20, now + 30),
                    ],
                },
                now,
                undefined,
                'gemini-4-neon',
            ),
        ).toBe(now + 10);
        expect(usageLimitedUntil(geminiExhausted, now, undefined, 'unknown-model')).toBeUndefined();
    });
});
