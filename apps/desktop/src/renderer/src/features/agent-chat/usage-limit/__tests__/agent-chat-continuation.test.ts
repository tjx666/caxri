import { describe, expect, it } from 'vitest';

import { translate } from '../../../../i18n';
import { agentChatSendBlock } from '../../composer/send/agent-chat-send-tooltip';
import {
    agentChatAutoContinueLabel,
    agentChatContinuationChoice,
    agentChatContinuationUnavailableLabel,
    agentChatUsageGuardDetailKey,
    agentChatUsageLimitHeadline,
} from '../agent-chat-continuation';

const NOW = Date.parse('2026-03-02T10:00:00.000Z');
const GUARD = {
    provider: 'claude',
    window: 'weekly',
    usedPercent: 99.4,
    resetsAt: NOW + 3_600_000,
} as const;

describe('agentChatContinuationChoice', () => {
    it('defaults to the first Agent that can take over and lists the others with why not', () => {
        const choice = agentChatContinuationChoice([
            { provider: 'claude', unavailable: 'current' },
            { provider: 'codex', unavailable: 'usageLimited', resetsAt: NOW + 7_200_000 },
            { provider: 'grok' },
        ]);
        expect(choice.primary).toBe('grok');
        // The Chat's own Agent is never a choice, not even a disabled one.
        expect(choice.targets.map(({ provider }) => provider)).toEqual(['codex', 'grok']);
        expect(
            choice.targets.map((target) =>
                agentChatContinuationUnavailableLabel(target, NOW, translate),
            ),
        ).toEqual(['Close to its weekly limit (resets in 2h)', undefined]);
        expect(
            agentChatContinuationUnavailableLabel(
                { provider: 'grok', unavailable: 'notInstalled' },
                NOW,
                translate,
            ),
        ).toBe('Not installed');
    });

    it('has no default when no other Agent can take over', () => {
        expect(
            agentChatContinuationChoice([
                { provider: 'claude', unavailable: 'current' },
                { provider: 'codex', unavailable: 'unsupported' },
            ]).primary,
        ).toBeUndefined();
    });
});

describe('agentChatUsageGuardDetailKey', () => {
    it('keeps the compaction promise only while the 5-hour group has budget left and explains custom caps', () => {
        expect(agentChatUsageGuardDetailKey({ window: 'session', usedPercent: 97.2 })).toBe(
            'agentChat.usageGuard.sessionDetail',
        );
        expect(
            translate(agentChatUsageGuardDetailKey({ window: 'session', usedPercent: 100 }), {
                reset: 'resets in 2h',
            }),
        ).toBe('Caxri paused new requests to these models (resets in 2h).');
        expect(agentChatUsageGuardDetailKey({ window: 'weekly', usedPercent: 100 })).toBe(
            'agentChat.usageGuard.detail',
        );
        expect(
            agentChatUsageGuardDetailKey({
                provider: 'antigravity',
                group: 'Gemini',
                window: 'weekly',
                usedPercent: 99,
            }),
        ).toBe('agentChat.usageGuard.groupWeeklyDetail');
        expect(
            agentChatUsageGuardDetailKey({
                provider: 'claude',
                window: 'session',
                thresholdPercent: 80,
                usedPercent: 82,
            }),
        ).toBe('agentChat.usageGuard.customDetail');
        expect(
            agentChatUsageGuardDetailKey({
                provider: 'claude',
                window: 'weekly',
                thresholdPercent: 80,
                usedPercent: 100,
            }),
        ).toBe('agentChat.usageGuard.customDetailUsedUp');
    });
});

describe('agentChatUsageLimitHeadline', () => {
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

    it('names the window the provider used up', () => {
        expect(agentChatUsageLimitHeadline({ window: 'session' }, 'Claude', translate)).toBe(
            'Claude used up its 5-hour limit',
        );
        expect(agentChatUsageLimitHeadline({ window: 'weekly' }, 'Codex', translate)).toBe(
            'Codex used up its weekly limit',
        );
        expect(agentChatUsageLimitHeadline({ window: 'unknown' }, 'Codex', translate)).toBe(
            'Codex used up its usage limit',
        );
    });
});

describe('agentChatSendBlock', () => {
    it('refuses a message while the account is at the usage guard', () => {
        expect(
            agentChatSendBlock(
                { status: 'ready', usageGuard: { ...GUARD, handoff: 'available' } },
                'running',
            ),
        ).toBe('usageGuard');
        expect(
            agentChatSendBlock(
                {
                    status: 'ready',
                    usageGuard: { ...GUARD, window: 'session', handoff: 'available' },
                },
                'running',
            ),
        ).toBe('sessionGuard');
        expect(agentChatSendBlock({ status: 'ready' }, 'running')).toBeUndefined();
    });
});

describe('agentChatAutoContinueLabel', () => {
    it('says when a waiting Chat continues, that it did, or why it will not', () => {
        expect(
            agentChatAutoContinueLabel({ status: 'waiting', at: NOW + 7_380_000 }, NOW, translate),
        ).toMatch(/^Continues automatically at .+ \(in 2h 3m\)$/u);
        expect(
            agentChatAutoContinueLabel({ status: 'waiting', at: NOW + 30_000 }, NOW, translate),
        ).toBe('Continuing automatically…');
        expect(
            agentChatAutoContinueLabel({ status: 'continued', at: NOW }, NOW, translate),
        ).toMatch(/^Continued automatically at /u);
        expect(agentChatAutoContinueLabel({ status: 'missed' }, NOW, translate)).toBe(
            'The limit has reset',
        );
        expect(
            agentChatAutoContinueLabel(
                { status: 'skipped', reason: 'attemptsUsed' },
                NOW,
                translate,
            ),
        ).toBe('Stopped continuing automatically after 3 tries into the limit');
        expect(
            agentChatAutoContinueLabel(
                { status: 'skipped', reason: 'resetTooFar' },
                NOW,
                translate,
            ),
        ).toBe("Won't continue automatically: the limit resets more than 24 hours from now");
    });

    it('names the window of the usage guard that skipped the wait', () => {
        const skipped = { status: 'skipped', reason: 'usageGuard' } as const;
        expect(agentChatAutoContinueLabel(skipped, NOW, translate)).toBe(
            "Won't continue automatically while the weekly limit is nearly reached",
        );
        expect(
            agentChatUsageLimitHeadline(
                { window: 'session', group: 'Gemini' },
                'Antigravity',
                translate,
            ),
        ).toBe('Gemini models used up their 5-hour limit');
        expect(agentChatAutoContinueLabel(skipped, NOW, translate, 'session')).toBe(
            "Won't continue automatically while the 5-hour limit is nearly reached",
        );
        expect(
            agentChatAutoContinueLabel(
                { status: 'skipped', reason: 'usageGuard', guardWindow: 'session' },
                NOW,
                translate,
                'weekly',
            ),
        ).toBe("Won't continue automatically while the 5-hour limit is nearly reached");
    });
});
