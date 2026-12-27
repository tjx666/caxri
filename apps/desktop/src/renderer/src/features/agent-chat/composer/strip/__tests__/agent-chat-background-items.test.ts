import type { AgentChatTask, AgentDelegationSession } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import {
    agentChatBackgroundItems,
    agentChatBackgroundRows,
    agentChatBackgroundSummaryItem,
    delegatedBackgroundItemId,
    delegatedBackgroundState,
    isAgentChatBackgroundHeaderless,
    splitAgentChatBackgroundItems,
} from '../agent-chat-background-items';

function entry(
    sessionId: string,
    overrides: Partial<AgentDelegationSession> = {},
): AgentDelegationSession {
    return {
        createdBySessionId: 'parent',
        relation: 'delegated',
        sessionId,
        status: 'running',
        ...overrides,
    };
}

function task(
    id: string,
    status: AgentChatTask['status'],
    overrides: Partial<AgentChatTask> = {},
): AgentChatTask {
    return {
        id,
        kind: 'agent',
        title: id,
        status,
        isBackground: true,
        canStop: true,
        startedAt: 100,
        ...overrides,
    };
}

const shell = (id: string, status: AgentChatTask['status'] = 'running') =>
    task(id, status, { kind: 'shell' });
const workflow = (id: string, status: AgentChatTask['status'] = 'running') =>
    task(id, status, { workflow: { phases: [] } as unknown as AgentChatTask['workflow'] });

const NONE = new Set<string>();
const ids = (items: ReadonlyArray<{ id: string }>) => items.map(({ id }) => id);

describe('delegatedBackgroundState', () => {
    it('asks for the user on a question, a failure, or an interruption', () => {
        expect(
            delegatedBackgroundState(
                entry('a', { failure: 'permission_required', status: 'blocked' }),
            ),
        ).toBe('attention');
        expect(
            delegatedBackgroundState(entry('a', { failure: 'provider_failed', status: 'failed' })),
        ).toBe('attention');
        expect(
            delegatedBackgroundState(entry('a', { failure: 'host_reset', status: 'failed' })),
        ).toBe('attention');
        expect(delegatedBackgroundState(entry('a', { status: 'interrupted' }))).toBe('attention');
    });

    it('keeps working tasks and drops settled ones', () => {
        expect(delegatedBackgroundState(entry('a', { status: 'launching' }))).toBe('live');
        expect(delegatedBackgroundState(entry('a', { status: 'collecting' }))).toBe('live');
        expect(delegatedBackgroundState(entry('a', { status: 'completed' }))).toBeUndefined();
        expect(
            delegatedBackgroundState(entry('a', { status: 'human_intervened' })),
        ).toBeUndefined();
        expect(
            delegatedBackgroundState(entry('a', { status: 'answer_unavailable' })),
        ).toBeUndefined();
        expect(
            delegatedBackgroundState(entry('a', { failure: 'caller_stopped', status: 'failed' })),
        ).toBeUndefined();
    });

    it('keeps a task completed in the running turn until that turn ends and can report it', () => {
        const done = entry('a', { createdAt: 200, status: 'completed' });
        expect(delegatedBackgroundState(done, 100)).toBe('unreported');
        expect(delegatedBackgroundState(done, 200)).toBe('unreported');
        // Delegated by an earlier turn, which already ended and could report it.
        expect(delegatedBackgroundState(done, 300)).toBeUndefined();
        // No turn runs.
        expect(delegatedBackgroundState(done, undefined)).toBeUndefined();
        expect(
            delegatedBackgroundState(
                entry('a', { createdAt: 200, status: 'human_intervened' }),
                100,
            ),
        ).toBeUndefined();
    });

    it('keeps a task whose answer could not be read until the running turn ends, like a completed one', () => {
        const unreadable = entry('a', { createdAt: 200, status: 'answer_unavailable' });
        expect(delegatedBackgroundState(unreadable, 100)).toBe('unreported');
        expect(delegatedBackgroundState(unreadable, 300)).toBeUndefined();
    });
});

describe('agentChatBackgroundItems', () => {
    it('lists rows that need the user first across kinds, then groups the rest as delegated, workflow, subagent, shell', () => {
        const items = agentChatBackgroundItems({
            delegated: [
                entry('running-child'),
                entry('asking-child', { failure: 'permission_required', status: 'blocked' }),
            ],
            dismissedIds: NONE,
            work: {
                failed: [shell('broken-shell', 'failed')],
                running: [shell('build'), task('reviewer', 'running'), workflow('verify')],
            },
        });
        expect(ids(items)).toEqual([
            'delegation:asking-child',
            'broken-shell',
            'delegation:running-child',
            'verify',
            'reviewer',
            'build',
        ]);
        expect(items.map(({ requiresUser }) => requiresUser)).toEqual([
            true,
            true,
            false,
            false,
            false,
            false,
        ]);
    });

    it('drops a dismissed delegated failure but never a question waiting on the user', () => {
        const failed = entry('failed-child', { failure: 'provider_failed', status: 'failed' });
        const asking = entry('asking-child', { failure: 'permission_required', status: 'blocked' });
        const items = agentChatBackgroundItems({
            delegated: [failed, asking, entry('done', { status: 'completed' })],
            dismissedIds: new Set([
                delegatedBackgroundItemId(failed),
                delegatedBackgroundItemId(asking),
            ]),
            work: undefined,
        });
        expect(ids(items)).toEqual(['delegation:asking-child']);
    });

    it('drops an interruption or failure once the Agent delegated the same kind of task to the same Agent again', () => {
        const review = {
            provider: 'antigravity',
            selection: { provider: 'antigravity', type: 'review' },
        } as const;
        const items = agentChatBackgroundItems({
            delegated: [
                entry('cut', {
                    ...review,
                    createdAt: 100,
                    failure: 'target_changed',
                    settledAt: 200,
                    status: 'interrupted',
                }),
                entry('broke', {
                    ...review,
                    createdAt: 210,
                    failure: 'provider_failed',
                    settledAt: 220,
                    status: 'failed',
                }),
                entry('rerun', { ...review, createdAt: 300 }),
                // Another Agent, or another kind of task, does not replace them.
                entry('other-agent', {
                    createdAt: 50,
                    failure: 'target_changed',
                    provider: 'codex',
                    selection: { provider: 'codex', type: 'review' },
                    settledAt: 60,
                    status: 'interrupted',
                }),
                entry('other-type', {
                    createdAt: 50,
                    failure: 'target_changed',
                    provider: 'antigravity',
                    selection: { provider: 'antigravity', type: 'second-opinion' },
                    settledAt: 60,
                    status: 'interrupted',
                }),
            ],
            dismissedIds: NONE,
            work: undefined,
        });
        expect(ids(items)).toEqual([
            'delegation:other-agent',
            'delegation:other-type',
            'delegation:rerun',
        ]);
    });

    it('keeps an interruption whose rerun started before it settled, and a question however many reruns follow', () => {
        const items = agentChatBackgroundItems({
            delegated: [
                entry('cut', {
                    createdAt: 100,
                    failure: 'target_changed',
                    provider: 'antigravity',
                    settledAt: 400,
                    status: 'interrupted',
                }),
                entry('asking', {
                    createdAt: 100,
                    failure: 'permission_required',
                    provider: 'antigravity',
                    status: 'blocked',
                }),
                entry('parallel', { createdAt: 300, provider: 'antigravity' }),
            ],
            dismissedIds: NONE,
            work: undefined,
        });
        expect(ids(items)).toEqual(['delegation:cut', 'delegation:asking', 'delegation:parallel']);
    });

    it('keys a delegated row by its delegation so a retry in the same Session surfaces again', () => {
        expect(delegatedBackgroundItemId({ delegationId: 'd2', sessionId: 's' })).toBe(
            'delegation:d2',
        );
        expect(delegatedBackgroundItemId({ sessionId: 's' })).toBe('delegation:s');
    });
});

describe('splitAgentChatBackgroundItems', () => {
    const OPENED_AT = 1000;
    const items = agentChatBackgroundItems({
        delegated: [
            entry('running-child'),
            entry('failed-earlier', {
                failure: 'provider_failed',
                settledAt: 10,
                status: 'failed',
            }),
            entry('cut-earlier', {
                failure: 'target_changed',
                settledAt: 10,
                status: 'interrupted',
            }),
            entry('reset-earlier', { failure: 'host_reset', settledAt: 20, status: 'failed' }),
            entry('cut-now', { failure: 'target_changed', settledAt: 2000, status: 'interrupted' }),
            entry('cut-undated', { status: 'interrupted' }),
        ],
        dismissedIds: NONE,
        work: { failed: [shell('broken', 'failed')], running: [shell('build')] },
    });

    it('moves interruptions that settled before the window opened out of the rows and counts the rest', () => {
        const { current, earlier, needsYouCount, runningCount } = splitAgentChatBackgroundItems(
            items,
            OPENED_AT,
        );
        expect(ids(earlier)).toEqual(['delegation:cut-earlier', 'delegation:reset-earlier']);
        // A real failure keeps its row (and its retry actions) however old it is; an undated interruption counts as now.
        expect(ids(current)).toEqual([
            'delegation:failed-earlier',
            'delegation:cut-now',
            'delegation:cut-undated',
            'broken',
            'delegation:running-child',
            'build',
        ]);
        expect({ needsYouCount, runningCount }).toEqual({ needsYouCount: 4, runningCount: 2 });
    });

    it('shows the earlier rows on request between the rows that need the user and the running work', () => {
        const { current, earlier } = splitAgentChatBackgroundItems(items, OPENED_AT);
        expect(agentChatBackgroundRows(current, earlier, false)).toEqual(current);
        const shown = ids(agentChatBackgroundRows(current, earlier, true));
        expect(shown.slice(4, 6)).toEqual(['delegation:cut-earlier', 'delegation:reset-earlier']);
        expect(shown.slice(6)).toEqual(['delegation:running-child', 'build']);
    });

    it('lists an unreported completed task without counting it as running or needing the user', () => {
        const { current, needsYouCount, runningCount } = splitAgentChatBackgroundItems(
            agentChatBackgroundItems({
                delegated: [
                    entry('reviewing', { createdAt: 200 }),
                    entry('reviewed', { createdAt: 200, status: 'completed' }),
                ],
                dismissedIds: NONE,
                runningTurnStartedAt: 100,
                work: undefined,
            }),
            OPENED_AT,
        );
        expect(ids(current)).toEqual(['delegation:reviewing', 'delegation:reviewed']);
        expect({ needsYouCount, runningCount }).toEqual({ needsYouCount: 0, runningCount: 1 });
    });

    it('marks the rows that need the user as only asking until one of them failed', () => {
        const asking = entry('asking', { failure: 'permission_required', status: 'blocked' });
        const split = (work?: { failed: AgentChatTask[]; running: AgentChatTask[] }) =>
            splitAgentChatBackgroundItems(
                agentChatBackgroundItems({ delegated: [asking], dismissedIds: NONE, work }),
                OPENED_AT,
            );
        expect(split().isNeedsYouOnlyAsking).toBe(true);
        expect(
            split({ failed: [shell('broken', 'failed')], running: [] }).isNeedsYouOnlyAsking,
        ).toBe(false);
        expect(splitAgentChatBackgroundItems(items, OPENED_AT).isNeedsYouOnlyAsking).toBe(false);
    });
});

describe('isAgentChatBackgroundHeaderless', () => {
    const OPENED_AT = 1000;
    const split = (...delegated: AgentDelegationSession[]) =>
        splitAgentChatBackgroundItems(
            agentChatBackgroundItems({
                delegated,
                dismissedIds: NONE,
                work: { failed: [], running: [shell('build')] },
            }),
            OPENED_AT,
        );

    it('drops the header for a lone row, which already says what the header would', () => {
        const { current, earlier } = split();
        expect(isAgentChatBackgroundHeaderless(current, earlier)).toBe(true);
    });

    it('keeps it for two rows, or for one beside interruptions from an earlier run that only the header counts', () => {
        const two = split(entry('child'));
        expect(isAgentChatBackgroundHeaderless(two.current, two.earlier)).toBe(false);
        const withEarlier = split(
            entry('cut', { failure: 'target_changed', settledAt: 10, status: 'interrupted' }),
        );
        expect(withEarlier.current).toHaveLength(1);
        expect(isAgentChatBackgroundHeaderless(withEarlier.current, withEarlier.earlier)).toBe(
            false,
        );
    });
});

describe('agentChatBackgroundSummaryItem', () => {
    it('prefers the first item needing the user, falls back to the newest running item, and skips settled rows', () => {
        expect(agentChatBackgroundSummaryItem([])).toBeUndefined();

        const settledOnly = agentChatBackgroundItems({
            delegated: [entry('done', { createdAt: 200, status: 'completed' })],
            dismissedIds: NONE,
            runningTurnStartedAt: 100,
            work: undefined,
        });
        expect(agentChatBackgroundSummaryItem(settledOnly)).toBeUndefined();

        const runningOnly = agentChatBackgroundItems({
            delegated: [],
            dismissedIds: NONE,
            work: { failed: [], running: [shell('first'), shell('latest')] },
        });
        expect(agentChatBackgroundSummaryItem(runningOnly)?.id).toBe('latest');

        const withAttention = agentChatBackgroundItems({
            delegated: [
                entry('asking', { failure: 'permission_required', status: 'blocked' }),
                entry('done', { createdAt: 200, status: 'completed' }),
            ],
            dismissedIds: NONE,
            runningTurnStartedAt: 100,
            work: { failed: [shell('broken', 'failed')], running: [shell('latest')] },
        });
        expect(agentChatBackgroundSummaryItem(withAttention)?.id).toBe('delegation:asking');
    });
});
