import { describe, expect, it } from 'vitest';

import { fixture } from './chat-service-fixture';

describe('Agent Chat idle maintenance', () => {
    it('stops an idle bound Chat, keeps its conversation, and resumes the same thread on selection', async () => {
        const { database, service, spawnProcess, terminal, threadOpens, until } = await fixture();
        await until((snapshot) => snapshot.status === 'ready');
        // Unbound and untouched: only the read lease makes it suspendable, and batch compaction has nothing to compact.
        expect(service.isSuspendable(terminal.id)).toBe(true);
        expect(service.idleLaunchId(terminal.id)).toBeUndefined();

        await service.send(terminal.id, { text: 'hi there' });
        await until(
            (snapshot) => snapshot.turns.at(-1)?.status === 'completed' && !snapshot.activeTurnId,
        );
        const threadId = database.getTerminal(terminal.id)?.agentSessionId;
        expect(service.isSuspendable(terminal.id)).toBe(true);

        expect(await service.suspendIdle(terminal.id)).toMatchObject({
            lastProcessState: 'suspended',
            lastAgentProcessState: 'suspended',
        });
        expect(service.liveCount()).toBe(0);
        const parked = await until((snapshot) => snapshot.status === 'stopped');
        expect(parked.items.at(-1)).toMatchObject({ type: 'agentMessage' });

        service.resumeSuspended(terminal.sessionId);
        await until((snapshot) => snapshot.status === 'ready');
        expect(spawnProcess).toHaveBeenCalledTimes(2);
        expect(database.getTerminal(terminal.id)?.lastProcessState).toBe('running');
        expect((await threadOpens()).at(-1)).toMatchObject({ method: 'thread/resume' });
        expect(database.getTerminal(terminal.id)?.agentSessionId).toBe(threadId);

        // The resumed launch is no longer suspending: an archive's stop records `stopped`, not `suspended`.
        await service.closeSession(terminal.sessionId);
        expect(database.getTerminal(terminal.id)?.lastProcessState).toBe('stopped');
    });

    it('never stops a Chat inside a turn', async () => {
        const { service, terminal, until } = await fixture();
        await until((snapshot) => snapshot.status === 'ready');
        await service.send(terminal.id, { text: 'hi there' });
        await until(
            (snapshot) => snapshot.turns.at(-1)?.status === 'completed' && !snapshot.activeTurnId,
        );
        await service.send(terminal.id, { text: 'slow reply please' });
        await until((snapshot) => snapshot.activeTurnId !== undefined);

        expect(service.isSuspendable(terminal.id)).toBe(false);
    });

    it('compacts only the idle launch batch compaction saw', async () => {
        const { service, terminal, until } = await fixture();
        await until((snapshot) => snapshot.status === 'ready');
        expect(service.idleLaunchId(terminal.id)).toBeUndefined();
        await service.send(terminal.id, { text: 'hi there' });
        await until(
            (snapshot) => snapshot.turns.at(-1)?.status === 'completed' && !snapshot.activeTurnId,
        );
        const launchId = service.idleLaunchId(terminal.id)!;
        expect(launchId).toBeTruthy();

        await expect(service.compactIdle(terminal.id, 'another-launch')).rejects.toMatchObject({
            code: 'CONFLICT',
        });
        await service.compactIdle(terminal.id, launchId);
        const compacted = await until(
            (snapshot) =>
                snapshot.items.some((item) => 'kind' in item && item.kind === 'compacted') &&
                !snapshot.activeTurnId,
        );
        expect(compacted.turns.at(-1)?.status).toBe('completed');
    });

    it('compacts, but never suspends, an idle Chat whose background task is still running', async () => {
        const { service, terminal, until } = await fixture();
        await until((snapshot) => snapshot.status === 'ready');
        await service.send(terminal.id, { text: 'hi there' });
        await until(
            (snapshot) => snapshot.turns.at(-1)?.status === 'completed' && !snapshot.activeTurnId,
        );
        service.states.apply(terminal.id, [
            {
                op: 'state',
                state: {
                    tasks: [
                        {
                            id: 'wait',
                            kind: 'shell',
                            title: 'Wait for a follow-up',
                            status: 'running',
                            isBackground: true,
                            canStop: true,
                        },
                    ],
                },
            },
        ]);

        expect(service.isSuspendable(terminal.id)).toBe(false);
        expect(service.idleLaunchId(terminal.id)).toBeUndefined();
        const launchId = service.idleLaunchId(terminal.id, true)!;
        expect(launchId).toBeTruthy();
        await service.compactIdle(terminal.id, launchId, 'idle');
        await until((snapshot) =>
            snapshot.items.some((item) => 'kind' in item && item.kind === 'compacted'),
        );
    });

    it('forgets an already-stopped Chat and drops its revision floor when forgetting a Session', async () => {
        const { service, terminal, until } = await fixture();
        await until((snapshot) => snapshot.status === 'ready');
        service.states.setStatus(terminal.id, 'ready');
        expect(service.states.open(terminal.id).projection.snapshot.revision).toBeGreaterThan(0);

        // Stopping without deleting the Terminal row mirrors an idle/stopped Chat right before Session deletion.
        await service.closeSession(terminal.sessionId);
        expect(service.states.has(terminal.id)).toBe(false);

        await service.forgetSession(terminal.sessionId);

        expect(service.states.open(terminal.id).projection.snapshot.revision).toBe(0);
    });
});
