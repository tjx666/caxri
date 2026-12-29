import { describe, expect, it } from 'vitest';

import { translate } from '../../../i18n';
import {
    agentChatAutoContinueLabel,
    agentChatUsageGuardDetailKey,
    agentChatUsageLimitHeadline,
    agentChatUsageLimitReset,
} from '../agent-chat-usage-limit';

const NOW = Date.parse('2026-10-19T12:00:00.000Z');
const HOUR = 3_600_000;

describe('agentChatUsageLimitHeadline', () => {
    it('names the window the provider used up', () => {
        expect(agentChatUsageLimitHeadline({ window: 'session' }, 'Claude Code', translate)).toBe(
            'Claude Code used up its 5-hour limit',
        );
        expect(agentChatUsageLimitHeadline({ window: 'weekly' }, 'Codex', translate)).toBe(
            'Codex used up its weekly limit',
        );
        expect(
            agentChatUsageLimitHeadline(
                { window: 'session', group: 'Gemini' },
                'Antigravity',
                translate,
            ),
        ).toBe('Gemini models used up their 5-hour limit');
        expect(agentChatUsageLimitHeadline({ window: 'unknown' }, 'Codex', translate)).toBe(
            'Codex used up its usage limit',
        );
    });

    it('names the window of the usage guard that stopped the turn', () => {
        expect(
            agentChatUsageLimitHeadline(
                { window: 'session', trigger: 'usageGuard' },
                'Antigravity',
                translate,
            ),
        ).toBe('Antigravity is close to its 5-hour limit, so Caxri stopped this turn');
        expect(
            agentChatUsageLimitHeadline(
                { window: 'weekly', trigger: 'usageGuard' },
                'Codex',
                translate,
            ),
        ).toBe('Codex is close to its weekly limit, so Caxri stopped this turn');
    });
});

describe('agentChatUsageGuardDetailKey', () => {
    it('keeps the compaction promise only while the 5-hour group has budget left and explains custom caps', () => {
        expect(
            translate(agentChatUsageGuardDetailKey({ window: 'session', usedPercent: 97.2 })),
        ).toBe(
            'Caxri paused new requests, keeping the rest to compact this conversation before switching models.',
        );
        expect(
            translate(agentChatUsageGuardDetailKey({ window: 'session', usedPercent: 100 })),
        ).toBe('Caxri paused new requests to these models.');
        expect(agentChatUsageGuardDetailKey({ window: 'weekly', usedPercent: 100 })).toBe(
            'chat.usageGuard.detail',
        );
        expect(
            agentChatUsageGuardDetailKey({
                provider: 'antigravity',
                group: 'Gemini',
                window: 'weekly',
                usedPercent: 99,
            }),
        ).toBe('chat.usageGuard.groupWeeklyDetail');
        expect(
            agentChatUsageGuardDetailKey({
                provider: 'claude',
                window: 'session',
                thresholdPercent: 80,
                usedPercent: 82,
            }),
        ).toBe('chat.usageGuard.customDetail');
        expect(
            agentChatUsageGuardDetailKey({
                provider: 'claude',
                window: 'weekly',
                thresholdPercent: 80,
                usedPercent: 100,
            }),
        ).toBe('chat.usageGuard.customDetailUsedUp');
    });
});

describe('agentChatUsageLimitReset', () => {
    it('reads the time to the reset, and nothing without one', () => {
        expect(agentChatUsageLimitReset({ resetsAt: NOW + 3 * HOUR }, NOW, translate)).toBe(
            'Resets\u{A0}in\u{A0}3h\u{A0}0m',
        );
        expect(agentChatUsageLimitReset({}, NOW, translate)).toBeUndefined();
        expect(agentChatUsageLimitReset({ resetsAt: NOW }, NOW, translate)).toBeUndefined();
    });
});

describe('agentChatAutoContinueLabel', () => {
    it('says a passed or imminent wait is continuing now', () => {
        expect(
            agentChatAutoContinueLabel(
                { status: 'waiting', at: NOW + 30_000 },
                NOW,
                'en',
                translate,
            ),
        ).toBe('Continuing automatically…');
    });

    it('states when a longer wait continues and how long that is', () => {
        const label = agentChatAutoContinueLabel(
            { status: 'waiting', at: NOW + 2 * HOUR },
            NOW,
            'en',
            translate,
        );
        expect(label).toMatch(/^Continues automatically at .+ \(in 2h 0m\)$/u);
    });

    it('explains why it never waited', () => {
        expect(
            agentChatAutoContinueLabel(
                { status: 'skipped', reason: 'attemptsUsed' },
                NOW,
                'en',
                translate,
            ),
        ).toBe('Stopped continuing automatically after 3 tries into the limit');
        expect(agentChatAutoContinueLabel({ status: 'missed' }, NOW, 'en', translate)).toBe(
            'The limit has reset',
        );
        const skipped = { status: 'skipped', reason: 'usageGuard' } as const;
        expect(agentChatAutoContinueLabel(skipped, NOW, 'en', translate)).toBe(
            "Won't continue automatically while weekly usage is at the guard",
        );
        expect(agentChatAutoContinueLabel(skipped, NOW, 'en', translate, 'session')).toBe(
            "Won't continue automatically while 5-hour usage is at the guard",
        );
        expect(
            agentChatAutoContinueLabel(
                { status: 'skipped', reason: 'usageGuard', guardWindow: 'session' },
                NOW,
                'en',
                translate,
                'weekly',
            ),
        ).toBe("Won't continue automatically while 5-hour usage is at the guard");
    });
});
