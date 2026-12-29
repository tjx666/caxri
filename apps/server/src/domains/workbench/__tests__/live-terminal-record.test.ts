import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, onTestFinished } from 'vitest';

import { chatStateStore } from '../../agent-chat';
import { CaxriDatabase } from '../../db';
import { createLiveTerminalRecord } from '../live-terminal-record';

describe('createLiveTerminalRecord', () => {
    it('projects persisted subagents onto a Chat Terminal record and nothing onto a PTY one', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'caxri-live-terminal-'));
        const database = new CaxriDatabase(join(directory, 'state.db'));
        onTestFinished(async () => {
            database.close();
            await rm(directory, { recursive: true, force: true });
        });
        const project = database.createProject(join(directory, 'project'));
        const { session } = database.createSession(project.id, null);
        const chat = database.createTerminal(session.id, 'claude', undefined, 'chat');
        const pty = database.createTerminal(session.id, 'claude');
        for (const terminal of [chat, pty])
            chatStateStore(database).subagents.sync(terminal.id, [
                { taskId: 't1', title: 'Explore', status: 'completed', endedAt: 5 },
            ]);
        const live = createLiveTerminalRecord(
            { agentOperation: () => {} },
            { processId: () => {} },
            chatStateStore(database).subagents,
            { waitingAt: (id) => (id === chat.id ? 42 : undefined) },
            {
                current: (provider) =>
                    provider === 'claude'
                        ? {
                              provider,
                              window: 'weekly' as const,
                              thresholdPercent: 85,
                              usedPercent: 99.4,
                              resetsAt: 9_000,
                              handoff: 'available' as const,
                          }
                        : undefined,
            },
            { count: () => 2 },
            { command: () => 'op read op://Vault/Item/field' },
        );
        expect(live(pty).usageGuard).toEqual({
            window: 'weekly',
            thresholdPercent: 85,
            usedPercent: 99.4,
            resetsAt: 9_000,
        });
        expect(live(chat).usageGuard).toBeUndefined();
        expect(live(database.createTerminal(session.id, 'codex')).usageGuard).toBeUndefined();
        expect(live(chat).usageLimitWaitAt).toBe(42);
        expect(live(pty).usageLimitWaitAt).toBeUndefined();
        expect(live(chat).subagents).toMatchObject([{ taskId: 't1', status: 'completed' }]);
        expect(live(pty).subagents).toBeUndefined();
        expect(live(chat).backgroundTaskCount).toBe(2);
        expect(live(pty).backgroundTaskCount).toBeUndefined();
        expect(live(chat).onePasswordCommand).toBe('op read op://Vault/Item/field');
        expect(live(pty).onePasswordCommand).toBeUndefined();
        const empty = database.createTerminal(session.id, 'codex', undefined, 'chat');
        expect(live(empty)).not.toHaveProperty('subagents');
    });

    it('takes a batched subagent read instead of querying each Chat', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'caxri-live-terminal-'));
        const database = new CaxriDatabase(join(directory, 'state.db'));
        onTestFinished(async () => {
            database.close();
            await rm(directory, { recursive: true, force: true });
        });
        const project = database.createProject(join(directory, 'project'));
        const { session } = database.createSession(project.id, null);
        const chats = [0, 1, 2].map(() =>
            database.createTerminal(session.id, 'claude', undefined, 'chat'),
        );
        const store = chatStateStore(database).subagents;
        store.sync(chats[0].id, [
            { taskId: 'late', title: 'Review', status: 'running', startedAt: 20 },
            { taskId: 'early', title: 'Explore', status: 'completed', startedAt: 10, endedAt: 15 },
        ]);
        store.sync(chats[1].id, [
            { taskId: 'only', title: 'Plan', status: 'failed', startedAt: 5 },
        ]);
        let perChatReads = 0;
        const live = createLiveTerminalRecord(
            { agentOperation: () => {} },
            { processId: () => {} },
            {
                list: (terminalId) => {
                    perChatReads += 1;
                    return store.list(terminalId);
                },
            },
            { waitingAt: () => {} },
            { current: () => {} },
            { count: () => {} },
            { command: () => {} },
        );
        const subagentsByTerminal = store.listUnarchivedByTerminal();
        const batched = chats.map((chat) => live(chat, { subagentsByTerminal }));
        expect(perChatReads).toBe(0);
        expect(batched.map((record) => record.subagents)).toEqual(
            chats.map((chat) => live(chat).subagents),
        );
        expect(batched[0].subagents?.map(({ taskId }) => taskId)).toEqual(['early', 'late']);
        expect(batched[2]).not.toHaveProperty('subagents');
    });

    it('leaves archived Sessions out of the batched subagent read', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'caxri-live-terminal-'));
        const database = new CaxriDatabase(join(directory, 'state.db'));
        onTestFinished(async () => {
            database.close();
            await rm(directory, { recursive: true, force: true });
        });
        const project = database.createProject(join(directory, 'project'));
        const { session: live } = database.createSession(project.id, null);
        const { session: archived } = database.createSession(project.id, null);
        const liveChat = database.createTerminal(live.id, 'claude', undefined, 'chat');
        const archivedChat = database.createTerminal(archived.id, 'claude', undefined, 'chat');
        const store = chatStateStore(database).subagents;
        for (const chat of [liveChat, archivedChat])
            store.sync(chat.id, [
                { taskId: 'task', title: 'Explore', status: 'running', startedAt: 1 },
            ]);
        database.archiveSession(archived.id);

        expect(store.listUnarchivedByTerminal().keys().toArray()).toEqual([liveChat.id]);
        // Archiving keeps the rows, so unarchiving brings the summaries back.
        expect(store.list(archivedChat.id)).toHaveLength(1);
    });
});
