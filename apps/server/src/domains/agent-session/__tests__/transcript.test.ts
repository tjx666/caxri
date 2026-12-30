import { createHash } from 'node:crypto';

import type { AgentChatSnapshot } from '@caxri/protocol';
import {
    MAX_DELEGATION_TRANSCRIPT_ROW_TEXT,
    MAX_DELEGATION_TRANSCRIPT_ROWS,
} from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import type { AgentTranscriptIdentity, TranscriptConversationMessage } from '../../agents';
import { createAgentSessionTranscriptHandler } from '../transcript';

type Items = AgentChatSnapshot['items'];

interface MessageFlags {
    streaming?: true;
    isAwaitingAgent?: true;
    delegationNotice?: { items: Array<{ delegationId: string; sessionId: string; event: string }> };
}

const agent = { kind: 'agent' } as never;

const user = (id: string, text: string, extra: MessageFlags = {}) =>
    ({ id, type: 'userMessage', text, ...extra }) as unknown as Items[number];
const reply = (id: string, text: string, extra: MessageFlags = {}) =>
    ({ id, type: 'agentMessage', text, ...extra }) as unknown as Items[number];
const command = (id: string) =>
    ({
        id,
        type: 'command',
        command: 'ls',
        output: '',
        status: 'completed',
    }) as unknown as Items[number];

function digest(text: string): string {
    return createHash('sha256').update(text.trim()).digest('hex');
}

interface Fixture {
    items?: Items;
    surface?: 'chat' | 'terminal';
    isLoaded?: boolean;
    callerSessionCreator?: string;
    callerRelation?: 'delegated' | 'consult' | 'handoff' | 'independent';
    creatorAgentSessionId?: string;
    persistedMessages?: readonly TranscriptConversationMessage[];
    persistedTruncated?: boolean;
    deliveredNotices?: readonly string[];
    loadPersisted?: (
        terminalId: string,
        identity: AgentTranscriptIdentity,
        signal: AbortSignal | undefined,
    ) => Promise<
        { messages: readonly TranscriptConversationMessage[]; isTruncated: boolean } | undefined
    >;
    ttlMs?: number;
    maxRows?: number;
}

function setup({
    items = [],
    surface = 'chat',
    isLoaded = true,
    callerSessionCreator = 'creator',
    callerRelation = 'delegated',
    creatorAgentSessionId,
    persistedMessages,
    persistedTruncated = false,
    deliveredNotices = [],
    loadPersisted,
    ttlMs = 60_000,
    maxRows,
}: Fixture = {}) {
    let loaded = isLoaded;
    let currentTime = 1_000;
    const creatorTerminal: Record<string, unknown> = {
        id: 'creator-chat',
        sessionId: 'creator',
        surface,
        provider: 'codex',
        ...(creatorAgentSessionId && { agentSessionId: creatorAgentSessionId }),
    };
    const sessions: Record<string, object> = {
        child: {
            id: 'child',
            projectId: 'project-1',
            createdBySessionId: callerSessionCreator,
            createdByRelation: callerRelation,
            primaryAgentTerminalId: 'caller',
        },
        creator: {
            id: 'creator',
            projectId: 'project-1',
            title: 'Login page',
            primaryAgentTerminalId: 'creator-chat',
        },
        other: {
            id: 'other',
            projectId: 'project-2',
            title: 'Billing sync',
            primaryAgentTerminalId: 'other-chat',
        },
        archived: {
            id: 'archived',
            projectId: 'project-2',
            title: 'Old migration',
            archivedAt: 500,
            primaryAgentTerminalId: 'archived-chat',
        },
        hidden: {
            id: 'hidden',
            projectId: 'hidden-project',
            title: 'Caxri Bot',
            primaryAgentTerminalId: 'hidden-chat',
        },
        nested: {
            id: 'nested',
            projectId: 'worktree-project',
            title: 'Worktree session',
            primaryAgentTerminalId: 'nested-chat',
        },
    };
    const terminals: Record<string, object> = {
        'caller': { id: 'caller', sessionId: 'child', surface: 'chat', provider: 'codex' },
        'creator-chat': creatorTerminal,
        'other-chat': { id: 'other-chat', sessionId: 'other', surface: 'chat', provider: 'claude' },
        'archived-chat': {
            id: 'archived-chat',
            sessionId: 'archived',
            surface: 'chat',
            provider: 'claude',
            agentSessionId: 'conv-archived',
        },
        'hidden-chat': {
            id: 'hidden-chat',
            sessionId: 'hidden',
            surface: 'chat',
            provider: 'claude',
        },
        'nested-chat': {
            id: 'nested-chat',
            sessionId: 'nested',
            surface: 'chat',
            provider: 'claude',
        },
    };
    const visibleProjects = [
        { id: 'project-1', path: '/workspace/demo' },
        { id: 'project-2', path: '/workspace/other' },
        { id: 'worktree-project', path: '/workspace/demo-wt', ownerProjectId: 'project-1' },
    ];
    const noticeDigests = new Set(deliveredNotices.map(digest));
    const logger = { write: vi.fn() };
    const defaultLoadPersisted = vi.fn(() =>
        Promise.resolve(
            persistedMessages
                ? { messages: persistedMessages, isTruncated: persistedTruncated }
                : undefined,
        ),
    );
    const handler = createAgentSessionTranscriptHandler({
        database: {
            getSession: (id: string) => sessions[id],
            getTerminal: (id: string) => terminals[id],
            getProject: (id: string) => visibleProjects.find((project) => project.id === id),
            listVisibleProjects: () => visibleProjects,
            agentDelegations: {
                noticeDeliveries: {
                    delivered: (terminalId: string, textDigest: string) =>
                        terminalId === 'creator-chat' && noticeDigests.has(textDigest)
                            ? { items: [] }
                            : undefined,
                },
            },
        } as never,
        snapshot: (terminalId) => {
            if (!loaded) return;
            if (terminalId === 'creator-chat') return { items, historyId: 'h1' };
            if (terminalId === 'other-chat')
                return {
                    items: [user('ou1', 'Other session question'), reply('oa1', 'Other answer')],
                    historyId: 'h-other',
                };
            return;
        },
        persisted: {
            now: () => currentTime,
            ttlMs,
            maxRows,
            loadPersisted: loadPersisted ?? defaultLoadPersisted,
        },
        logger: logger as never,
    })['agent.session.transcriptInternal'];
    const read = async (sessionId: string, after?: string, signal?: AbortSignal) =>
        handler({ principal: agent, callerTerminalId: 'caller', sessionId, after }, signal);
    return {
        read,
        logger,
        loadPersisted: defaultLoadPersisted,
        setLoaded: (isNextLoaded: boolean) => {
            loaded = isNextLoaded;
        },
        setCreatorAgentSessionId: (id: string | undefined) => {
            creatorTerminal.agentSessionId = id;
        },
        advanceTime: (ms: number) => {
            currentTime += ms;
        },
    };
}

describe('agent.session.transcriptInternal', () => {
    it("returns the creating Session's discussion, user and Agent messages only, oldest first", async () => {
        const { read } = setup({
            items: [
                user('u1', 'Build it like mobile'),
                user('n1', '[Caxri] Delegated task update:', {
                    delegationNotice: {
                        items: [{ delegationId: 'd1', sessionId: 's1', event: 'completed' }],
                    },
                }),
                command('c1'),
                reply('a1', 'Which mobile?'),
            ],
        });

        const { next, ...page } = (await read('creator')) as { next?: string };
        expect(page).toEqual({
            status: 'available',
            sessionId: 'creator',
            title: 'Login page',
            rows: [
                { id: 'u1', role: 'user', text: 'Build it like mobile' },
                { id: 'a1', role: 'agent', text: 'Which mobile?' },
            ],
            hasMore: false,
        });
        expect(next).toMatch(/^1\.1\./u);
    });

    it('reads any visible top-level Session (cross-Project, archived, consult) and refuses hidden or missing ones', async () => {
        await expect(setup().read('other')).resolves.toMatchObject({
            status: 'available',
            sessionId: 'other',
            title: 'Billing sync',
            rows: [
                { id: 'ou1', role: 'user', text: 'Other session question' },
                { id: 'oa1', role: 'agent', text: 'Other answer' },
            ],
        });
        await expect(
            setup({
                isLoaded: false,
                persistedMessages: [{ role: 'user', text: 'Archived note' }],
            }).read('archived'),
        ).resolves.toMatchObject({
            status: 'available',
            sessionId: 'archived',
            title: 'Old migration',
            rows: [{ id: 'p-0', role: 'user', text: 'Archived note' }],
        });
        await expect(
            setup({
                callerRelation: 'consult',
                items: [user('u1', 'Consult can read when requested')],
            }).read('creator'),
        ).resolves.toMatchObject({
            status: 'available',
            sessionId: 'creator',
            rows: [{ id: 'u1', role: 'user', text: 'Consult can read when requested' }],
        });
        await expect(setup().read('hidden')).rejects.toMatchObject({ code: 'NOT_FOUND' });
        await expect(setup().read('nested')).rejects.toMatchObject({ code: 'NOT_FOUND' });
        await expect(setup().read('missing')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('reads bound Terminal Agents from persisted history and reports unbound Terminals or unloaded Chats', async () => {
        await expect(
            setup({
                surface: 'terminal',
                creatorAgentSessionId: 'conv-1',
                persistedMessages: [{ role: 'user', text: 'hello from terminal' }],
            }).read('creator'),
        ).resolves.toMatchObject({
            status: 'available',
            sessionId: 'creator',
            rows: [{ id: 'p-0', role: 'user', text: 'hello from terminal' }],
        });
        await expect(setup({ surface: 'terminal' }).read('creator')).resolves.toEqual({
            status: 'unavailable',
            reason: 'not_chat',
        });
        await expect(setup({ isLoaded: false }).read('creator')).resolves.toEqual({
            status: 'unavailable',
            reason: 'projection_lost',
        });
    });

    it('resumes after a cursor and rejects a cursor from another history', async () => {
        const items = [user('u1', 'one'), reply('a1', 'two')];
        const { read } = setup({ items });
        const first = await read('creator');
        if (first.status !== 'available') throw new Error('expected rows');

        await expect(read('creator', first.next)).resolves.toMatchObject({
            rows: [],
            hasMore: false,
        });
        await expect(read('creator', '1.0.AAAAAAAAAAAAAAAAAAAAAA')).resolves.toEqual({
            status: 'unavailable',
            reason: 'cursor_invalid',
        });
    });

    it('re-reads a message still being written and leaves out a steered message not yet taken in', async () => {
        const { read } = setup({
            items: [
                user('u1', 'first'),
                reply('a1', 'writ', { streaming: true }),
                user('u2', 'later', { isAwaitingAgent: true }),
            ],
        });
        const page = await read('creator');
        if (page.status !== 'available') throw new Error('expected rows');

        expect(page.rows.map((row) => row.id)).toEqual(['u1', 'a1']);
        await expect(read('creator', page.next)).resolves.toMatchObject({
            rows: [{ id: 'a1', streaming: true }],
        });
    });

    it('clips a long message to its head and logs counts without text', async () => {
        const { read, logger } = setup({
            items: [user('u1', 'x'.repeat(MAX_DELEGATION_TRANSCRIPT_ROW_TEXT + 5))],
        });

        await expect(read('creator')).resolves.toMatchObject({
            rows: [{ truncated: true, text: 'x'.repeat(MAX_DELEGATION_TRANSCRIPT_ROW_TEXT) }],
        });
        const [level, event, payload] = logger.write.mock.calls[0] as [
            string,
            string,
            { fields: Record<string, unknown> },
        ];
        expect([level, event]).toEqual(['info', 'agent_delegation.creator_transcript_read']);
        expect(payload.fields).toMatchObject({
            outcome: 'available',
            source: 'live',
            rowCount: 1,
            isTruncated: true,
            isHistoryTruncated: false,
        });
        expect(JSON.stringify(payload)).not.toContain('xxx');
    });

    it('falls back to a cached persisted snapshot when the parent Chat is unloaded and paginates without rescanning', async () => {
        const noticeText = '[Caxri] Delegated task update:\n- d1 completed';
        const messages: TranscriptConversationMessage[] = [
            { role: 'user', text: noticeText },
            ...Array.from(
                { length: MAX_DELEGATION_TRANSCRIPT_ROWS + 2 },
                (_, index): TranscriptConversationMessage => ({
                    role: index % 2 === 0 ? 'user' : 'assistant',
                    text: `turn-${index}`,
                }),
            ),
        ];
        const { read, loadPersisted, logger } = setup({
            isLoaded: false,
            creatorAgentSessionId: 'conv-offline-1',
            persistedMessages: messages,
            persistedTruncated: true,
            deliveredNotices: [noticeText],
        });

        const first = await read('creator');
        expect(first.status).toBe('available');
        if (first.status !== 'available') return;
        expect(first.rows).toHaveLength(MAX_DELEGATION_TRANSCRIPT_ROWS);
        expect(first.rows[0]).toEqual({ id: 'p-0', role: 'user', text: 'turn-0' });
        expect(first.hasMore).toBe(true);
        expect(first.historyTruncated).toBe(true);
        expect(loadPersisted).toHaveBeenCalledTimes(1);

        const second = await read('creator', first.next);
        expect(second.status).toBe('available');
        if (second.status !== 'available') return;
        expect(second.rows).toEqual([
            { id: `p-${MAX_DELEGATION_TRANSCRIPT_ROWS}`, role: 'user', text: 'turn-100' },
            { id: `p-${MAX_DELEGATION_TRANSCRIPT_ROWS + 1}`, role: 'agent', text: 'turn-101' },
        ]);
        expect(second.hasMore).toBe(false);
        expect(second.historyTruncated).toBe(true);
        expect(loadPersisted).toHaveBeenCalledTimes(1);

        const payload = (
            logger.write.mock.calls[0] as [string, string, { fields: Record<string, unknown> }]
        )[2];
        expect(payload.fields).toMatchObject({
            outcome: 'available',
            source: 'persisted',
            isHistoryTruncated: true,
        });
        expect(JSON.stringify(payload)).not.toContain('turn-0');
    });

    it('invalidates persisted cursors on cache expiry, source switches, and binding changes', async () => {
        const { read, setLoaded, setCreatorAgentSessionId, advanceTime } = setup({
            isLoaded: false,
            creatorAgentSessionId: 'conv-1',
            persistedMessages: [
                { role: 'user', text: 'alpha' },
                { role: 'assistant', text: 'beta' },
            ],
            items: [user('u1', 'alpha'), reply('a1', 'beta')],
            ttlMs: 1_000,
        });

        const persistedPage = await read('creator');
        if (persistedPage.status !== 'available') throw new Error('expected persisted page');

        // Switching to live projection invalidates persisted cursors.
        setLoaded(true);
        await expect(read('creator', persistedPage.next)).resolves.toEqual({
            status: 'unavailable',
            reason: 'cursor_invalid',
        });

        // Switching back to persisted invalidates live cursors.
        const livePage = await read('creator');
        if (livePage.status !== 'available') throw new Error('expected live page');
        setLoaded(false);
        await expect(read('creator', livePage.next)).resolves.toEqual({
            status: 'unavailable',
            reason: 'cursor_invalid',
        });

        // Changing bound conversation invalidates persisted cursor.
        setCreatorAgentSessionId('conv-2');
        await expect(read('creator', persistedPage.next)).resolves.toEqual({
            status: 'unavailable',
            reason: 'cursor_invalid',
        });

        // Restoring binding and expiring TTL fails closed without re-scanning.
        setCreatorAgentSessionId('conv-1');
        advanceTime(2_000);
        await expect(read('creator', persistedPage.next)).resolves.toEqual({
            status: 'unavailable',
            reason: 'cursor_invalid',
        });
    });

    it('fails closed when the creator conversation binding changes mid-read', async () => {
        const trigger = { mutate: () => {} };
        const { read, setCreatorAgentSessionId } = setup({
            isLoaded: false,
            creatorAgentSessionId: 'conv-before',
            loadPersisted: () => {
                trigger.mutate();
                return Promise.resolve({
                    messages: [{ role: 'user', text: 'should never leak' }],
                    isTruncated: false,
                });
            },
        });
        trigger.mutate = () => setCreatorAgentSessionId('conv-after');

        await expect(read('creator')).resolves.toEqual({
            status: 'unavailable',
            reason: 'projection_lost',
        });
    });

    it('isolates caller aborts when coalescing concurrent persisted scans', async () => {
        const gate = Promise.withResolvers<{
            messages: readonly TranscriptConversationMessage[];
            isTruncated: boolean;
        }>();
        const loadPersisted = vi.fn(() => gate.promise);
        const { read } = setup({
            isLoaded: false,
            creatorAgentSessionId: 'conv-shared',
            loadPersisted,
        });

        const controllerA = new AbortController();
        const controllerB = new AbortController();
        const first = read('creator', undefined, controllerA.signal);
        const second = read('creator', undefined, controllerB.signal);

        controllerA.abort(new Error('caller A cancelled'));
        await expect(first).rejects.toThrow('caller A cancelled');

        gate.resolve({
            messages: [{ role: 'user', text: 'shared persisted row' }],
            isTruncated: false,
        });
        await expect(second).resolves.toMatchObject({
            status: 'available',
            rows: [{ id: 'p-0', role: 'user', text: 'shared persisted row' }],
        });
        expect(loadPersisted).toHaveBeenCalledTimes(1);
    });
});
