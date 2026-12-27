import type { AgentChatPatchOperation, UsageLimit } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import { ChatUsageLimitWaits } from '../continuation/chat-usage-limit-waits';
import type { UsageLimitNotice } from '../continuation/usage-continuation-stamp';
import {
    observeUsageLimitWaits,
    stampUsageContinuations,
} from '../continuation/usage-continuation-stamp';

const NOW = 1_800_000_000_000;
const HOUR_MS = 3_600_000;

function waits(
    options: {
        isGuarded?: boolean;
        guardWindow?: 'session' | 'weekly';
        isEnabled?: boolean;
        now?: () => number;
    } = {},
) {
    let stored: unknown;
    const write = vi.fn();
    const onChange = vi.fn();
    const subject = new ChatUsageLimitWaits({
        database: {
            getAppState: () => stored as never,
            setAppState: (_key, value) => {
                stored = value;
            },
            getTerminal: () => ({ sessionId: 'session-1', surface: 'chat' }) as never,
            getSession: () => ({}) as never,
        },
        logger: { write } as never,
        settings: () => ({ 'agentChat.autoContinueAtUsageLimit': options.isEnabled ?? true }),
        isUsageGuarded: () => options.isGuarded ?? false,
        usageGuardWindow: () => options.guardWindow,
        onChange,
        now: options.now ?? (() => NOW),
        random: () => 1,
    });
    return { subject, write, onChange, stored: () => stored };
}

function notice(turnId: string, resetsAt: number | undefined): UsageLimitNotice {
    return {
        id: `${turnId}:error`,
        turnId,
        type: 'notice',
        kind: 'error',
        message: "You've hit your limit",
        usageLimit: { window: 'session', ...(resetsAt !== undefined && { resetsAt }) },
    };
}

describe('ChatUsageLimitWaits', () => {
    it('waits for a reset within a day, plus the stagger', () => {
        const { subject, stored } = waits();
        subject.observeFailure('terminal-1', 'claude', notice('turn-1', NOW + 2 * HOUR_MS));
        expect(subject.stateOf('terminal-1', 'turn-1')).toEqual({
            status: 'waiting',
            at: NOW + 2 * HOUR_MS + 120_000,
        });
        expect(subject.stateOf('terminal-1', 'turn-0')).toBeUndefined();
        expect(stored()).toEqual([expect.objectContaining({ turnId: 'turn-1', attempt: 1 })]);
    });

    it('reports when a Chat waits and tells Clients each time that changes', () => {
        const { subject, onChange } = waits();
        expect(subject.waitingAt('terminal-1')).toBeUndefined();
        subject.observeFailure('terminal-1', 'claude', notice('turn-1', NOW + HOUR_MS));
        expect(subject.waitingAt('terminal-1')).toBe(NOW + HOUR_MS + 120_000);
        expect(onChange).toHaveBeenCalledWith('terminal-1');
        onChange.mockClear();
        subject.cancel('terminal-1', 'cancelled');
        expect(subject.waitingAt('terminal-1')).toBeUndefined();
        expect(onChange).toHaveBeenCalledWith('terminal-1');
    });

    it('does not report a wait that was skipped', () => {
        const { subject } = waits();
        subject.observeFailure('terminal-1', 'claude', notice('turn-1', undefined));
        expect(subject.waitingAt('terminal-1')).toBeUndefined();
    });

    it.each([
        ['resetUnknown', undefined, false],
        ['resetUnknown', NOW - 1, false],
        ['resetTooFar', NOW + 25 * HOUR_MS, false],
        ['usageGuard', NOW + HOUR_MS, true],
    ] as const)('records why it skips: %s', (reason, resetsAt, isGuarded) => {
        const { subject, write } = waits({ isGuarded });
        subject.observeFailure('terminal-1', 'codex', notice('turn-1', resetsAt));
        expect(subject.stateOf('terminal-1', 'turn-1')).toEqual({ status: 'skipped', reason });
        expect(write).toHaveBeenCalledWith('info', 'usage.auto_continue', {
            fields: expect.objectContaining({ outcome: 'skipped', reason }) as unknown,
        });
        expect(subject.replayNotice('terminal-1')).toBeUndefined();
    });

    it('retires an earlier notice when a later turn fails on the limit before it continued', () => {
        const { subject } = waits();
        const items: UsageLimitNotice[] = [];
        const apply = vi.fn((_terminalId: string, operations: AgentChatPatchOperation[]) => {
            for (const operation of operations)
                if (operation.op === 'upsertItem') {
                    const index = items.findIndex((item) => item.id === operation.item.id);
                    items[index] = operation.item as UsageLimitNotice;
                }
        });
        subject.attach({
            states: { get: () => ({ projection: { snapshot: { items } } }), apply } as never,
            deliver: vi.fn(),
        });
        // Background work woke the provider twice while the limit held; each wake failed a turn on it.
        for (const turnId of ['turn-1', 'turn-2']) {
            const failed = notice(turnId, NOW + HOUR_MS);
            items.push({
                ...failed,
                usageLimit: { ...failed.usageLimit, autoContinue: { status: 'waiting', at: NOW } },
            });
            subject.observeFailure('terminal-1', 'claude', failed);
        }
        expect(items[0].usageLimit).toEqual({
            window: 'session',
            resetsAt: NOW + HOUR_MS,
            superseded: true,
        });
        expect(items[1].usageLimit.superseded).toBeUndefined();
        expect(subject.stateOf('terminal-1', 'turn-2')?.status).toBe('waiting');

        // Re-upserting the retired notice never arms its wait again.
        const observeFailure = vi.fn();
        observeUsageLimitWaits([{ op: 'upsertItem', item: items[0] }], false, {
            observeFailure,
        } as never);
        expect(observeFailure).not.toHaveBeenCalled();
    });

    it('retires every earlier notice, also one whose wait a message ended, but keeps a continued one', () => {
        const { subject } = waits();
        const items: UsageLimitNotice[] = [
            {
                ...notice('turn-0', NOW - HOUR_MS),
                usageLimit: {
                    window: 'session',
                    autoContinue: { status: 'continued', at: NOW - HOUR_MS },
                },
            },
            notice('turn-1', NOW + HOUR_MS),
        ];
        const apply = vi.fn((_terminalId: string, operations: AgentChatPatchOperation[]) => {
            for (const operation of operations)
                if (operation.op === 'upsertItem') {
                    const index = items.findIndex((item) => item.id === operation.item.id);
                    items[index] = operation.item as UsageLimitNotice;
                }
        });
        subject.attach({
            states: { get: () => ({ projection: { snapshot: { items } } }), apply } as never,
            deliver: vi.fn(),
        });
        subject.observeFailure('terminal-1', 'claude', notice('turn-1', NOW + HOUR_MS));
        // The user's next message ends the wait and drops the record; that turn fails on the limit again.
        subject.cancel('terminal-1', 'userInput');
        items.push(notice('turn-2', NOW + HOUR_MS));
        subject.observeFailure('terminal-1', 'claude', notice('turn-2', NOW + HOUR_MS));

        expect(items.map((item) => item.usageLimit.superseded)).toEqual([
            undefined,
            true,
            undefined,
        ]);
    });

    it('re-plans a skipped wait when the same turn reports its reset later', () => {
        const { subject } = waits();
        subject.observeFailure('terminal-1', 'codex', notice('turn-1', undefined));
        subject.observeFailure('terminal-1', 'codex', notice('turn-1', NOW + HOUR_MS));
        expect(subject.stateOf('terminal-1', 'turn-1')?.status).toBe('waiting');
    });

    it('stops after the attempt cap when each continuation fails into the limit again', () => {
        const { subject } = waits();
        let previous: string | undefined;
        for (let attempt = 1; attempt <= 4; attempt += 1) {
            const turnId = `turn-${attempt}`;
            if (previous) {
                // What a fired wait leaves behind; the next failure continues its count.
                const record = (
                    subject as unknown as { records: Map<string, { autoContinue: unknown }> }
                ).records.get('terminal-1')!;
                record.autoContinue = { status: 'continued', at: NOW };
            }
            subject.observeFailure('terminal-1', 'claude', notice(turnId, NOW + HOUR_MS));
            previous = turnId;
        }
        expect(subject.stateOf('terminal-1', 'turn-3')).toBeUndefined();
        expect(subject.stateOf('terminal-1', 'turn-4')).toEqual({
            status: 'skipped',
            reason: 'attemptsUsed',
        });
    });

    it('keeps why a wait was skipped when the same notice is seen again', () => {
        const { subject } = waits();
        subject.observeFailure('terminal-1', 'codex', notice('turn-1', NOW + 25 * HOUR_MS));
        subject.observeFailure('terminal-1', 'codex', notice('turn-1', NOW + 25 * HOUR_MS));
        expect(subject.stateOf('terminal-1', 'turn-1')).toEqual({
            status: 'skipped',
            reason: 'resetTooFar',
        });
    });

    it('sends nothing when the wait is cancelled while the plan limits are read', async () => {
        let clock = NOW;
        let stored: unknown;
        const subject = new ChatUsageLimitWaits({
            database: {
                getAppState: () => stored as never,
                setAppState: (_key, value) => {
                    stored = value;
                },
                getTerminal: () => ({ sessionId: 'session-1', surface: 'chat' }) as never,
                getSession: () => ({}) as never,
            },
            logger: { write: vi.fn() } as never,
            settings: () => ({ 'agentChat.autoContinueAtUsageLimit': true }),
            isUsageGuarded: () => false,
            now: () => clock,
            random: () => 0,
        });
        const continueAfterUsageLimit = vi.fn(() => Promise.resolve());
        const session = {
            continueAfterUsageLimit,
            readPlanLimits: () => {
                subject.cancel('terminal-1', 'userInput');
                return Promise.resolve({ windows: [] });
            },
        };
        const state = {
            followUps: { mustWait: () => false },
            projection: { snapshot: { requests: [], items: [], queue: [] } },
        };
        subject.attach({
            states: { get: () => {} } as never,
            deliver: (_terminalId, deliver) => deliver(session as never, state as never),
        });
        subject.observeFailure('terminal-1', 'claude', notice('turn-1', NOW + HOUR_MS));
        clock = NOW + HOUR_MS + 60_000;
        await subject.sweep();
        expect(continueAfterUsageLimit).not.toHaveBeenCalled();
        expect(subject.stateOf('terminal-1', 'turn-1')).toBeUndefined();
    });

    it('continues at once when a spent reset credit resets the limit it was waiting out', async () => {
        const { subject } = waits();
        const continueAfterUsageLimit = vi.fn(() => Promise.resolve());
        const session = {
            continueAfterUsageLimit,
            readPlanLimits: () => Promise.resolve({ windows: [] }),
        };
        const state = {
            followUps: { mustWait: () => false },
            projection: { snapshot: { requests: [], items: [], queue: [] } },
        };
        subject.attach({
            states: { get: () => {} } as never,
            deliver: (_terminalId, deliver) => deliver(session as never, state as never),
        });
        subject.observeFailure('terminal-1', 'codex', notice('turn-1', NOW + 2 * HOUR_MS));
        await subject.sweep();
        expect(continueAfterUsageLimit).not.toHaveBeenCalled();

        subject.limitsReset('terminal-1');
        await subject.sweep();
        expect(continueAfterUsageLimit).toHaveBeenCalledOnce();
        expect(subject.stateOf('terminal-1', 'turn-1')).toEqual({ status: 'continued', at: NOW });
    });

    it('continues when a reset credit is spent while a due wait reads its limits', async () => {
        const clock = { now: NOW };
        const { subject } = waits({ now: () => clock.now });
        const continueAfterUsageLimit = vi.fn(() => Promise.resolve());
        const reading = Promise.withResolvers<{ windows: UsageLimit['windows'] }>();
        const readPlanLimits = vi.fn(() => reading.promise);
        const session = { continueAfterUsageLimit, readPlanLimits };
        const state = {
            followUps: { mustWait: () => false },
            projection: { snapshot: { requests: [], items: [], queue: [] } },
        };
        subject.attach({
            states: { get: () => {} } as never,
            deliver: (_terminalId, deliver) => deliver(session as never, state as never),
        });
        subject.observeFailure('terminal-1', 'codex', notice('turn-1', NOW + HOUR_MS));
        clock.now = NOW + HOUR_MS + 120_000;
        const sweep = subject.sweep();
        await vi.waitFor(() => expect(readPlanLimits).toHaveBeenCalled());

        subject.limitsReset('terminal-1');
        // Read before the credit landed, the reading still shows the 5-hour window used up.
        const stale = {
            usedPercent: 100,
            resetsAt: clock.now + HOUR_MS,
            scope: 'session' as const,
        };
        reading.resolve({ windows: [{ windowMinutes: 300, ...stale }] });
        await sweep;
        expect(continueAfterUsageLimit).toHaveBeenCalledOnce();
        expect(subject.stateOf('terminal-1', 'turn-1')).toMatchObject({ status: 'continued' });
    });

    it('leaves a weekly-guard wait and a Chat with no wait alone when a reset credit is spent', () => {
        const { subject } = waits();
        subject.limitsReset('terminal-1');
        subject.observeGuardStop('terminal-1', 'codex', 'turn-1', NOW + 2 * HOUR_MS);
        subject.limitsReset('terminal-1');
        expect(subject.waitingAt('terminal-1')).toBe(NOW + 2 * HOUR_MS + 120_000);
    });

    it('does not arm again for a notice whose wait was cancelled, nor while the setting is off', () => {
        const { subject } = waits();
        subject.observeFailure('terminal-1', 'claude', notice('turn-1', NOW + HOUR_MS));
        subject.cancel('terminal-1', 'cancelled', 'turn-1');
        subject.observeFailure('terminal-1', 'claude', notice('turn-1', NOW + HOUR_MS));
        expect(subject.stateOf('terminal-1', 'turn-1')).toBeUndefined();

        const off = waits({ isEnabled: false });
        off.subject.observeFailure('terminal-1', 'claude', notice('turn-1', NOW + HOUR_MS));
        expect(off.subject.stateOf('terminal-1', 'turn-1')).toBeUndefined();
    });
});

describe('ChatUsageLimitWaits for a turn the weekly guard stopped', () => {
    it('waits for the guard to reset even though the guard is armed', () => {
        const { subject, write, onChange } = waits({ isGuarded: true });
        subject.observeGuardStop('terminal-1', 'claude', 'turn-1', NOW + 2 * HOUR_MS);
        const at = NOW + 2 * HOUR_MS + 120_000;
        expect(subject.guardWait('terminal-1')).toEqual({
            turnId: 'turn-1',
            autoContinue: { status: 'waiting', at },
        });
        expect(subject.waitingAt('terminal-1')).toBe(at);
        expect(onChange).toHaveBeenCalledWith('terminal-1');
        expect(write).toHaveBeenCalledWith('info', 'usage.auto_continue', {
            fields: expect.objectContaining({
                window: 'weekly',
                trigger: 'usageGuard',
                outcome: 'waiting',
            }) as unknown,
        });
        // The guard card carries the wait while the guard holds; the turn's notice comes when it lifts.
        expect(subject.replayNotice('terminal-1')).toBeUndefined();
    });

    it('shows the notice on a replay once the guard lifted', () => {
        const { subject } = waits();
        subject.observeGuardStop('terminal-1', 'codex', 'turn-1', NOW + HOUR_MS);
        expect(subject.replayNotice('terminal-1')).toMatchObject({
            id: 'turn-1:error',
            usageLimit: { window: 'weekly', trigger: 'usageGuard' },
        });
    });

    it('does not wait for a reset beyond a day, and repeats of the same stop change nothing', () => {
        const { subject, write } = waits({ isGuarded: true });
        subject.observeGuardStop('terminal-1', 'claude', 'turn-1', NOW + 25 * HOUR_MS);
        subject.observeGuardStop('terminal-1', 'claude', 'turn-1', NOW + HOUR_MS);
        expect(subject.guardWait('terminal-1')?.autoContinue).toEqual({
            status: 'skipped',
            reason: 'resetTooFar',
        });
        expect(write).toHaveBeenCalledTimes(1);
    });

    it('does not wait while the setting is off', () => {
        const { subject } = waits({ isEnabled: false });
        subject.observeGuardStop('terminal-1', 'claude', 'turn-1', NOW + HOUR_MS);
        expect(subject.guardWait('terminal-1')).toBeUndefined();
    });

    it('leaves a 5-hour failure on an armed guard skipped and preserves the guard window', () => {
        const { subject } = waits({ isGuarded: true, guardWindow: 'session' });
        subject.observeFailure('terminal-1', 'claude', notice('turn-1', NOW + HOUR_MS));
        expect(subject.stateOf('terminal-1', 'turn-1')).toEqual({
            status: 'skipped',
            reason: 'usageGuard',
            guardWindow: 'session',
        });
        expect(subject.guardWait('terminal-1')).toBeUndefined();
    });

    it('ends the wait when the guard lifts into queued messages, and keeps it otherwise', () => {
        const queued = waits();
        queued.subject.attach({
            states: {
                get: () => ({
                    projection: { snapshot: { items: [], queue: [{ id: 'q', kind: 'message' }] } },
                }),
            } as never,
            deliver: () => Promise.resolve(),
        });
        queued.subject.observeGuardStop('terminal-1', 'claude', 'turn-1', NOW + HOUR_MS);
        queued.subject.guardLifted('terminal-1', true);
        expect(queued.subject.guardWait('terminal-1')).toBeUndefined();
        expect(queued.write).toHaveBeenCalledWith('info', 'usage.auto_continue', {
            fields: expect.objectContaining({
                outcome: 'cancelled',
                reason: 'queueResumed',
            }) as unknown,
        });

        const idle = waits();
        idle.subject.observeGuardStop('terminal-1', 'claude', 'turn-1', NOW + HOUR_MS);
        idle.subject.guardLifted('terminal-1', false);
        expect(idle.subject.guardWait('terminal-1')?.autoContinue.status).toBe('waiting');
    });

    it('drops observed turn memory on close even with no active wait record, and on shutdown', async () => {
        const closed = waits();
        closed.subject.observeFailure('terminal-1', 'claude', notice('turn-1', NOW + HOUR_MS));
        closed.subject.cancel('terminal-1', 'cancelled');
        // Without closing, the same turn stays suppressed so replaying the notice does not re-arm it.
        closed.subject.observeFailure('terminal-1', 'claude', notice('turn-1', NOW + HOUR_MS));
        expect(closed.subject.waitingAt('terminal-1')).toBeUndefined();

        closed.subject.cancel('terminal-1', 'closed');
        closed.subject.observeFailure('terminal-1', 'claude', notice('turn-1', NOW + HOUR_MS));
        expect(closed.subject.waitingAt('terminal-1')).toBe(NOW + HOUR_MS + 120_000);

        closed.subject.cancel('terminal-1', 'cancelled');
        await closed.subject.close();
        closed.subject.observeFailure('terminal-1', 'claude', notice('turn-1', NOW + HOUR_MS));
        expect(closed.subject.waitingAt('terminal-1')).toBe(NOW + HOUR_MS + 120_000);
    });
});

describe('stampUsageContinuations', () => {
    const operation = (item: UsageLimitNotice): AgentChatPatchOperation => ({
        op: 'upsertItem',
        item,
    });

    it('stamps, replaces, and removes the automatic continuation', () => {
        const waiting = { status: 'waiting', at: NOW } as const;
        const [stamped] = stampUsageContinuations(
            [operation(notice('turn-1', NOW))],
            () => {},
            () => waiting,
        );
        expect(stamped).toMatchObject({ item: { usageLimit: { autoContinue: waiting } } });

        const [removed] = stampUsageContinuations(
            [stamped],
            () => {},
            () => {},
        );
        expect(removed).toMatchObject({ item: { usageLimit: { window: 'session' } } });
        expect(
            removed.op === 'upsertItem' &&
                removed.item.type === 'notice' &&
                removed.item.usageLimit?.autoContinue,
        ).toBeUndefined();
    });

    it('leaves a batch it does not change as it is', () => {
        const operations = [operation(notice('turn-1', NOW))];
        expect(
            stampUsageContinuations(
                operations,
                () => {},
                () => {},
            ),
        ).toBe(operations);
    });
});
