import type { AgentChatSnapshot } from '@caxri/protocol';
import { MAX_DELEGATION_TRANSCRIPT_ROW_TEXT } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import { createAgentSessionTranscriptHandler } from '../transcript';

type Items = AgentChatSnapshot['items'];

interface MessageFlags {
    streaming?: true;
    isAwaitingAgent?: true;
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

interface Fixture {
    items?: Items;
    surface?: 'chat' | 'terminal';
    isLoaded?: boolean;
    callerSessionCreator?: string;
}

function setup({
    items = [],
    surface = 'chat',
    isLoaded = true,
    callerSessionCreator = 'creator',
}: Fixture = {}) {
    const sessions: Record<string, object> = {
        child: { id: 'child', createdBySessionId: callerSessionCreator },
        creator: { id: 'creator', title: 'Login page', primaryAgentTerminalId: 'creator-chat' },
        other: { id: 'other', primaryAgentTerminalId: 'other-chat' },
    };
    const terminals: Record<string, object> = {
        'caller': { id: 'caller', sessionId: 'child' },
        'creator-chat': { id: 'creator-chat', sessionId: 'creator', surface, provider: 'codex' },
    };
    const logger = { write: vi.fn() };
    const handler = createAgentSessionTranscriptHandler({
        database: {
            getSession: (id: string) => sessions[id],
            getTerminal: (id: string) => terminals[id],
        } as never,
        snapshot: (terminalId) =>
            terminalId === 'creator-chat' && isLoaded ? { items, historyId: 'h1' } : undefined,
        logger: logger as never,
    })['agent.session.transcriptInternal'];
    const read = async (sessionId: string, after?: string) =>
        handler({ principal: agent, callerTerminalId: 'caller', sessionId, after }, {} as never);
    return { read, logger };
}

describe('agent.session.transcriptInternal', () => {
    it("returns the creating Session's discussion, user and Agent messages only, oldest first", async () => {
        const { read } = setup({
            items: [
                user('u1', 'Build it like mobile'),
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

    it('refuses every Session but the one that created the caller', async () => {
        await expect(setup().read('other')).rejects.toMatchObject({ code: 'NOT_FOUND' });
        await expect(setup().read('child')).rejects.toMatchObject({ code: 'NOT_FOUND' });
        await expect(
            setup({ callerSessionCreator: 'other' }).read('creator'),
        ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('reports a Terminal creator and an unloaded Chat with a closed reason', async () => {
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
            rowCount: 1,
            isTruncated: true,
        });
        expect(JSON.stringify(payload)).not.toContain('xxx');
    });
});
