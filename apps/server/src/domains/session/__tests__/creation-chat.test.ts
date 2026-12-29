import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ServerEvent, TerminalKind } from '@caxri/protocol';
import { emptyAgentChatSnapshot } from '@caxri/protocol';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { CaxriDatabase } from '../../db/index';
import { createMobileSessionHandler, createSessionCreator } from '../creation';

async function fixture() {
    const directory = await mkdtemp(join(tmpdir(), 'caxri-session-chat-'));
    const database = new CaxriDatabase(join(directory, 'state.db'));
    onTestFinished(async () => {
        database.close();
        await rm(directory, { recursive: true, force: true });
    });
    const project = database.createProject(directory);
    const startChat = vi.fn((terminalId: string) => emptyAgentChatSnapshot(terminalId));
    const start = vi.fn(() => Promise.resolve());
    const noteWindowViewing = vi.fn();
    const send = vi.fn<(event: ServerEvent) => void>();
    const sendFullStateChange = vi.fn();
    const create = createSessionCreator({
        coordinator: { prepareTerminalStart: vi.fn(), probeTerminal: vi.fn() },
        database,
        noteWindowViewing,
        send,
        sendFullStateChange,
        startChat,
        terminalSuspension: { observeVisibility: vi.fn() },
        terminalWorkingDirectory: ({ defaultRoot }) => Promise.resolve(defaultRoot),
        terminals: { start } as never,
    });
    return {
        create,
        database,
        noteWindowViewing,
        project,
        send,
        sendFullStateChange,
        start,
        startChat,
    };
}

describe('session.create with the chat surface', () => {
    it('creates a Session whose Codex Terminal is a Chat and starts no PTY', async () => {
        const { create, database, project, start, startChat } = await fixture();

        const created = await create(project.id, 'codex', { windowKey: 'main' }, undefined, 'chat');

        expect(created.terminal).toMatchObject({ kind: 'codex', surface: 'chat' });
        expect(startChat).toHaveBeenCalledWith(created.terminal!.id);
        expect(start).not.toHaveBeenCalled();
        expect(database.getSession(created.session.id)?.primaryAgentTerminalId).toBe(
            created.terminal!.id,
        );
    });

    it.each<TerminalKind | null>(['shell', null])(
        'refuses a Chat for %s without leaving an empty Session behind',
        async (kind) => {
            const { create, database, project, startChat } = await fixture();

            await expect(
                create(project.id, kind, { windowKey: 'main' }, undefined, 'chat'),
            ).rejects.toMatchObject({ code: 'VALIDATION' });
            expect(database.listSessions()).toHaveLength(0);
            expect(startChat).not.toHaveBeenCalled();
        },
    );

    it('persists client-supplied UUIDs, returns inline sessionState and chatSnapshot, and broadcasts targeted events', async () => {
        const { create, database, project, send, sendFullStateChange } = await fixture();
        const sessionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        const terminalId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

        const created = await create(
            project.id,
            'codex',
            { windowKey: 'main' },
            undefined,
            'chat',
            undefined,
            { sessionId, terminalId },
        );

        expect(created.session.id).toBe(sessionId);
        expect(created.terminal?.id).toBe(terminalId);
        expect(created.sessionState).toMatchObject({
            sessionId,
            revision: 1,
            workbenchRootProjectId: project.id,
        });
        expect(created.chatSnapshot).toMatchObject({ terminalId, revision: 0 });
        expect(created.windowOpenSessions).toEqual({ main: [sessionId] });
        expect(sendFullStateChange).not.toHaveBeenCalled();
        expect(send.mock.calls.map(([event]) => event)).toEqual([
            {
                event: 'state.changed',
                payload: { kind: 'records', sessionIds: [sessionId], terminalIds: [terminalId] },
            },
            {
                event: 'state.changed',
                payload: {
                    kind: 'selection',
                    projectId: project.id,
                    sessionId,
                    windowKey: 'main',
                    windowOpenSessions: { main: [sessionId] },
                    lastVisitedAt: created.session.lastVisitedAt,
                },
            },
        ]);

        await expect(
            create(project.id, 'codex', { windowKey: 'main' }, undefined, 'chat', undefined, {
                sessionId,
            }),
        ).rejects.toMatchObject({ code: 'CONFLICT' });
        expect(database.listSessions()).toHaveLength(1);
    });
});

describe('session creation for a forked Chat', () => {
    it('binds the forked Agent Session in the source cwd before the Chat starts', async () => {
        const { create, database, noteWindowViewing, project, startChat } = await fixture();
        const { session: source } = database.createSession(project.id, null);
        const sourceTerminal = database.createTerminal(source.id, 'codex', undefined, 'chat');
        database.setChatPermission(sourceTerminal.id, {
            permissionMode: 'readOnly',
            planMode: true,
        });
        // The fork keeps the source's narrower stored choice over a broader Project default.
        database.setProjectChatDefault(project.id, 'codex', { permissionMode: 'fullAccess' });
        startChat.mockImplementation((terminalId: string) => {
            expect(database.getTerminal(terminalId)?.agentSessionId).toBe('forked-thread');
            return emptyAgentChatSnapshot(terminalId);
        });

        const created = await create(project.id, 'codex', 'preserve', undefined, 'chat', {
            cwd: join(project.rootPath, 'nested'),
            agentSessionId: 'forked-thread',
            sourceTerminalId: sourceTerminal.id,
        });
        expect(database.getChatPermission(created.terminal!.id)).toEqual({
            permissionMode: 'readOnly',
            planMode: true,
        });

        expect(created.terminal).toMatchObject({
            cwd: join(project.rootPath, 'nested'),
            agentSessionId: 'forked-thread',
        });
        expect(startChat).toHaveBeenCalledOnce();
        expect(noteWindowViewing).not.toHaveBeenCalled();
    });
    it('keeps the Project default when the source Chat stored no permission choice', async () => {
        const { create, database, project } = await fixture();
        const { session: source } = database.createSession(project.id, null);
        const sourceTerminal = database.createTerminal(source.id, 'codex', undefined, 'chat');
        database.setProjectChatDefault(project.id, 'codex', { permissionMode: 'readOnly' });

        const created = await create(project.id, 'codex', 'preserve', undefined, 'chat', {
            cwd: project.rootPath,
            agentSessionId: undefined,
            sourceTerminalId: sourceTerminal.id,
        });
        expect(database.getChatPermission(created.terminal!.id)).toEqual({
            permissionMode: 'readOnly',
            planMode: false,
        });
    });

    it('rejects a colliding client terminalId without leaving an orphan empty Session behind', async () => {
        const { create, database, project } = await fixture();
        const first = await create(
            project.id,
            'claude',
            { windowKey: 'window-1' },
            undefined,
            'chat',
        );
        const existingCount = database.listSessions().length;

        await expect(
            create(project.id, 'claude', { windowKey: 'window-1' }, undefined, 'chat', undefined, {
                sessionId: '88888888-8888-4888-8888-888888888888',
                terminalId: first.terminal!.id,
            }),
        ).rejects.toMatchObject({ code: 'CONFLICT' });

        expect(database.listSessions()).toHaveLength(existingCount);
    });
});

describe('mobile.session.createForPrincipal with the chat surface', () => {
    const principal = (projectId: string) => ({
        kind: 'paired-device' as const,
        id: 'device-1',
        deviceId: 'device-1',
        generation: 1,
        projectIds: [projectId],
        role: 'control' as const,
    });

    it('starts a Chat without a PTY and preserves the Desktop selection', async () => {
        const { create, database, noteWindowViewing, project, start, startChat } = await fixture();
        const handler = createMobileSessionHandler(database, create);

        const created = await handler({
            projectId: project.id,
            defaultAgent: 'claude',
            surface: 'chat',
            principal: principal(project.id),
        });

        expect(database.getTerminal(created.terminalId!)).toMatchObject({
            kind: 'claude',
            surface: 'chat',
        });
        expect(startChat).toHaveBeenCalledWith(created.terminalId);
        expect(start).not.toHaveBeenCalled();
        expect(noteWindowViewing).not.toHaveBeenCalled();
    });

    it('refuses a Shell Chat without leaving an empty Session behind', async () => {
        const { create, database, project, startChat } = await fixture();
        const handler = createMobileSessionHandler(database, create);

        await expect(
            handler({
                projectId: project.id,
                defaultAgent: 'shell',
                surface: 'chat',
                principal: principal(project.id),
            }),
        ).rejects.toMatchObject({ code: 'VALIDATION' });
        expect(database.listSessions()).toHaveLength(0);
        expect(startChat).not.toHaveBeenCalled();
    });
});
