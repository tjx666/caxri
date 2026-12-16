import type { UsageLimit } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CaxriDatabase } from '../../db';
import { AgentUsageGuards } from '../usage-guard';

const T0 = Date.parse('2026-03-02T10:00:00.000Z');
const HOUR = 3_600_000;
const RESET = T0 + 48 * HOUR;

function reading(usedPercent: number, resetsAt = RESET): Pick<UsageLimit, 'windows' | 'credits'> {
    return {
        windows: [
            { windowMinutes: 300, usedPercent: 12, resetsAt: T0 + HOUR, scope: 'session' },
            { windowMinutes: 10_080, usedPercent, resetsAt, scope: 'weekly' },
        ],
    };
}

function harness(stored: Record<string, unknown> = {}) {
    const state = stored;
    const database = {
        getAppState: (key: string) => state[key],
        setAppState: (key: string, value: unknown) => {
            state[key] = value;
        },
    } as unknown as Pick<CaxriDatabase, 'getAppState' | 'setAppState'>;
    const write = vi.fn<StructuredLogger['write']>();
    let now = T0;
    const guards = new AgentUsageGuards({
        database,
        logger: { write } as unknown as StructuredLogger,
        now: () => now,
    });
    return {
        guards,
        state,
        write,
        outcomes: () => write.mock.calls.map((call) => call[2]?.fields?.outcome),
        advance: (ms: number) => {
            now += ms;
        },
    };
}

afterEach(() => {
    vi.useRealTimers();
});

describe('AgentUsageGuards', () => {
    it('arms at 99% of the weekly window and refuses requests with the reset time', () => {
        const { guards, outcomes } = harness();
        guards.observe('claude', reading(98.9));
        expect(guards.current('claude')).toBeUndefined();
        guards.observe('claude', reading(99));
        expect(guards.current('claude')).toEqual({
            provider: 'claude',
            window: 'weekly',
            usedPercent: 99,
            resetsAt: RESET,
            handoff: 'available',
        });
        expect(() => guards.assertAdmitted('claude', 'chat_send')).toThrow(
            expect.objectContaining({
                code: 'USAGE_LIMITED',
                details: { provider: 'claude', resetsAt: RESET },
            }),
        );
        expect(() => guards.assertAdmitted('codex', 'chat_send')).not.toThrow();
        expect(outcomes()).toEqual(['armed', 'refused']);
        guards.close();
    });

    it('does not arm while the account has usable credits and lifts once credits appear', () => {
        const { guards, outcomes } = harness();
        guards.observe('codex', {
            ...reading(99.5),
            credits: { unlimited: false, balance: 1250 },
        });
        expect(guards.current('codex')).toBeUndefined();

        guards.observe('codex', reading(99.5));
        expect(guards.current('codex')).toBeDefined();
        // The user bought credits in the same week: the account keeps working, so nothing is left to reserve.
        guards.observe('codex', { ...reading(99.5), credits: { unlimited: true } });
        expect(guards.current('codex')).toBeUndefined();
        expect(() => guards.assertAdmitted('codex', 'chat_send')).not.toThrow();

        // A spent balance protects the last percent again.
        guards.observe('codex', { ...reading(99.8), credits: { unlimited: false, balance: 0 } });
        expect(guards.current('codex')).toBeDefined();
        expect(outcomes()).toEqual(['armed', 'credits_available', 'armed']);
        guards.close();
    });

    it('stays armed on a lower reading of the same window and lifts for a later window', () => {
        const { guards, outcomes } = harness();
        guards.observe('codex', reading(99.4));
        // A rounded or older reading of the same week does not give the reserved budget back.
        guards.observe('codex', reading(97, RESET + 5 * 60_000));
        expect(guards.current('codex')).toBeDefined();
        guards.observe('codex', reading(3, RESET + 7 * 24 * HOUR));
        expect(guards.current('codex')).toBeUndefined();
        expect(outcomes()).toEqual(['armed', 'window_reset']);
        guards.close();
    });

    it('lifts for an earlier-resetting window below the guard, as after signing in to another account', () => {
        const { guards, outcomes } = harness();
        guards.observe('claude', reading(99.2));
        // The other account's week resets a day sooner than the guarded one.
        guards.observe('claude', reading(40, RESET - 24 * HOUR));
        expect(guards.current('claude')).toBeUndefined();
        expect(() => guards.assertAdmitted('claude', 'chat_send')).not.toThrow();
        // A stale reading of a week that already reset says nothing about the guard.
        guards.observe('claude', reading(99.2));
        guards.observe('claude', reading(40, T0 - 1));
        expect(guards.current('claude')).toBeDefined();
        expect(outcomes()).toEqual(['armed', 'window_changed', 'armed']);
        guards.close();
    });

    it('admits requests after a bypass until another window arms the guard again', () => {
        const { guards, outcomes, state } = harness();
        const listener = vi.fn();
        guards.subscribe(listener);
        guards.observe('claude', reading(99.5));
        guards.bypass('claude');
        expect(guards.current('claude')).toBeUndefined();
        expect(() => guards.assertAdmitted('claude', 'chat_send')).not.toThrow();
        expect(state.agentUsageGuards).toEqual([expect.objectContaining({ bypassed: true })]);
        expect(listener).toHaveBeenCalledTimes(2);

        // A later reading of the same window keeps the bypass; a second bypass does nothing.
        guards.observe('claude', reading(99.9, RESET + 60_000));
        guards.bypass('claude');
        expect(guards.current('claude')).toBeUndefined();
        expect(() => guards.claimHandoff('claude', 'terminal-1')).toThrow(
            expect.objectContaining({ code: 'CONFLICT' }),
        );

        // The next week at the guard arms it afresh.
        guards.observe('claude', reading(99.1, RESET + 7 * 24 * HOUR));
        expect(guards.current('claude')).toMatchObject({ handoff: 'available' });
        expect(outcomes()).toEqual(['armed', 'bypassed', 'armed']);
        guards.close();
    });

    it('keeps a bypass across a restart', () => {
        const first = harness();
        first.guards.observe('codex', reading(99.5));
        first.guards.bypass('codex');
        first.guards.close();
        const { guards } = harness(first.state);
        expect(guards.current('codex')).toBeUndefined();
        guards.observe('codex', reading(99.6));
        expect(guards.current('codex')).toBeUndefined();
        guards.close();
    });

    it('ignores a window that already reset and a reading without a weekly window', () => {
        const { guards } = harness();
        guards.observe('claude', reading(100, T0 - 1));
        guards.observe('claude', { windows: [{ windowMinutes: 300, usedPercent: 100 }] });
        expect(guards.current('claude')).toBeUndefined();
        guards.close();
    });

    it('lifts itself at resetsAt and tells subscribers', () => {
        vi.useFakeTimers({ now: T0 });
        const { guards, advance, outcomes } = harness();
        const listener = vi.fn();
        guards.subscribe(listener);
        guards.observe('claude', reading(99.5, T0 + HOUR));
        expect(listener).toHaveBeenCalledWith('claude');
        advance(HOUR);
        vi.advanceTimersByTime(HOUR);
        expect(guards.current('claude')).toBeUndefined();
        expect(listener).toHaveBeenCalledTimes(2);
        expect(outcomes()).toEqual(['armed', 'window_reset']);
        guards.close();
    });

    it('grants one hand-off per account and window, kept across a restart', () => {
        const first = harness();
        expect(() => first.guards.claimHandoff('claude', 'terminal-1')).toThrow(
            expect.objectContaining({ code: 'CONFLICT' }),
        );
        first.guards.observe('claude', reading(99.2));
        first.guards.claimHandoff('claude', 'terminal-1');
        expect(first.guards.current('claude')?.handoff).toBe('generating');
        expect(() => first.guards.claimHandoff('claude', 'terminal-2')).toThrow(
            expect.objectContaining({ code: 'CONFLICT' }),
        );
        first.guards.settleHandoff('claude', 'terminal-1', {
            status: 'generated',
            text: 'Next: finish the parser.',
            createdAt: T0,
        });
        first.guards.close();

        const restarted = harness(first.state);
        expect(restarted.guards.current('claude')?.handoff).toBe('used');
        expect(restarted.guards.document('claude', 'terminal-1')).toMatchObject({
            status: 'generated',
            text: 'Next: finish the parser.',
        });
        expect(restarted.guards.document('claude', 'terminal-2')).toBeUndefined();
        expect(() => restarted.guards.claimHandoff('claude', 'terminal-1')).toThrow(
            expect.objectContaining({ code: 'CONFLICT' }),
        );
        restarted.guards.close();
    });

    it('drops a stored record it cannot read instead of failing to start', () => {
        const { guards } = harness({ agentUsageGuards: 'corrupt' });
        expect(guards.current('claude')).toBeUndefined();
        guards.close();
    });
});

describe('AgentUsageGuards 5-hour guard of a model group (issue #4339)', () => {
    const FIVE = T0 + 2 * HOUR;
    const agy = (gemini: number, claude = 20, geminiReset = FIVE) => ({
        windows: [
            {
                windowMinutes: 300,
                usedPercent: gemini,
                resetsAt: geminiReset,
                scope: 'session' as const,
                group: 'Gemini',
            },
            {
                windowMinutes: 300,
                usedPercent: claude,
                resetsAt: FIVE,
                scope: 'session' as const,
                group: 'Claude & GPT',
            },
            {
                windowMinutes: 10_080,
                usedPercent: 40,
                resetsAt: RESET,
                scope: 'weekly' as const,
                group: 'Gemini',
            },
        ],
    });

    it('holds only the models of the group at 97% and stays for its window', () => {
        const { guards, outcomes } = harness();
        guards.observe('antigravity', agy(96.9));
        expect(guards.currentFor('antigravity', 'gemini-4-neon')).toBeUndefined();
        guards.observe('antigravity', agy(97.2));
        expect(guards.currentFor('antigravity', 'gemini-4-neon')).toEqual({
            provider: 'antigravity',
            window: 'session',
            group: 'Gemini',
            usedPercent: 97.2,
            resetsAt: FIVE,
            handoff: 'available',
        });
        expect(guards.currentFor('antigravity', 'claude-opus-5-5')).toBeUndefined();
        // The account-wide weekly guard does not see it.
        expect(guards.current('antigravity')).toBeUndefined();
        expect(() => guards.assertAdmitted('antigravity', 'chat_send', 'gemini-4-neon')).toThrow(
            expect.objectContaining({ code: 'USAGE_LIMITED' }),
        );
        expect(() =>
            guards.assertAdmitted('antigravity', 'chat_send', 'claude-opus-5-5'),
        ).not.toThrow();
        // A lower reading of the same window keeps the reserve.
        guards.observe('antigravity', agy(50));
        expect(guards.currentFor('antigravity', 'gemini-4-neon')).toBeDefined();
        // A reading of a later window lifts it.
        guards.observe('antigravity', agy(10, 20, FIVE + 5 * HOUR));
        expect(guards.currentFor('antigravity', 'gemini-4-neon')).toBeUndefined();
        expect(outcomes()).toEqual(['armed', 'refused', 'window_reset']);
        guards.close();
    });

    it('bypasses the group the Chat runs on and keeps the bypass across a restart', () => {
        const { guards, state } = harness();
        guards.observe('antigravity', agy(98));
        guards.bypass('antigravity', 'gemini-4-neon');
        expect(guards.currentFor('antigravity', 'gemini-4-neon')).toBeUndefined();
        guards.close();
        const restarted = harness(state);
        restarted.guards.observe('antigravity', agy(99));
        expect(restarted.guards.currentFor('antigravity', 'gemini-4-neon')).toBeUndefined();
        restarted.guards.close();
    });

    it('lifts at the window reset', () => {
        const { guards, advance } = harness();
        guards.observe('antigravity', agy(98));
        advance(2 * HOUR + 1);
        expect(guards.currentFor('antigravity', 'gemini-4-neon')).toBeUndefined();
        guards.close();
    });
});
