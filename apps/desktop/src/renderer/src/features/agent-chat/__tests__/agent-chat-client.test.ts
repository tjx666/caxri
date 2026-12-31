import type {
    AgentChatPatch,
    AgentChatSnapshot,
    AgentChatTaskPatch,
    AgentChatTaskSnapshot,
    PaneNode,
} from '@caxri/protocol';
import { emptyAgentChatSnapshot, emptyAgentChatTaskSnapshot } from '@caxri/protocol';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { caxri } from '../../../lib/caxri';
import { caxriQueryKey } from '../../../queries/client';
import {
    createAgentChatPatchCache,
    createAgentChatTaskPatchCache,
    prefetchSessionAgentChats,
    readAgentChatMessageImages,
} from '../agent-chat-client';
import {
    clearAgentChatSentImageOriginals,
    retainAgentChatSentImageOriginals,
} from '../attachments/agent-chat-sent-image-originals';

const queryKey = caxriQueryKey('agentChat.read', { terminalId: 'chat' });

function snapshotAt(revision: number): AgentChatSnapshot {
    return { ...emptyAgentChatSnapshot('chat'), status: 'ready', revision };
}

function message(revision: number, text: string): AgentChatPatch {
    return {
        terminalId: 'chat',
        baseRevision: revision - 1,
        revision,
        operations: [{ op: 'upsertItem', item: { id: text, type: 'userMessage', text } }],
    };
}

const queryClient = new QueryClient();

afterEach(() => queryClient.clear());

/**
 * Starts a read Server Core answers later, as the real `agentChat.read` round trip does.
 */
function pendingRead(): { settle: (snapshot: AgentChatSnapshot) => Promise<unknown> } {
    const reply = Promise.withResolvers<AgentChatSnapshot>();
    const read = queryClient.query({ queryKey, queryFn: () => reply.promise });
    return {
        settle: (snapshot) => {
            reply.resolve(snapshot);
            return read;
        },
    };
}

describe('createAgentChatPatchCache', () => {
    it('replays a patch that arrived while the read was in flight', async () => {
        const cache = createAgentChatPatchCache(queryClient);
        const read = pendingRead();
        // Server Core captured revision 1 for the read, then emitted the turn's final patch before the reply landed.
        cache.apply(message(2, 'last'));
        await read.settle(snapshotAt(1));
        const cached = queryClient.getQueryData<AgentChatSnapshot>(queryKey);
        expect(cached?.revision).toBe(2);
        expect(cached?.items.map((item) => item.id)).toEqual(['last']);
        cache.dispose();
    });

    it('skips held patches the read already includes', async () => {
        const cache = createAgentChatPatchCache(queryClient);
        const read = pendingRead();
        cache.apply(message(2, 'included'));
        await read.settle(snapshotAt(2));
        expect(queryClient.getQueryData<AgentChatSnapshot>(queryKey)?.items).toEqual([]);
        cache.dispose();
    });

    it('forgets patches held for a read dropped before it settled', async () => {
        const cache = createAgentChatPatchCache(queryClient);
        const dropped = pendingRead();
        // More patches than the cache holds, so it would repeat the read once this one settled.
        for (let revision = 2; revision <= 202; revision += 1)
            cache.apply(message(revision, `${revision}`));
        queryClient.removeQueries({ queryKey });
        // The dropped read is cancelled, so its settle rejects.
        await expect(dropped.settle(snapshotAt(1))).rejects.toThrow();

        const read = pendingRead();
        await read.settle(snapshotAt(205));
        // A leftover overflow would invalidate the fresh read and read the Chat again.
        expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(false);
        expect(queryClient.getQueryData<AgentChatSnapshot>(queryKey)?.revision).toBe(205);
        cache.dispose();
    });

    it('re-reads once after a 200-patch overflow instead of replaying', async () => {
        const cache = createAgentChatPatchCache(queryClient);
        const read = pendingRead();
        for (let revision = 2; revision <= 202; revision += 1)
            cache.apply(message(revision, `${revision}`));
        await read.settle(snapshotAt(1));
        expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true);
        cache.dispose();
    });

    it('does not replay patches held before a reconnect', async () => {
        const cache = createAgentChatPatchCache(queryClient);
        const read = pendingRead();
        cache.apply(message(2, 'before reconnect'));
        cache.resync();
        await read.settle(snapshotAt(1));
        expect(queryClient.getQueryData<AgentChatSnapshot>(queryKey)?.revision).toBe(1);
        cache.dispose();
    });

    it('stops replaying after dispose while a read is pending', async () => {
        const cache = createAgentChatPatchCache(queryClient);
        const read = pendingRead();
        cache.apply(message(2, 'held'));
        cache.dispose();
        await read.settle(snapshotAt(1));
        expect(queryClient.getQueryData<AgentChatSnapshot>(queryKey)?.revision).toBe(1);
    });

    it('ignores a Chat nobody has open', () => {
        const cache = createAgentChatPatchCache(queryClient);
        cache.apply(message(1, 'unseen'));
        expect(queryClient.getQueryState(queryKey)).toBeUndefined();
        cache.dispose();
    });

    it('applies a continuing patch directly and re-reads after a gap', () => {
        const cache = createAgentChatPatchCache(queryClient);
        queryClient.setQueryData(queryKey, snapshotAt(1));
        cache.apply(message(2, 'next'));
        expect(queryClient.getQueryData<AgentChatSnapshot>(queryKey)?.revision).toBe(2);
        cache.apply(message(5, 'gap'));
        expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true);
        cache.dispose();
    });
});

const taskQueryKey = caxriQueryKey('agentChat.readTask', { terminalId: 'chat', taskId: 'task-1' });

function taskAt(revision: number): AgentChatTaskSnapshot {
    return { ...emptyAgentChatTaskSnapshot('chat', 'task-1'), revision };
}

function output(revision: number, delta: string, taskId = 'task-1'): AgentChatTaskPatch {
    return {
        terminalId: 'chat',
        taskId,
        baseRevision: revision - 1,
        revision,
        operations: [{ op: 'appendOutput', delta }],
    };
}

describe('createAgentChatTaskPatchCache', () => {
    it('applies continuing task patches and leaves other tasks alone', () => {
        const cache = createAgentChatTaskPatchCache(queryClient);
        queryClient.setQueryData(taskQueryKey, taskAt(1));
        cache.apply(output(2, 'hello '));
        cache.apply(output(3, 'world'));
        cache.apply(output(2, 'elsewhere', 'task-2'));
        const cached = queryClient.getQueryData<AgentChatTaskSnapshot>(taskQueryKey);
        expect(cached?.revision).toBe(3);
        expect(cached?.output).toBe('hello world');
        expect(
            queryClient.getQueryState(
                caxriQueryKey('agentChat.readTask', { terminalId: 'chat', taskId: 'task-2' }),
            ),
        ).toBeUndefined();
        cache.dispose();
    });

    it('replays a task patch held while the read was in flight, and re-reads after a gap', async () => {
        const cache = createAgentChatTaskPatchCache(queryClient);
        const reply = Promise.withResolvers<AgentChatTaskSnapshot>();
        const read = queryClient.query({ queryKey: taskQueryKey, queryFn: () => reply.promise });
        cache.apply(output(2, 'tail'));
        reply.resolve(taskAt(1));
        await read;
        expect(queryClient.getQueryData<AgentChatTaskSnapshot>(taskQueryKey)?.output).toBe('tail');
        cache.apply(output(9, 'gap'));
        expect(queryClient.getQueryState(taskQueryKey)?.isInvalidated).toBe(true);
        cache.dispose();
    });
});

function terminalPane(
    paneId: string,
    terminalIds: readonly string[],
    activeTerminalId: string,
): PaneNode {
    const tabs = terminalIds.map((terminalId) => ({
        id: `tab-${terminalId}`,
        resource: { kind: 'terminal' as const, terminalId },
    }));
    return {
        type: 'pane',
        id: paneId,
        tabs,
        activeTabId: `tab-${activeTerminalId}`,
    };
}

describe('prefetchSessionAgentChats', () => {
    afterEach(() => vi.restoreAllMocks());

    it('prefetches the visible layout Chat tab with staleTime Infinity', async () => {
        const request = vi.spyOn(caxri, 'request').mockResolvedValue(snapshotAt(1));
        const query = vi.spyOn(queryClient, 'query');
        prefetchSessionAgentChats(
            {
                sessionStates: [
                    {
                        sessionId: 'session-1',
                        paneLayout: {
                            activePaneId: 'pane-1',
                            root: terminalPane('pane-1', ['chat-1', 'chat-hidden'], 'chat-1'),
                        },
                    },
                ],
                terminals: [
                    { id: 'chat-1', surface: 'chat' },
                    { id: 'chat-hidden', surface: 'chat' },
                ],
            },
            'session-1',
            queryClient,
        );
        expect(query).toHaveBeenCalledTimes(1);
        expect(query).toHaveBeenCalledWith(
            expect.objectContaining({
                queryKey: caxriQueryKey('agentChat.read', { terminalId: 'chat-1' }),
                staleTime: Infinity,
            }),
        );
        await query.mock.results[0]?.value;
        expect(request).toHaveBeenCalledWith('agentChat.read', { terminalId: 'chat-1' });
    });

    it('falls back to primaryAgentTerminalId when layout is absent', () => {
        vi.spyOn(caxri, 'request').mockResolvedValue(snapshotAt(1));
        const query = vi.spyOn(queryClient, 'query');
        prefetchSessionAgentChats(
            {
                sessions: [{ id: 'session-1', primaryAgentTerminalId: 'chat-primary' }],
                terminals: [{ id: 'chat-primary', surface: 'chat' }],
            },
            'session-1',
            queryClient,
        );
        expect(query).toHaveBeenCalledTimes(1);
        expect(query.mock.calls[0]?.[0].queryKey).toEqual(
            caxriQueryKey('agentChat.read', { terminalId: 'chat-primary' }),
        );
    });

    it('skips already-cached Chat snapshots', () => {
        const request = vi.spyOn(caxri, 'request').mockResolvedValue(snapshotAt(1));
        const query = vi.spyOn(queryClient, 'query');
        queryClient.setQueryData(
            caxriQueryKey('agentChat.read', { terminalId: 'chat-1' }),
            snapshotAt(3),
        );
        prefetchSessionAgentChats(
            {
                sessions: [{ id: 'session-1', primaryAgentTerminalId: 'chat-1' }],
                terminals: [{ id: 'chat-1', surface: 'chat' }],
            },
            'session-1',
            queryClient,
        );
        expect(query).not.toHaveBeenCalled();
        expect(request).not.toHaveBeenCalled();
    });

    it('skips PTY terminals and inactive hidden Chat tabs', () => {
        vi.spyOn(caxri, 'request').mockResolvedValue(snapshotAt(1));
        const query = vi.spyOn(queryClient, 'query');
        prefetchSessionAgentChats(
            {
                sessionStates: [
                    {
                        sessionId: 'session-1',
                        paneLayout: {
                            activePaneId: 'pane-1',
                            root: terminalPane('pane-1', ['pty-1', 'chat-hidden'], 'pty-1'),
                        },
                    },
                ],
                terminals: [{ id: 'pty-1' }, { id: 'chat-hidden', surface: 'chat' }],
            },
            'session-1',
            queryClient,
        );
        expect(query).not.toHaveBeenCalled();
    });

    it('prefetches both visible Chats in a split pane', () => {
        vi.spyOn(caxri, 'request').mockResolvedValue(snapshotAt(1));
        const query = vi.spyOn(queryClient, 'query');
        prefetchSessionAgentChats(
            {
                sessionStates: [
                    {
                        sessionId: 'session-1',
                        paneLayout: {
                            activePaneId: 'pane-1',
                            root: {
                                type: 'split',
                                id: 'split-1',
                                direction: 'horizontal',
                                ratio: 0.5,
                                first: terminalPane('pane-1', ['chat-a'], 'chat-a'),
                                second: terminalPane('pane-2', ['chat-b'], 'chat-b'),
                            },
                        },
                    },
                ],
                terminals: [
                    { id: 'chat-a', surface: 'chat' },
                    { id: 'chat-b', surface: 'chat' },
                ],
            },
            'session-1',
            queryClient,
        );
        expect(query).toHaveBeenCalledTimes(2);
        expect(query.mock.calls.map((call) => call[0].queryKey)).toEqual([
            caxriQueryKey('agentChat.read', { terminalId: 'chat-a' }),
            caxriQueryKey('agentChat.read', { terminalId: 'chat-b' }),
        ]);
    });
});

describe('readAgentChatMessageImages', () => {
    afterEach(() => {
        clearAgentChatSentImageOriginals();
        vi.restoreAllMocks();
    });

    it('returns cached sent originals without calling agentChat.readImage', async () => {
        const request = vi.spyOn(caxri, 'request');
        const original = {
            mediaType: 'image/png' as const,
            data: 'cached-data',
            thumbnail: 'data:image/webp;base64,cached-thumb',
        };
        retainAgentChatSentImageOriginals([original]);

        const restored = await readAgentChatMessageImages('chat-1', 'u1', [
            { thumbnail: original.thumbnail },
        ]);

        expect(restored).toEqual([original]);
        expect(request).not.toHaveBeenCalled();
    });

    it('falls back to agentChat.readImage and retains the restored originals', async () => {
        const request = vi.spyOn(caxri, 'request').mockResolvedValue({
            mediaType: 'image/jpeg',
            data: 'disk-data',
        });
        const thumbnail = 'data:image/webp;base64,disk-thumb';

        const first = await readAgentChatMessageImages('chat-1', 'u1', [{ thumbnail }]);
        expect(first).toEqual([{ mediaType: 'image/jpeg', data: 'disk-data', thumbnail }]);
        expect(request).toHaveBeenCalledTimes(1);
        expect(request).toHaveBeenCalledWith('agentChat.readImage', {
            terminalId: 'chat-1',
            itemId: 'u1',
            index: 0,
        });

        const second = await readAgentChatMessageImages('chat-1', 'u1', [{ thumbnail }]);
        expect(second).toEqual(first);
        expect(request).toHaveBeenCalledTimes(1);
    });

    it('returns undefined when any image is pending, missing, or unreadable', async () => {
        vi.spyOn(caxri, 'request')
            .mockResolvedValueOnce({ mediaType: 'image/png', data: 'ok' })
            .mockResolvedValueOnce({ pending: true });

        expect(
            await readAgentChatMessageImages('chat-1', 'u1', [
                { thumbnail: 'data:image/webp;base64,a' },
                { thumbnail: 'data:image/webp;base64,b' },
            ]),
        ).toBeUndefined();

        vi.spyOn(caxri, 'request').mockResolvedValueOnce(null);
        expect(
            await readAgentChatMessageImages('chat-1', 'u1', [
                { thumbnail: 'data:image/webp;base64,c' },
            ]),
        ).toBeUndefined();

        vi.spyOn(caxri, 'request').mockRejectedValueOnce(new Error('disk error'));
        expect(
            await readAgentChatMessageImages('chat-1', 'u1', [
                { thumbnail: 'data:image/webp;base64,d' },
            ]),
        ).toBeUndefined();
    });
});
