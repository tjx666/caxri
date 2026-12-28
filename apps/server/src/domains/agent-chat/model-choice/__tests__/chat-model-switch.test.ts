import type { AgentChatPatchOperation, AgentChatSnapshot } from '@caxri/protocol';
import { applyAgentChatOperation, emptyAgentChatSnapshot } from '@caxri/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ChatModelSwitchHost } from '../chat-model-switch';
import { continueChatWithModel } from '../chat-model-switch';

function createHarness() {
    let snapshot: AgentChatSnapshot = {
        ...emptyAgentChatSnapshot('terminal-1'),
        status: 'ready',
        model: 'gemini-4-neon',
        models: [
            { id: 'gemini-4-neon', displayName: 'Gemini 4 Neon', efforts: [] },
            { id: 'claude-opus-5-5', displayName: 'Claude Opus 5.5', efforts: [] },
        ],
        turns: [{ id: 'turn-1', status: 'interrupted', startedAt: 10, stoppedBy: 'usageGuard' }],
        commands: [{ name: 'compact', description: 'Compact context' }],
    };
    const phases: Array<string | undefined> = [];
    const logger = { write: vi.fn() };
    const configure = vi.fn(() => {
        phases.push(snapshot.modelSwitch?.phase);
        snapshot = { ...snapshot, model: 'claude-opus-5-5' };
        return Promise.resolve();
    });
    const continueAfterUsageLimit = vi.fn(() => Promise.resolve());
    const makeState = (readSnapshot: () => AgentChatSnapshot) => ({
        projection: {
            get snapshot() {
                return readSnapshot();
            },
        },
        followUps: {
            holdsBareCommand: () => false,
            logAbsorbed: () => {},
            mustWait: () => false,
            add: () => {},
        },
    });
    const initialState = makeState(() => snapshot);
    let activeState = initialState;
    let restartedSnapshot: AgentChatSnapshot | undefined;
    let restartedApplyCalls = 0;
    const states = {
        open: () => activeState,
        get: (id: string) => (id === 'terminal-1' ? activeState : undefined),
        apply: (_id: string, operations: AgentChatPatchOperation[]) => {
            if (restartedSnapshot) {
                restartedApplyCalls += 1;
                for (const operation of operations) {
                    restartedSnapshot = applyAgentChatOperation(restartedSnapshot, operation);
                }
                return;
            }
            for (const operation of operations) {
                snapshot = applyAgentChatOperation(snapshot, operation);
            }
            phases.push(snapshot.modelSwitch?.phase);
        },
        usageLimitWaits: { cancel: vi.fn() },
    };
    const deliver = vi.fn(
        async (
            _id: string,
            callback: (
                session: {
                    continueAfterUsageLimit: typeof continueAfterUsageLimit;
                    runCommand: () => Promise<void>;
                },
                current: typeof activeState,
            ) => Promise<void>,
        ) => {
            await callback(
                {
                    continueAfterUsageLimit,
                    runCommand: () => {
                        snapshot = {
                            ...snapshot,
                            operation: 'compacting',
                            activeTurnId: 'compact-1',
                            turns: [
                                ...snapshot.turns,
                                { id: 'compact-1', status: 'running', startedAt: 20 },
                            ],
                        };
                        return Promise.resolve();
                    },
                },
                activeState,
            );
        },
    );
    const host: ChatModelSwitchHost = {
        states: states as never,
        logger: logger as never,
        usage: {
            assertModel: vi.fn(),
            view: () => ({ window: 'session' }) as never,
        },
        deliver: deliver as never,
        configure,
        observeHumanInput: vi.fn(),
        now: () => 100,
    };
    return {
        host,
        logger,
        configure,
        continueAfterUsageLimit,
        phases,
        getSnapshot: () => restartedSnapshot ?? snapshot,
        getRestartedApplyCalls: () => restartedApplyCalls,
        restartChat: () => {
            restartedSnapshot = {
                ...emptyAgentChatSnapshot('terminal-1'),
                status: 'ready',
                model: 'gemini-4-neon',
                models: [
                    { id: 'gemini-4-neon', displayName: 'Gemini 4 Neon', efforts: [] },
                    { id: 'claude-opus-5-5', displayName: 'Claude Opus 5.5', efforts: [] },
                ],
            };
            activeState = makeState(() => restartedSnapshot!);
        },
        finishCompaction: (turn: AgentChatSnapshot['turns'][number]) => {
            snapshot = {
                ...snapshot,
                activeTurnId: undefined,
                operation: undefined,
                turns: snapshot.turns.map((candidate) =>
                    candidate.id === turn.id ? turn : candidate,
                ),
            };
        },
    };
}

afterEach(() => {
    vi.useRealTimers();
});

describe('continueChatWithModel', () => {
    it('returns once /compact is delivered, rejects concurrent calls, switches, and clears modelSwitch', async () => {
        vi.useFakeTimers();
        const harness = createHarness();

        await continueChatWithModel(harness.host, 'terminal-1', {
            model: 'claude-opus-5-5',
            compact: true,
        });

        expect(harness.getSnapshot().modelSwitch).toEqual({
            targetModel: 'claude-opus-5-5',
            targetModelLabel: 'Claude Opus 5.5',
            phase: 'compacting',
            startedAt: 100,
        });
        await expect(
            continueChatWithModel(harness.host, 'terminal-1', {
                model: 'claude-opus-5-5',
                compact: true,
            }),
        ).rejects.toMatchObject({ code: 'CONFLICT' });

        harness.finishCompaction({ id: 'compact-1', status: 'completed', startedAt: 20 });
        await vi.advanceTimersByTimeAsync(300);

        expect(harness.configure).toHaveBeenCalledWith('terminal-1', { model: 'claude-opus-5-5' });
        expect(harness.continueAfterUsageLimit).toHaveBeenCalledWith('modelSwitch');
        expect(harness.phases).toContain('compacting');
        expect(harness.phases).toContain('switching');
        expect(harness.getSnapshot().modelSwitch).toBeUndefined();
    });

    it('cancels without switching or adding an error notice when the user stops compaction', async () => {
        vi.useFakeTimers();
        const harness = createHarness();

        await continueChatWithModel(harness.host, 'terminal-1', {
            model: 'claude-opus-5-5',
            compact: true,
        });
        harness.finishCompaction({
            id: 'compact-1',
            status: 'interrupted',
            startedAt: 20,
            stoppedBy: 'user',
        });
        await vi.advanceTimersByTimeAsync(300);

        expect(harness.configure).not.toHaveBeenCalled();
        expect(harness.continueAfterUsageLimit).not.toHaveBeenCalled();
        expect(harness.getSnapshot().modelSwitch).toBeUndefined();
        expect(harness.getSnapshot().items).toEqual([]);
        expect(harness.logger.write).toHaveBeenCalledWith(
            'warn',
            expect.any(String),
            expect.objectContaining({
                fields: expect.objectContaining({
                    outcome: 'failed',
                    compaction: 'interrupted',
                    code: 'CANCELLED',
                }) as unknown,
            }),
        );
    });

    it('stops without switching or continuing when the Chat restarts during compaction', async () => {
        vi.useFakeTimers();
        const harness = createHarness();

        await continueChatWithModel(harness.host, 'terminal-1', {
            model: 'claude-opus-5-5',
            compact: true,
        });
        harness.restartChat();
        await vi.advanceTimersByTimeAsync(300);

        expect(harness.configure).not.toHaveBeenCalled();
        expect(harness.continueAfterUsageLimit).not.toHaveBeenCalled();
        expect(harness.getSnapshot().model).toBe('gemini-4-neon');
        expect(harness.getSnapshot().modelSwitch).toBeUndefined();
        expect(harness.getSnapshot().items).toEqual([]);
        expect(harness.getRestartedApplyCalls()).toBe(0);
    });
});
