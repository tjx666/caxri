import { randomUUID } from 'node:crypto';

import { CaxriError } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import { createDelegationHandlers } from '../handlers';
import { delegatedFixture } from './delegated-sessions.fixture';

describe('agent.delegation.steer and agent.delegation.detach', () => {
    it('steers a running delegated Chat turn with raw user text without taking over', async () => {
        const steer = vi.fn().mockResolvedValue(undefined);
        const f = await delegatedFixture({ steer });
        const task = await f.delegate();
        const signal = f.start(task);
        const handlers = createDelegationHandlers(f.service, f.database);

        const reply = await handlers['agent.delegation.steer']({
            delegationId: task.id,
            text: 'Keep the existing error codes.',
        });

        expect(reply).toEqual({ status: 'steered' });
        expect(steer).toHaveBeenCalledWith(task.terminalId, signal.launchId, {
            turnId: signal.agentTurnId,
            inputEpoch: 0,
            text: 'Keep the existing error codes.',
        });
        const stored = f.database.agentDelegations.get(task.id)!;
        expect(stored.hasHumanIntervention).toBeFalsy();
        expect(stored.receipt.status).toBe('running');
    });

    it('refuses owner steer when taken over, detached, waiting, or not steerable', async () => {
        const steer = vi
            .fn()
            .mockRejectedValue(
                new CaxriError('CONFLICT', 'refused', { steerRefusal: 'turn_changed' }),
            );
        const f = await delegatedFixture({ steer });
        const task = await f.delegate();
        f.start(task);
        const handlers = createDelegationHandlers(f.service, f.database);

        await expect(
            handlers['agent.delegation.steer']({ delegationId: task.id, text: 'Short note' }),
        ).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'turn_changed' } });

        // Takeover refuses further owner steer.
        f.service.interruptTerminal(task.terminalId, true);
        await expect(
            handlers['agent.delegation.steer']({ delegationId: task.id, text: 'Short note' }),
        ).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'human_intervened' } });
    });

    it('permanently detaches a delegated Session, unblocks waiting parent, and blocks hand-back and fresh delegated tasks', async () => {
        const onSessionDetached = vi.fn();
        const f = await delegatedFixture();
        const task = await f.delegate();
        f.start(task);
        const handlers = createDelegationHandlers(f.service, f.database, { onSessionDetached });

        const first = await handlers['agent.delegation.detach']({
            sessionId: task.receipt.sessionId,
        });
        expect(first.status).toBe('detached');
        expect(first.detachedAt).toBeGreaterThan(0);
        expect(onSessionDetached).toHaveBeenCalledWith(task.receipt.sessionId);

        // Idempotent second call keeps the original detachedAt.
        const second = await handlers['agent.delegation.detach']({
            sessionId: task.receipt.sessionId,
        });
        expect(second).toEqual({ status: 'already_detached', detachedAt: first.detachedAt });

        // Historical creator fields stay intact while detachedAt is persisted.
        const session = f.database.getSession(task.receipt.sessionId)!;
        expect(session.detachedAt).toBe(first.detachedAt);
        expect(session.createdBySessionId).toBe(f.callerSessionId);
        expect(session.createdByRelation).toBe('delegated');

        // Active task settled as human_intervened so waiting parent wakes up.
        expect(f.database.agentDelegations.get(task.id)?.receipt.status).toBe('human_intervened');

        // Hand-back and auto-hand-back are permanently refused.
        expect(() => handlers['agent.delegation.handBack']({ delegationId: task.id })).toThrow(
            expect.objectContaining({ code: 'CONFLICT', details: { reason: 'not_taken_over' } }),
        );
        expect(f.service.handBacks.autoHandBack(task.receipt.sessionId)).toBe('not_taken_over');

        // Delegating Agent cannot start a fresh task into the detached Session.
        await expect(
            f.service.create(randomUUID(), f.authority, {
                projectId: f.project.id,
                sessionId: task.receipt.sessionId,
                provider: 'claude',
                prompt: 'Synthetic new task',
            }),
        ).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'session_taken_over' } });
    });

    it('refuses detaching an independent or ordinary Session', async () => {
        const f = await delegatedFixture();
        const independent = await f.delegate({ independent: true });
        const handlers = createDelegationHandlers(f.service, f.database);

        expect(() =>
            handlers['agent.delegation.detach']({ sessionId: independent.receipt.sessionId }),
        ).toThrow(
            expect.objectContaining({ code: 'CONFLICT', details: { reason: 'not_delegated' } }),
        );
        expect(() => handlers['agent.delegation.detach']({ sessionId: f.callerSessionId })).toThrow(
            expect.objectContaining({ code: 'CONFLICT', details: { reason: 'not_delegated' } }),
        );
    });

    it('routes terminal-less tasks through service save and skips duplicate side effects on racing detach', async () => {
        const onReceiptChanged = vi.fn();
        const onSessionDetached = vi.fn();
        const f = await delegatedFixture({ onReceiptChanged });
        const task = await f.delegate();
        // Simulate a task that has not been bound to a Terminal yet (for example, still launching).
        const existing = f.database.agentDelegations.get(task.id)!;
        f.database.agentDelegations.save({
            ...existing,
            receipt: { ...existing.receipt, terminalId: undefined },
        });
        onReceiptChanged.mockClear();

        const handlers = createDelegationHandlers(f.service, f.database, { onSessionDetached });
        const first = await handlers['agent.delegation.detach']({
            sessionId: task.receipt.sessionId,
        });
        expect(first.status).toBe('detached');
        expect(onReceiptChanged).toHaveBeenCalledWith(
            expect.objectContaining({
                delegationId: task.id,
                status: 'human_intervened',
                failure: 'human_input',
            }),
            expect.objectContaining({ delegationId: task.id }),
        );
        expect(f.database.agentDelegations.get(task.id)?.hasHumanIntervention).toBe(true);

        // Simulate a concurrent detach call that saw `detachedAt === undefined` before losing the SQLite UPDATE race.
        const secondTask = await f.delegate();
        const storedDetachedAt = 123_456;
        vi.spyOn(f.database.createdSessions, 'detach').mockReturnValueOnce(false);
        const originalGetSession = f.database.getSession.bind(f.database);
        let reads = 0;
        vi.spyOn(f.database, 'getSession').mockImplementation((id) => {
            const session = originalGetSession(id);
            if (!session || id !== secondTask.receipt.sessionId) return session;
            reads += 1;
            return reads === 1 ? session : { ...session, detachedAt: storedDetachedAt };
        });
        onSessionDetached.mockClear();

        const raced = await handlers['agent.delegation.detach']({
            sessionId: secondTask.receipt.sessionId,
        });
        expect(raced).toEqual({ status: 'already_detached', detachedAt: storedDetachedAt });
        expect(onSessionDetached).not.toHaveBeenCalled();
    });
});
