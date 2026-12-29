import { describe, expect, it } from 'vitest';

import { fixture } from './chat-service-fixture';

describe('AgentChatService resuming a fake Antigravity ACP agent', () => {
    it('keeps resuming while matching session/update replay frames arrive and delivers a queued send', async () => {
        const { service, terminal, until } = await fixture({
            provider: 'antigravity',
            sessionOpenTimeoutMs: 150,
            environment: { FAKE_ANTIGRAVITY_LOAD_DRIP_MS: '80' },
        });
        await service.send(terminal.id, { text: 'first turn' });
        await until((snapshot) => snapshot.turns.at(-1)?.status === 'completed');

        await service.stopProvider(terminal.id);
        await service.send(terminal.id, { text: 'after delayed replay' });
        const resumed = await until(
            (snapshot) =>
                snapshot.status === 'ready' &&
                snapshot.turns.length === 2 &&
                snapshot.turns.at(-1)?.status === 'completed',
        );
        expect(resumed.items.at(-1)).toMatchObject({
            text: expect.stringContaining('after delayed replay') as string,
        });
    });

    it('fails with resume_timed_out and structured diagnostics when session/load times out', async () => {
        const { database, service, terminal, logWrite, until } = await fixture({
            provider: 'antigravity',
            sessionOpenTimeoutMs: 100,
            environment: { FAKE_ANTIGRAVITY_LOAD_HANG: '1' },
        });
        await service.send(terminal.id, { text: 'first turn' });
        await until((snapshot) => snapshot.turns.at(-1)?.status === 'completed');

        await service.restart(terminal.id);
        const snapshot = service.read(terminal.id);
        expect(snapshot.status).toBe('failed');
        expect(snapshot.failure).toMatchObject({
            reason: 'resume_timed_out',
            phase: 'session_load',
        });
        expect(database.getTerminal(terminal.id)).toMatchObject({
            lastProcessState: 'failed',
            failureReason: 'agent_session_unavailable',
        });
        const failedLog = logWrite.mock.calls.find(
            ([level, event, options]) =>
                level === 'warn' &&
                event === 'agent_chat.process_started' &&
                options?.fields?.outcome === 'failed',
        );
        expect(failedLog?.[2]?.fields).toMatchObject({
            terminalId: terminal.id,
            provider: 'antigravity',
            outcome: 'failed',
            reason: 'resume_timed_out',
            phase: 'session_load',
            cause: 'timeout',
            initializeMs: expect.any(Number) as number,
            openSessionMs: expect.any(Number) as number,
        });
    });
});
