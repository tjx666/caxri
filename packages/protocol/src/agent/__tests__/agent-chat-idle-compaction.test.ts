import { describe, expect, it } from 'vitest';

import { usageLimitedUntil } from '../../domain/usage-contract';
import { agentChatIdleCompactionAt } from '../agent-chat-usage';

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

    it('compacts Antigravity from 150k before the cache expires, and at once from 180k', () => {
        const at = (totalTokens: number, isEagerSkipped?: boolean) =>
            agentChatIdleCompactionAt(
                { ...usage, totalTokens },
                'antigravity',
                undefined,
                isEagerSkipped,
            );
        expect(at(149_999)).toBeUndefined();
        expect(at(150_000)).toBe(respondedAt + 54 * 60_000);
        expect(at(179_999)).toBe(respondedAt + 54 * 60_000);
        expect(at(180_000)).toBe(respondedAt);
        // A compaction that still left the context that large waits for the cache instead of compacting again.
        expect(at(200_000, true)).toBe(respondedAt + 54 * 60_000);
        // Claude and Grok Build have no eager threshold.
        expect(agentChatIdleCompactionAt({ ...usage, totalTokens: 500_000 }, 'claude')).toBe(
            respondedAt + 54 * 60_000,
        );
    });

    it('moves an eager compaction past a used-up plan limit that resets before the cache expires', () => {
        const eager = { ...usage, totalTokens: 200_000 };
        const hold = { lastResponseAt: respondedAt, resetsAt: respondedAt + 10 * 60_000 };
        expect(agentChatIdleCompactionAt(eager, 'antigravity', hold)).toBe(hold.resetsAt + 30_000);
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
