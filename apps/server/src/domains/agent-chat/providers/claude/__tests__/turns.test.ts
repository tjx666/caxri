import type { SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import type { AgentChatItem, AgentChatSnapshot, AgentChatTask } from '@caxri/protocol';
import { applyAgentChatOperation, emptyAgentChatSnapshot } from '@caxri/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AgentChatSessionHost, ChatLifecycleEvent } from '../../../chat-provider';
import { chatTextDigest } from '../../../chat-turn-answer';
import { ClaudeSteers } from '../prompt-queue';
import { ClaudeTurns } from '../turns';

function backgroundTask(fields: Partial<AgentChatTask> = {}): AgentChatTask {
    return {
        id: 'task-1',
        kind: 'agent',
        title: 'Trace a flow',
        status: 'running',
        isBackground: true,
        canStop: true,
        ...fields,
    };
}

function harness() {
    let snapshot: AgentChatSnapshot = emptyAgentChatSnapshot('terminal-1');
    const events: ChatLifecycleEvent[] = [];
    const host = {
        read: () => snapshot,
        apply: (operations) => {
            snapshot = operations.reduce(applyAgentChatOperation, snapshot);
        },
        lifecycle: (event) => events.push(event),
        onTurnFinished: () => {},
    } as Pick<AgentChatSessionHost, 'apply' | 'lifecycle' | 'onTurnFinished' | 'read'>;
    const steers = new ClaudeSteers((operations) => host.apply(operations));
    const turns = new ClaudeTurns({
        host: host as AgentChatSessionHost,
        bindSession: () => 'agent-session',
        sessionId: () => 'agent-session',
        steers,
        settleRequests: () => {},
    });
    const setTasks = (tasks: AgentChatTask[]) => host.apply([{ op: 'state', state: { tasks } }]);
    return { events, host, setTasks, steers, turns };
}

function result(queued = 0): SDKResultMessage {
    return {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'Done',
        queued_turn_count: queued,
    } as unknown as SDKResultMessage;
}

function redirect(id: string): AgentChatItem {
    return {
        id,
        type: 'userMessage',
        text: 'Use the other API',
        turnId: 'turn-1',
    };
}

const finishes = (events: ChatLifecycleEvent[]) =>
    events.filter((event) => event.phase === 'turnFinished');

describe('ClaudeTurns redirect hold', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('keeps the turn open when its result comes before Claude Code takes a redirect in', () => {
        const { events, host, steers, turns } = harness();
        turns.begin('turn-1');
        steers.hold(redirect('redirect-1'), { exactTurnId: 'turn-1' });

        turns.finish(result());
        turns.onSessionState('running');
        turns.onSessionState('idle');
        expect(host.read().activeTurnId).toBe('turn-1');
        expect(finishes(events)).toEqual([]);

        // Claude Code runs the redirect next: its echo, then the result of the turn it ran.
        turns.onSessionState('running');
        steers.onReplay('redirect-1');
        turns.finish(result());
        expect(host.read().activeTurnId).toBeUndefined();
        expect(finishes(events)).toEqual([
            expect.objectContaining({ agentTurnId: 'turn-1', phase: 'turnFinished' }),
        ]);
    });

    it('ends the turn and releases the redirect once Claude Code never runs it', () => {
        vi.useFakeTimers();
        const { events, host, steers, turns } = harness();
        turns.begin('turn-1');
        host.apply([
            {
                op: 'upsertItem',
                item: steers.hold(redirect('redirect-1'), { exactTurnId: 'turn-1' }),
            },
        ]);

        turns.finish(result());
        vi.advanceTimersByTime(9_999);
        expect(finishes(events)).toEqual([]);

        vi.advanceTimersByTime(1);
        expect(finishes(events)).toHaveLength(1);
        expect(steers.isAwaitingRedirect).toBe(false);
        expect(host.read().items.find((item) => item.id === 'redirect-1')).not.toHaveProperty(
            'isAwaitingAgent',
        );
    });

    it('never holds a Stop or an ordinary steer', () => {
        const stopped = harness();
        stopped.turns.begin('turn-1');
        stopped.steers.hold(redirect('redirect-1'), { exactTurnId: 'turn-1' });
        stopped.turns.isInterruptRequested = true;
        stopped.turns.finish(result());
        expect(finishes(stopped.events)).toHaveLength(1);

        const steered = harness();
        steered.turns.begin('turn-1');
        steered.steers.hold(redirect('steer-1'));
        steered.turns.finish(result());
        expect(finishes(steered.events)).toHaveLength(1);
    });
});

describe('ClaudeTurns background work', () => {
    it('reports a finished turn as waiting while a background subagent still runs', () => {
        const { events, setTasks, turns } = harness();
        turns.begin('turn-1');
        setTasks([backgroundTask()]);
        turns.onSessionState('running');
        turns.onSessionState('idle');

        expect(events.at(-1)).toEqual({
            phase: 'turnFinished',
            agentSessionId: 'agent-session',
            agentTurnId: 'turn-1',
            agentBackgroundWork: true,
            agentBackgroundDrainReported: true,
        });
    });

    it('reports the plain finish once the work drains without a new turn', () => {
        const { events, setTasks, turns } = harness();
        turns.begin('turn-1');
        setTasks([backgroundTask()]);
        turns.onSessionState('running');
        turns.onSessionState('idle');

        turns.onTasksChanged();
        expect(events).toHaveLength(2);

        setTasks([backgroundTask({ status: 'completed' })]);
        turns.onTasksChanged();
        turns.onTasksChanged();
        expect(events.slice(2)).toEqual([
            { phase: 'turnFinished', agentSessionId: 'agent-session', agentTurnId: 'turn-1' },
        ]);
    });

    it('leaves the finish to the resumed turn when Claude Code wakes itself', () => {
        const { events, setTasks, turns } = harness();
        turns.begin('turn-1');
        setTasks([backgroundTask()]);
        turns.onSessionState('running');
        turns.onSessionState('idle');

        turns.onSessionState('running');
        setTasks([backgroundTask({ status: 'completed' })]);
        turns.onTasksChanged();

        expect(events.filter((event) => event.phase === 'turnFinished')).toHaveLength(1);
        expect(events.at(-1)?.phase).toBe('turnStarted');
    });

    it.each([
        ['a background shell', backgroundTask({ kind: 'shell', title: 'Watch CI' })],
        ['a foreground subagent', backgroundTask({ isBackground: false })],
    ])('reports a plain finish while only %s runs', (_label, task) => {
        const { events, setTasks, turns } = harness();
        turns.begin('turn-1');
        setTasks([task]);
        turns.onSessionState('running');
        turns.onSessionState('idle');

        expect(events.at(-1)).toEqual({
            phase: 'turnFinished',
            agentSessionId: 'agent-session',
            agentTurnId: 'turn-1',
        });
    });

    it('releases the wait once only background shells remain', () => {
        const { events, setTasks, turns } = harness();
        turns.begin('turn-1');
        const shell = backgroundTask({ id: 'shell-1', kind: 'shell', title: 'Watch CI' });
        setTasks([backgroundTask(), shell]);
        turns.onSessionState('running');
        turns.onSessionState('idle');
        expect(events.at(-1)).toHaveProperty('agentBackgroundWork', true);

        setTasks([backgroundTask({ status: 'completed' }), shell]);
        turns.onTasksChanged();

        expect(events.at(-1)).toEqual({
            phase: 'turnFinished',
            agentSessionId: 'agent-session',
            agentTurnId: 'turn-1',
        });
    });
});

describe('ClaudeTurns delegation digests', () => {
    it('digests the prompt at turn start and the final answer at turn end', () => {
        const { events, host, turns } = harness();
        turns.begin('turn-1', { isOwnPrompt: true, prompt: 'Read the task.' });
        expect(events[0]).toEqual({
            phase: 'turnStarted',
            agentSessionId: 'agent-session',
            agentTurnId: 'turn-1',
            agentPromptDigest: chatTextDigest('Read the task.'),
        });

        host.apply([
            {
                op: 'upsertItem',
                item: {
                    id: 'a-1',
                    type: 'agentMessage',
                    text: 'Draft',
                    turnId: 'turn-1',
                    streaming: false,
                },
            },
            {
                op: 'upsertItem',
                item: {
                    id: 'a-2',
                    type: 'agentMessage',
                    text: 'Answer',
                    turnId: 'turn-1',
                    streaming: false,
                },
            },
        ]);
        turns.onSessionState('running');
        turns.onSessionState('idle');

        expect(events.at(-1)).toEqual({
            phase: 'turnFinished',
            agentSessionId: 'agent-session',
            agentTurnId: 'turn-1',
            agentResponseDigest: chatTextDigest('Answer'),
        });
    });

    it('omits both digests for a turn without a known prompt or answer', () => {
        const { events, turns } = harness();
        turns.begin('turn-1');
        turns.onSessionState('running');
        turns.onSessionState('idle');

        expect(events[0]).not.toHaveProperty('agentPromptDigest');
        expect(events.at(-1)).not.toHaveProperty('agentResponseDigest');
    });
});

describe('ClaudeTurns goal', () => {
    const goalSet = {
        type: 'assistant',
        uuid: 'goal',
        local_command_run: { command: 'goal', args: 'Green CI' },
        local_command_source: '<local-command-stdout>Goal set: Green CI</local-command-stdout>',
    };

    it('keeps the goal when its turn completes with no recorded outcome', async () => {
        const { host, turns } = harness();
        turns.begin('turn-1');
        turns.goals.applyFeedback(goalSet);
        expect(host.read().goal).toMatchObject({ objective: 'Green CI', pausable: false });
        const goals: unknown[] = [];
        const { apply } = host;
        host.apply = (operations) => {
            for (const operation of operations)
                if (operation.op === 'state' && 'goal' in operation.state)
                    goals.push(operation.state.goal);
            apply(operations);
        };
        turns.onSessionState('running');
        turns.onSessionState('idle');
        // The transcript look ends with one write of the goal, which keeps it pursued.
        await vi.waitFor(() => expect(goals).toHaveLength(1), { timeout: 3_000 });
        expect(goals[0]).toMatchObject({ objective: 'Green CI', status: 'active' });
    });

    it('keeps the goal through an interrupt and while background work will wake Claude Code', () => {
        const { host, setTasks, turns } = harness();
        turns.begin('turn-1');
        turns.goals.applyFeedback(goalSet);
        turns.isInterruptRequested = true;
        turns.onSessionState('running');
        turns.onSessionState('idle');
        expect(host.read().goal).toMatchObject({ status: 'active' });

        turns.begin('turn-2');
        setTasks([backgroundTask()]);
        turns.onSessionState('running');
        turns.onSessionState('idle');
        expect(host.read().goal).toMatchObject({ status: 'active' });
    });
});
