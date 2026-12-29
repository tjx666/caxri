import { describe, expect, it } from 'vitest';

import type { UsageLimit } from '../../domain/usage-contract.js';
import {
    agentChatUsageGuardOffer,
    CREDITS_NOTICE_DISMISS_MS,
    sessionGuardWindows,
    weeklyCreditsNotice,
    weeklyCreditsWindow,
    weeklyUsageGuardWindow,
    weeklyUsageGuardWindows,
} from '../agent-usage-continuation.js';

const NOW = Date.parse('2026-10-28T12:00:00.000Z');
const resetsAt = NOW + 2 * 86_400_000;
const GUARD = {
    provider: 'claude',
    window: 'weekly',
    usedPercent: 99.4,
    resetsAt: NOW + 3_600_000,
} as const;

const limit = (usedPercent: number, credits?: UsageLimit['credits']): UsageLimit => ({
    provider: 'codex',
    observedAt: NOW,
    windows: [{ windowMinutes: 10_080, usedPercent, resetsAt, scope: 'weekly' }],
    ...(credits && { credits }),
});

describe('weeklyCreditsNotice', () => {
    it('shows at the guard while the account has usable credits, where the guard stays off', () => {
        const atGuard = limit(99.2, { unlimited: false, balance: 1250 });
        expect(weeklyUsageGuardWindow(atGuard, NOW)).toBeUndefined();
        expect(weeklyCreditsNotice(atGuard, NOW)).toEqual({
            usedPercent: 99.2,
            resetsAt,
            credits: { unlimited: false, balance: 1250 },
        });
    });

    it('gives way to the guard without credits and stays away below the guard', () => {
        const spent = limit(99.2, { unlimited: false, balance: 0 });
        expect(weeklyCreditsNotice(spent, NOW)).toBeUndefined();
        expect(weeklyUsageGuardWindow(spent, NOW)).toEqual({ usedPercent: 99.2, resetsAt });
        expect(weeklyCreditsNotice(limit(80, { unlimited: true }), NOW)).toBeUndefined();
    });

    it('honors a custom weekly cap below 99 even when usable credits are present', () => {
        const atCustomCap = limit(85, { unlimited: false, balance: 1250 });
        expect(weeklyUsageGuardWindows(atCustomCap, NOW, 99)).toEqual([]);
        expect(weeklyUsageGuardWindows(atCustomCap, NOW, 80)).toEqual([
            { usedPercent: 85, resetsAt },
        ]);
        expect(weeklyUsageGuardWindows(atCustomCap, NOW, null)).toEqual([]);
    });

    it('stays hidden for a day after a dismissal, while the window still counts as on credits', () => {
        const dismissed = {
            ...limit(99.5, { unlimited: true }),
            creditsNoticeDismissedAt: NOW - 60_000,
        };
        expect(weeklyCreditsNotice(dismissed, NOW)).toBeUndefined();
        expect(weeklyCreditsWindow(dismissed, NOW)).toBeDefined();
        expect(
            weeklyCreditsNotice(dismissed, NOW - 60_000 + CREDITS_NOTICE_DISMISS_MS),
        ).toBeDefined();
    });
});

describe('agentChatUsageGuardOffer', () => {
    it('offers the one hand-off only while the lease is free and the provider can still answer', () => {
        expect(agentChatUsageGuardOffer({ ...GUARD, handoff: 'available' }, true)).toEqual({
            generate: true,
            used: false,
            compactAndSwitch: false,
            switchOnly: false,
        });
        // At 100% the provider refuses the turn, which would spend the lease on nothing.
        expect(
            agentChatUsageGuardOffer({ ...GUARD, usedPercent: 100, handoff: 'available' }, true)
                .generate,
        ).toBe(false);
        expect(agentChatUsageGuardOffer({ ...GUARD, handoff: 'available' }, false).generate).toBe(
            false,
        );
    });

    it('says the lease is gone when another Chat on the account took it', () => {
        expect(agentChatUsageGuardOffer({ ...GUARD, handoff: 'used' }, true)).toEqual({
            generate: false,
            used: true,
            compactAndSwitch: false,
            switchOnly: false,
        });
        expect(
            agentChatUsageGuardOffer(
                {
                    ...GUARD,
                    handoff: 'used',
                    document: { status: 'generated', text: 'Next', createdAt: NOW },
                },
                true,
            ),
        ).toEqual({ generate: false, used: false, compactAndSwitch: false, switchOnly: false });
    });
});

describe('5-hour guard of a model group (issue #4339)', () => {
    const OPUS = { model: 'claude-opus-5-5', displayName: 'Claude Opus 5.5' };

    it('offers compact-and-switch for grouped 5-hour and weekly guards while another group has room', () => {
        const session = {
            ...GUARD,
            window: 'session',
            group: 'Gemini',
            usedPercent: 97.5,
            handoff: 'available',
        } as const;
        expect(agentChatUsageGuardOffer({ ...session, switchModel: OPUS }, true)).toEqual({
            generate: false,
            used: false,
            compactAndSwitch: true,
            switchOnly: false,
        });
        expect(agentChatUsageGuardOffer(session, true).compactAndSwitch).toBe(false);
        // A group already at 100% refuses the compaction too, so the card only switches.
        expect(
            agentChatUsageGuardOffer({ ...session, usedPercent: 100, switchModel: OPUS }, true),
        ).toMatchObject({ compactAndSwitch: false, switchOnly: true });
        expect(
            agentChatUsageGuardOffer(
                { ...session, window: 'weekly', usedPercent: 80, switchModel: OPUS },
                true,
            ),
        ).toEqual({
            generate: false,
            used: false,
            compactAndSwitch: true,
            switchOnly: false,
        });
        // An ungrouped 5-hour guard (Claude or Codex custom cap) offers neither hand-off nor model switch.
        expect(
            agentChatUsageGuardOffer(
                { ...GUARD, window: 'session', usedPercent: 80, handoff: 'available' },
                true,
            ),
        ).toEqual({
            generate: false,
            used: false,
            compactAndSwitch: false,
            switchOnly: false,
        });
    });

    it('matches grouped and ungrouped 5-hour windows against the supplied threshold', () => {
        const window = (
            group: string | undefined,
            usedPercent: number,
            reset = NOW + 3_600_000,
        ) => ({
            windowMinutes: 300,
            usedPercent,
            resetsAt: reset,
            scope: 'session' as const,
            ...(group && { group }),
        });
        expect(
            sessionGuardWindows(
                {
                    windows: [
                        window('Gemini', 97.2),
                        window('Claude & GPT', 40),
                        window(undefined, 99),
                        window('Gemini', 99, NOW - 1),
                        { ...window('Gemini', 99), scope: 'weekly' },
                    ],
                },
                NOW,
            ),
        ).toEqual([
            { group: 'Gemini', usedPercent: 97.2, resetsAt: NOW + 3_600_000 },
            { usedPercent: 99, resetsAt: NOW + 3_600_000 },
        ]);
        expect(sessionGuardWindows({ windows: [window(undefined, 99)] }, NOW, null)).toEqual([]);
        expect(sessionGuardWindows({ windows: [window(undefined, 80)] }, NOW, 80)).toEqual([
            { usedPercent: 80, resetsAt: NOW + 3_600_000 },
        ]);
    });
});
