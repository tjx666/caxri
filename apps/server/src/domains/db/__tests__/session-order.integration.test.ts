import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { compareSessionSidebarOrder } from '@caxri/protocol';
import { afterEach, describe, expect, it } from 'vitest';

import { CaxriDatabase } from '../repository';

const directories: string[] = [];
const connections: CaxriDatabase[] = [];
afterEach(async () => {
    for (const connection of connections) connection.close();
    connections.length = 0;
    await Promise.all(
        directories.map((directory) => rm(directory, { recursive: true, force: true })),
    );
    directories.length = 0;
});

async function fixture() {
    const directory = await mkdtemp(join(tmpdir(), 'caxri-session-order-'));
    directories.push(directory);
    const path = join(directory, 'state.db');
    const database = new CaxriDatabase(path);
    connections.push(database);
    const project = database.createProject(directory);
    const [a, b, c] = Array.from(
        { length: 3 },
        () => database.createSession(project.id, null).session,
    );
    const order = () =>
        database
            .listSessions(project.id)
            .filter((row) => row.archivedAt === undefined)
            .toSorted(compareSessionSidebarOrder)
            .map((row) => row.id);
    return { database, path, directory, project, a, b, c, order };
}

describe('Session sidebar order', () => {
    it('persists a relative move without manufacturing activity or changing selection', async () => {
        const { database, path, project, a, b, c, order } = await fixture();
        database.selectSession(c.id, 'main');
        expect(order()).toEqual([c.id, b.id, a.id]);
        database.reorderSession(a.id, c.id, 'before');
        expect(order()).toEqual([a.id, c.id, b.id]);
        expect(database.getSession(a.id)?.sessionActivityAt).toBe(a.sessionActivityAt);
        expect(database.windowOpenSessions.get('main').activeSessionId).toBe(c.id);
        database.selectSession(b.id, 'main');
        expect(order()).toEqual([a.id, c.id, b.id]);
        connections.splice(connections.indexOf(database), 1);
        database.close();
        const reopened = new CaxriDatabase(path);
        connections.push(reopened);
        expect(
            reopened
                .listSessions(project.id)
                .toSorted(compareSessionSidebarOrder)
                .map((row) => row.id),
        ).toEqual([a.id, c.id, b.id]);
    });

    it.each([
        'user_submission',
        'agent_started',
        'agent_waiting',
        'agent_completed',
        'agent_failed',
    ] as const)(
        'promotes only the affected Session on %s and preserves dragged neighbors',
        async (reason) => {
            const { database, project, a, b, c, order } = await fixture();
            database.reorderSession(a.id, c.id, 'before');
            database.touchSessionActivity(b.id, reason);
            expect(order()).toEqual([b.id, a.id, c.id]);
            const fresh = database.createSession(project.id, null).session;
            expect(order()).toEqual([fresh.id, b.id, a.id, c.id]);
        },
    );

    it('resolves the anchor after intervening activity and lets later activity win', async () => {
        const { database, a, b, c, order } = await fixture();
        database.touchSessionActivity(b.id, 'agent_completed');
        database.reorderSession(a.id, b.id, 'before');
        expect(order()).toEqual([a.id, b.id, c.id]);
        database.touchSessionActivity(b.id, 'agent_waiting');
        expect(order()).toEqual([b.id, a.id, c.id]);
    });

    it('rejects missing, archived, and cross-Project anchors without partial changes', async () => {
        const { database, directory, a, b, c, order } = await fixture();
        const other = database.createProject(join(directory, 'other'));
        const foreign = database.createSession(other.id, null).session;
        for (const anchor of ['missing', foreign.id])
            expect(() => database.reorderSession(a.id, anchor, 'before')).toThrow();
        database.archiveSession(b.id);
        expect(() => database.reorderSession(a.id, b.id, 'before')).toThrow();
        expect(() => database.reorderSession(b.id, c.id, 'after')).toThrow();
        expect(order()).toEqual([c.id, a.id]);
        database.reorderSession(a.id, a.id, 'before');
        expect(order()).toEqual([c.id, a.id]);
    });

    it('lifts a restored Session above its Project without manufacturing activity', async () => {
        const { database, a, b, c, order } = await fixture();
        expect(order()).toEqual([c.id, b.id, a.id]);
        database.archiveSession(a.id);
        database.unarchiveSessions([a.id]);
        expect(order()).toEqual([a.id, c.id, b.id]);
        expect(database.getSession(a.id)).toMatchObject({
            sessionActivityAt: a.sessionActivityAt,
            sessionActivityReason: a.sessionActivityReason,
        });
    });

    it('restores a batch in the order it was given and leaves other Projects alone', async () => {
        const { database, directory, a, b, c, order } = await fixture();
        const other = database.createProject(join(directory, 'other'));
        const [first, second] = Array.from(
            { length: 2 },
            () => database.createSession(other.id, null).session,
        );
        const otherOrder = () =>
            database
                .listSessions(other.id)
                .toSorted(compareSessionSidebarOrder)
                .map((row) => row.id);
        expect(otherOrder()).toEqual([second.id, first.id]);
        database.archiveSession(a.id);
        database.archiveSession(c.id);
        database.unarchiveSessions([a.id, c.id]);
        expect(order()).toEqual([a.id, c.id, b.id]);
        expect(otherOrder()).toEqual([second.id, first.id]);
    });

    /**
     * Reopen Closed Item reverses one archive, so it asks for `unchanged`: a row that came back on top would have
     * quietly rewritten an order the user built by dragging.
     */
    it('keeps a dragged position when the restore asks to leave it unchanged', async () => {
        const { database, a, b, c, order } = await fixture();
        database.reorderSession(a.id, c.id, 'before');
        expect(order()).toEqual([a.id, c.id, b.id]);
        database.archiveSession(c.id);
        database.unarchiveSessions([c.id], 'unchanged');
        expect(order()).toEqual([a.id, c.id, b.id]);
    });

    it('selects the row below the archived Session in sidebar order', async () => {
        const { database, a, b, c, order } = await fixture();
        expect(order()).toEqual([c.id, b.id, a.id]);
        database.selectSession(b.id, 'main');
        database.archiveSession(b.id);
        expect(database.windowOpenSessions.get('main').activeSessionId).toBe(a.id);
    });

    /**
     * A consult has no Projects tree row, and the Renderer gives one to whatever is selected, so landing on the
     * archived Session's own review made it reappear in the sidebar (issue #3942).
     */
    it('skips a consult Session with no row of its own when the archived Session created it', async () => {
        const { database, project, a, b, c } = await fixture();
        const consult = database.createSession(project.id, null, undefined, {
            createdBySessionId: c.id,
            createdByRelation: 'consult',
        }).session;
        database.reorderSession(consult.id, b.id, 'before');
        database.selectSession(c.id, 'main');
        database.archiveSession(c.id);
        expect(database.windowOpenSessions.get('main').activeSessionId).toBe(b.id);

        database.archiveSession(b.id);
        database.archiveSession(a.id);
        // Only the consult is left, and its creator is archived: nothing is selected rather than a retired consult.
        expect(database.windowOpenSessions.get('main').activeSessionId).toBeNull();
    });

    it('may land on a consult Session whose creator was deleted, since it is an ordinary row again', async () => {
        const { database, project, a, b, c } = await fixture();
        const consult = database.createSession(project.id, null, undefined, {
            createdBySessionId: a.id,
            createdByRelation: 'consult',
        }).session;
        database.deleteSession(a.id);
        database.reorderSession(consult.id, b.id, 'before');
        database.selectSession(c.id, 'main');
        database.archiveSession(c.id);
        expect(database.windowOpenSessions.get('main').activeSessionId).toBe(consult.id);
    });

    it('selects the row above in manual sidebar order when the archived Session was last', async () => {
        const { database, a, b, c, order } = await fixture();
        database.reorderSession(a.id, c.id, 'before');
        expect(order()).toEqual([a.id, c.id, b.id]);
        database.selectSession(b.id, 'main');
        database.archiveSession(b.id);
        expect(database.windowOpenSessions.get('main').activeSessionId).toBe(c.id);
    });

    it('skips delegated children of the archived host and of earlier archived hosts', async () => {
        const { database, directory, project, a, b, c } = await fixture();
        const child = database.createSession(project.id, null, undefined, {
            createdBySessionId: c.id,
            createdByRelation: 'delegated',
        }).session;
        database.reorderSession(child.id, b.id, 'before');
        database.selectSession(c.id, 'main');
        database.archiveSession(c.id);
        // Archiving host `c` skips its own delegated child and selects `b`.
        expect(database.windowOpenSessions.get('main').activeSessionId).toBe(b.id);

        // Archiving `b`, which sits directly above `c`'s retired delegated child, skips the retired child too.
        database.archiveSession(b.id);
        expect(database.windowOpenSessions.get('main').activeSessionId).toBe(a.id);

        // Only the retired delegated child remains after `a` is archived: selection becomes null instead of resurrecting it.
        database.archiveSession(a.id);
        expect(database.windowOpenSessions.get('main').activeSessionId).toBeNull();

        // Cross-Project grandchild created through an intermediate delegated child is also skipped.
        const worker = database.createProject(join(directory, 'worker'));
        const host2 = database.createSession(project.id, null).session;
        const middle = database.createSession(worker.id, null, undefined, {
            createdBySessionId: host2.id,
            createdByRelation: 'delegated',
        }).session;
        const grandchild = database.createSession(project.id, null, undefined, {
            createdBySessionId: middle.id,
            createdByRelation: 'delegated',
        }).session;
        const keeper = database.createSession(project.id, null).session;
        database.reorderSession(grandchild.id, keeper.id, 'before');
        database.selectSession(host2.id, 'main');
        database.archiveSession(host2.id);
        expect(database.windowOpenSessions.get('main').activeSessionId).toBe(keeper.id);
    });

    it('allows taken-over and waiting delegated children as fallback and skips them after hand-back', async () => {
        const { database, project, a, b, c } = await fixture();
        const taken = database.createSession(project.id, null, undefined, {
            createdBySessionId: c.id,
            createdByRelation: 'delegated',
        }).session;
        const now = Date.now();
        const firstTaskId = `dispatch-${'1'.padStart(64, '0')}`;
        const secondTaskId = `dispatch-${'2'.padStart(64, '0')}`;
        database.agentDelegations.insert({
            receipt: {
                delegationId: firstTaskId,
                projectId: project.id,
                sessionId: taken.id,
                provider: 'codex',
                status: 'human_intervened',
                settledAt: now,
                revision: 1,
                createdAt: now,
                updatedAt: now,
            },
            principal: { kind: 'human-cli', id: 'test' },
            input: {
                projectId: project.id,
                sessionId: taken.id,
                provider: 'codex',
                prompt: 'Synthetic task',
            },
            fingerprint: 'test',
            promptDigest: '0'.repeat(64),
            frozenLaunch: { executable: 'codex', args: [] },
            hasHumanIntervention: true,
            humanInterventionAt: now,
        });
        database.reorderSession(taken.id, b.id, 'before');
        database.selectSession(c.id, 'main');
        database.archiveSession(c.id);
        expect(database.windowOpenSessions.get('main').activeSessionId).toBe(taken.id);

        // Once a consumed hand-back runs a follow-up without human intervention, control is delegated again.
        database.agentDelegations.insert({
            receipt: {
                delegationId: secondTaskId,
                projectId: project.id,
                sessionId: taken.id,
                provider: 'codex',
                status: 'running',
                revision: 1,
                createdAt: now + 10,
                updatedAt: now + 10,
            },
            principal: { kind: 'human-cli', id: 'test' },
            input: {
                projectId: project.id,
                sessionId: taken.id,
                provider: 'codex',
                prompt: 'Synthetic follow-up',
            },
            fingerprint: 'test-2',
            promptDigest: '1'.repeat(64),
            frozenLaunch: { executable: 'codex', args: [] },
        });
        database.agentDelegations.handBacks.insert({
            id: 'grant-1',
            delegationId: firstTaskId,
            sessionId: taken.id,
            terminalId: 'term-1',
            launchId: 'launch-1',
            providerSessionId: 'prov-1',
            turnId: 'turn-1',
            inputEpoch: 0,
            callerTerminalId: 'caller-term-1',
            callerLaunchId: 'caller-launch-1',
            trigger: 'user',
            createdAt: now + 5,
        });
        database.agentDelegations.handBacks.consume('grant-1', secondTaskId, now + 10);
        database.selectSession(b.id, 'main');
        database.archiveSession(b.id);
        expect(database.windowOpenSessions.get('main').activeSessionId).toBe(a.id);

        // A waiting delegated child of an archived host stays eligible.
        const waitingCreated = database.createSession(project.id, 'claude', undefined, {
            createdBySessionId: a.id,
            createdByRelation: 'delegated',
        });
        const waiting = waitingCreated.session;
        database.updateAgentLifecycle({
            launchId: 'launch-waiting',
            phase: 'attentionRequested',
            provider: 'claude',
            terminalId: waitingCreated.terminal!.id,
        });
        expect(database.getSession(waiting.id)?.agentActivityState).toBe('waiting');
        database.selectSession(a.id, 'main');
        database.archiveSession(a.id);
        expect(database.windowOpenSessions.get('main').activeSessionId).toBe(waiting.id);
    });

    it('skips retired delegated children on deleteSession and hideProject', async () => {
        const { database, directory, project, a, b, c } = await fixture();
        const otherProject = database.createProject(join(directory, 'other'));
        const otherSession = database.createSession(otherProject.id, null, undefined, {
            windowKey: 'main',
        }).session;
        const retiredChild = database.createSession(project.id, null, undefined, {
            createdBySessionId: c.id,
            createdByRelation: 'delegated',
        }).session;
        database.archiveSession(c.id);
        database.reorderSession(retiredChild.id, b.id, 'before');

        database.selectSession(otherSession.id, 'main');
        database.hideProject(otherProject.id);
        expect(database.windowOpenSessions.get('main').activeSessionId).toBe(b.id);

        database.deleteSession(b.id);
        expect(database.windowOpenSessions.get('main').activeSessionId).toBe(a.id);
    });
});
