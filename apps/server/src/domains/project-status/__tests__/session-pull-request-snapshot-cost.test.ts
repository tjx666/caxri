import type { TerminalRecord } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import type { ExternalStatusRunner } from '../../external-status/index';
import { ExternalStatusCliError } from '../../external-status/index';
import { SessionPullRequestService } from '../session-pull-requests';
import {
    gitSummary,
    session,
    temporaryDirectory,
    testLogger,
} from './session-pull-requests.fixture';

const SESSION_COUNT = 300;

function terminalRecord(index: number, agentSessionId = `agent-${index}`): TerminalRecord {
    return {
        id: `terminal-${index}`,
        sessionId: `session-${index}`,
        kind: 'claude',
        provider: 'claude',
        cwd: '/project',
        agentSessionId,
    } as unknown as TerminalRecord;
}

async function buildService(
    terminals: () => TerminalRecord[],
    sessionCount: number,
    summary = vi.fn(() => Promise.resolve(gitSummary('main'))),
    options?: {
        listTerminalsBySessionIds?: (sessionIds: readonly string[]) => TerminalRecord[];
        sessions?: Array<ReturnType<typeof session>>;
    },
) {
    const home = await temporaryDirectory('caxri-session-pr-snapshot-home-');
    const sessions =
        options?.sessions ??
        Array.from({ length: sessionCount }, (_, index) =>
            session({ id: `session-${index}`, primaryAgentTerminalId: `terminal-${index}` }),
        );
    const getTerminal = vi.fn((id: string) => terminals().find((terminal) => terminal.id === id));
    const listTerminals = vi.fn(terminals);
    const listTerminalsBySessionIds = options?.listTerminalsBySessionIds
        ? vi.fn(options.listTerminalsBySessionIds)
        : undefined;
    const runner: ExternalStatusRunner = () =>
        Promise.reject(new ExternalStatusCliError('gh', 'other', 'no pull requests found'));
    const service = new SessionPullRequestService(
        {
            getSession: (id) => sessions.find((candidate) => candidate.id === id),
            getTerminal,
            listTerminals,
            ...(listTerminalsBySessionIds && { listTerminalsBySessionIds }),
            listVisibleSessions: () => sessions,
        },
        {
            originFacts: {
                githubRepository: () => Promise.resolve({ owner: 'example', repo: 'example' }),
            },
            summary,
        },
        await testLogger(),
        runner,
        {
            agentEnvironment: { homeDirectory: home, variables: {} },
            load: { shouldDefer: () => true },
        },
    );
    return { getTerminal, listTerminals, listTerminalsBySessionIds, service, summary };
}

describe('session pull request snapshot cost', () => {
    it('reads Terminals once per snapshot instead of once per Session', async () => {
        const terminals = Array.from({ length: SESSION_COUNT }, (_, index) =>
            terminalRecord(index),
        );
        const { getTerminal, listTerminals, service } = await buildService(
            () => terminals,
            SESSION_COUNT,
        );
        await service.refresh();

        getTerminal.mockClear();
        listTerminals.mockClear();
        service.snapshot();

        expect(getTerminal).not.toHaveBeenCalled();
        expect(listTerminals).toHaveBeenCalledTimes(1);
    });

    it('does not re-resolve a settled Session on a repeated snapshot', async () => {
        const terminals = [terminalRecord(0)];
        const { service, summary } = await buildService(() => terminals, 1);
        await service.refresh();
        const lookups = summary.mock.calls.length;

        service.snapshot();
        await service.refresh();
        expect(summary.mock.calls.length).toBe(lookups);
    });

    it('discards the projection when the Session binds another Agent', async () => {
        let terminals = [terminalRecord(0, 'agent-a')];
        const { service } = await buildService(() => terminals, 1);
        await service.refresh();
        const settled = service as unknown as { sessions: Map<string, { context: string }> };
        const before = settled.sessions.get('session-0')?.context;

        terminals = [terminalRecord(0, 'agent-b')];
        // The stored entry belongs to the old Agent's transcript, so the snapshot treats the Session as unresolved and
        // sweeps it again, which replaces the context.
        service.snapshot();
        await service.refresh();

        expect(settled.sessions.get('session-0')?.context).not.toBe(before);
    });

    it('uses listTerminalsBySessionIds and skips retired children of archived hosts', async () => {
        const now = Date.now();
        const sessions = [
            session({ id: 'archived-host', archivedAt: now, primaryAgentTerminalId: 't-host' }),
            session({
                id: 'retired-delegated',
                createdBySessionId: 'archived-host',
                createdByRelation: 'delegated',
                primaryAgentTerminalId: 't-retired',
            }),
            session({
                id: 'running-delegated',
                createdBySessionId: 'archived-host',
                createdByRelation: 'delegated',
                agentActivityState: 'running',
                primaryAgentTerminalId: 't-running',
            }),
            session({
                id: 'pinned-delegated',
                createdBySessionId: 'archived-host',
                createdByRelation: 'delegated',
                pinnedAt: now,
                primaryAgentTerminalId: 't-pinned',
            }),
        ];
        const bySession = new Map<string, TerminalRecord>([
            [
                'running-delegated',
                { ...terminalRecord(1), id: 't-running', sessionId: 'running-delegated' },
            ],
            [
                'pinned-delegated',
                { ...terminalRecord(2), id: 't-pinned', sessionId: 'pinned-delegated' },
            ],
        ]);
        const { listTerminals, listTerminalsBySessionIds, service } = await buildService(
            () => [],
            0,
            undefined,
            {
                sessions,
                listTerminalsBySessionIds: (ids) => ids.flatMap((id) => bySession.get(id) ?? []),
            },
        );
        service.snapshot();
        expect(listTerminals).not.toHaveBeenCalled();
        expect(listTerminalsBySessionIds).toHaveBeenCalledWith([
            'running-delegated',
            'pinned-delegated',
        ]);
    });
});
