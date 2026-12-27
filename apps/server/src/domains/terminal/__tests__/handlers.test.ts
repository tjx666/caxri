import type { TerminalRecord } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import type { CaxriDatabase } from '../../db';
import { createTerminalHandlers } from '../handlers';
import type { TerminalManager } from '../index';
import { createTerminalLifecycleHandlers } from '../lifecycle-handlers';

function handlers(
    runningTerminals: (sessionId?: string) => number,
    liveChats: (sessionId?: string) => number,
) {
    return createTerminalHandlers({
        countLiveChats: liveChats,
        database: { getTerminal: vi.fn() },
        ptyUsage: { usage: vi.fn() },
        resourceMonitor: {
            processes: vi.fn(() => []),
            readingOverride: vi.fn(),
            sessionResources: vi.fn(),
        },
        sessionSignals: { snapshot: vi.fn() },
        terminals: { runningCount: runningTerminals } as unknown as TerminalManager,
        terminalSuspension: { suspendOnRequest: vi.fn() },
    });
}

describe('terminal.runningCount', () => {
    it('reports running Terminals and Chats separately, so a Chat-only window still asks before closing', async () => {
        const runningTerminals = vi.fn((sessionId?: string) => (sessionId === 'session-1' ? 0 : 2));
        const liveChats = vi.fn((sessionId?: string) => (sessionId === 'session-1' ? 1 : 3));
        const runningCount = handlers(runningTerminals, liveChats)['terminal.runningCount'];

        expect(await runningCount({})).toEqual({ terminals: 2, chats: 3 });
        expect(await runningCount({ sessionId: 'session-1' })).toEqual({ terminals: 0, chats: 1 });
        expect(runningTerminals.mock.calls).toEqual([[undefined], ['session-1']]);
        expect(liveChats.mock.calls).toEqual([[undefined], ['session-1']]);
    });
});

describe('terminal lifecycle events', () => {
    it('emits targeted record updates instead of full refreshes on create and close', async () => {
        const send = vi.fn();
        const created = {
            id: 'terminal-1',
            sessionId: 'session-1',
            kind: 'shell',
            cwd: '/repo',
            title: 'Shell',
            orderIndex: 0,
            lastProcessState: 'running',
            createdAt: 0,
            updatedAt: 0,
        } satisfies TerminalRecord;
        const lifecycle = createTerminalLifecycleHandlers({
            agentChat: {
                close: vi.fn(),
                delegation: { snapshot: vi.fn(), inputEpoch: vi.fn() } as never,
                isLive: vi.fn(() => false),
            },
            coordinator: {
                forgetTerminal: vi.fn(),
                probeSessionPrimaryAgent: vi.fn(),
                probeTerminal: vi.fn(),
            },
            createAndStartTerminal: vi.fn(() => Promise.resolve(created)),
            createChatTerminal: vi.fn(() => Promise.resolve(created)),
            database: {
                getTerminal: vi.fn((id: string) => (id === created.id ? created : undefined)),
            } as unknown as CaxriDatabase,
            mobileTerminalMutations: { run: (_id: string, work: () => unknown) => work() } as never,
            send,
            terminals: { close: vi.fn() },
            transcripts: { forgetTerminal: vi.fn() },
        });

        await lifecycle.handlers['terminal.create']({ sessionId: 'session-1', kind: 'shell' });
        await lifecycle.handlers['terminal.createInExternalDirectory']({
            sessionId: 'session-1',
            cwd: '/external',
        });
        await lifecycle.handlers['terminal.close']({ terminalId: 'terminal-1' });
        await lifecycle.handlers['terminal.close']({ terminalId: 'missing-terminal' });

        expect(send.mock.calls).toEqual([
            [
                {
                    event: 'state.changed',
                    payload: {
                        kind: 'records',
                        sessionIds: ['session-1'],
                        terminalIds: ['terminal-1'],
                    },
                },
            ],
            [
                {
                    event: 'state.changed',
                    payload: {
                        kind: 'records',
                        sessionIds: ['session-1'],
                        terminalIds: ['terminal-1'],
                    },
                },
            ],
            [
                {
                    event: 'state.changed',
                    payload: {
                        kind: 'records',
                        sessionIds: ['session-1'],
                        terminalIds: ['terminal-1'],
                    },
                },
            ],
            [
                {
                    event: 'state.changed',
                    payload: { kind: 'records', sessionIds: [], terminalIds: ['missing-terminal'] },
                },
            ],
        ]);
    });
});
