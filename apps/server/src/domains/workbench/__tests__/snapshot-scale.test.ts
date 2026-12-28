import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, onTestFinished } from 'vitest';

import type { ConfigService } from '../../config';
import type { CaxriDatabaseConnection } from '../../db';
import { CaxriDatabase } from '../../db';
import { createWorkbenchSnapshots } from '../snapshot';

const config = {
    getErrors: () => [],
    getKeybindings: () => ({ value: [], conflicts: [] }),
    getSettings: () => ({ value: {} }),
    getTheme: () => ({ value: {} }),
} as unknown as ConfigService;

/**
 * Serialized bytes one archived Session may add to `app.bootstrap`: its record plus its slim Terminal summary. The slim
 * shape measures about 0.5 KiB; the budget leaves headroom for new fields and still fails if a full Terminal row or
 * `session_state` leaks back in. Documented in `project-architecture/references/performance.md`.
 */
const ARCHIVED_BYTES_PER_SESSION_BUDGET = 1024;
const RETIRED_SCALE_BOOTSTRAP_BYTES_BUDGET = 350 * 1024;

async function bootstrapWith(counts: { active: number; archived: number }) {
    const directory = await mkdtemp(join(tmpdir(), 'caxri-snapshot-scale-'));
    const database = new CaxriDatabase(join(directory, 'state.db'));
    onTestFinished(async () => {
        database.close();
        await rm(directory, { recursive: true, force: true });
    });
    const project = database.createProject(join(directory, 'project'));
    // Direct inserts bypass the per-Project Terminal cap, as a long-lived profile accumulates one per archived Session.
    const connection = (database as unknown as { db: CaxriDatabaseConnection }).db;
    const create = () => {
        const session = connection.sessions.insert({ projectId: project.id, title: 'Seeded' });
        const terminal = connection.terminals.insert({
            sessionId: session.id,
            kind: 'claude',
            cwd: directory,
            title: 'Claude',
        });
        connection.sessions.insertInitialState(session.id, terminal.id);
        return session;
    };
    const active = Array.from({ length: counts.active }, create);
    const archived = Array.from({ length: counts.archived }, create);
    for (const session of archived) database.archiveSession(session.id);

    // Counts every call the snapshot builder makes on the database, so the test sees reads, not wall-clock time.
    const calls = new Map<string, number>();
    const counted = new Proxy(database, {
        get(target, property, receiver) {
            const value: unknown = Reflect.get(target, property, receiver);
            if (typeof value !== 'function') return value;
            return (...arguments_: unknown[]) => {
                calls.set(String(property), (calls.get(String(property)) ?? 0) + 1);
                return (value as (...parameters: unknown[]) => unknown).apply(target, arguments_);
            };
        },
    });
    const snapshots = createWorkbenchSnapshots({
        automaticNamingNotices: () => [],
        configuration: config,
        database: counted,
        liveTerminalRecord: (terminal) => terminal,
        subagentSummaries: () => new Map(),
    });
    return { active, archived, calls, state: snapshots.bootstrap() };
}

describe('app.bootstrap scale with archived history', () => {
    it('keeps each archived Session within a bounded payload', async () => {
        const { active, archived, state } = await bootstrapWith({ active: 5, archived: 500 });
        const archivedIds = new Set(archived.map(({ id }) => id));
        const bytes = (value: unknown) => JSON.stringify(value).length;
        const archivedBytes =
            bytes(state.sessions.filter((session) => archivedIds.has(session.id))) +
            bytes(state.archivedTerminals);
        expect(state.archivedTerminals).toHaveLength(archived.length);
        expect(state.terminals).toHaveLength(active.length);
        expect(archivedBytes / archived.length).toBeLessThan(ARCHIVED_BYTES_PER_SESSION_BUDGET);
    });

    it('issues the same database reads however many Sessions are archived', async () => {
        const small = await bootstrapWith({ active: 5, archived: 10 });
        const large = await bootstrapWith({ active: 5, archived: 500 });
        // Equal call counts mean no per-archived-Session query (a `session_state` or binding read per row).
        expect(Object.fromEntries(large.calls)).toEqual(Object.fromEntries(small.calls));
        expect(large.state.sessionStates).toHaveLength(5);
    }, 60_000);

    it('slims retired children and excludes orphaned worktree Projects', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'caxri-snapshot-retired-scale-'));
        const database = new CaxriDatabase(join(directory, 'state.db'));
        onTestFinished(async () => {
            database.close();
            await rm(directory, { recursive: true, force: true });
        });
        const project = database.createProject(join(directory, 'project'));
        const connection = (database as unknown as { db: CaxriDatabaseConnection }).db;
        const addSession = (
            title: string,
            relation?: { createdBySessionId: string; createdByRelation: 'consult' | 'delegated' },
        ) => {
            const session = connection.sessions.insert({
                projectId: project.id,
                title,
                ...relation,
            });
            const terminal = connection.terminals.insert({
                sessionId: session.id,
                kind: 'claude',
                cwd: directory,
                title: 'Claude',
            });
            connection.sessions.insertInitialState(session.id, terminal.id);
            return { session, terminal };
        };

        for (let index = 0; index < 5; index += 1) addSession(`Active ${index}`);
        const worktreeProjects = Array.from({ length: 300 }, (_, index) =>
            database.createProject(join(directory, `wt-${index}`), project.id),
        );
        const hosts: string[] = [];
        const retiredConsultIds = new Set<string>();
        const retiredDelegatedIds = new Set<string>();
        for (let index = 0; index < 200; index += 1) {
            const { session: host } = addSession(`Host ${index}`);
            hosts.push(host.id);
            connection.sessions.setWorkbenchProject(host.id, worktreeProjects[index].id);
            const firstConsult = addSession(`Consult A ${index}`, {
                createdBySessionId: host.id,
                createdByRelation: 'consult',
            });
            const secondConsult = addSession(`Consult B ${index}`, {
                createdBySessionId: host.id,
                createdByRelation: 'consult',
            });
            retiredConsultIds.add(firstConsult.session.id);
            retiredConsultIds.add(secondConsult.session.id);
            if (index < 100) {
                const delegated = addSession(`Delegated ${index}`, {
                    createdBySessionId: host.id,
                    createdByRelation: 'delegated',
                });
                retiredDelegatedIds.add(delegated.session.id);
            }
            database.archiveSession(host.id);
        }

        const snapshots = createWorkbenchSnapshots({
            automaticNamingNotices: () => [],
            configuration: config,
            database,
            liveTerminalRecord: (terminal) => terminal,
            subagentSummaries: () => new Map(),
        });
        const state = snapshots.bootstrap();
        const sessionIds = new Set(state.sessions.map(({ id }) => id));
        const sessionStateIds = new Set(state.sessionStates.map(({ sessionId }) => sessionId));
        const slimmedTerminalSessionIds = new Set(
            state.archivedTerminals.map(({ sessionId }) => sessionId),
        );
        const worktreeProjectIds = new Set(worktreeProjects.map(({ id }) => id));

        expect(state.projects.filter((item) => worktreeProjectIds.has(item.id))).toHaveLength(0);
        for (const id of retiredConsultIds) expect(sessionIds.has(id)).toBe(false);
        for (const id of retiredDelegatedIds) {
            expect(sessionIds.has(id)).toBe(true);
            expect(slimmedTerminalSessionIds.has(id)).toBe(true);
            expect(sessionStateIds.has(id)).toBe(false);
        }
        expect(state.sessionStates).toHaveLength(5);
        expect(JSON.stringify(state).length).toBeLessThan(RETIRED_SCALE_BOOTSTRAP_BYTES_BUDGET);

        const summary = database.listWorkSummaryRows();
        const summarySessionIds = new Set(summary.sessions.map(({ id }) => id));
        const summaryTerminalSessionIds = new Set(
            summary.terminals.map(({ sessionId }) => sessionId),
        );
        for (const id of [...retiredConsultIds, ...retiredDelegatedIds]) {
            expect(summarySessionIds.has(id)).toBe(false);
            expect(summaryTerminalSessionIds.has(id)).toBe(false);
        }

        // Unarchiving a host restores its worktree Project and retired children on the next bootstrap.
        database.unarchiveSessions([hosts[0]]);
        const restored = snapshots.bootstrap();
        expect(restored.projects.some((item) => item.id === worktreeProjects[0].id)).toBe(true);
        const restoredSessionIds = new Set(restored.sessions.map(({ id }) => id));
        expect(restoredSessionIds.has(hosts[0])).toBe(true);
        for (const child of restored.sessions) {
            if (child.createdBySessionId !== hosts[0]) continue;
            expect(restoredSessionIds.has(child.id)).toBe(true);
        }
        expect(restored.sessionStates.some((item) => item.sessionId === hosts[0])).toBe(true);
    }, 60_000);

    it('keeps a retired consult slimmed when an included active Session references it', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'caxri-snapshot-consult-chain-'));
        const database = new CaxriDatabase(join(directory, 'state.db'));
        onTestFinished(async () => {
            database.close();
            await rm(directory, { recursive: true, force: true });
        });
        const project = database.createProject(join(directory, 'project'));
        const connection = (database as unknown as { db: CaxriDatabaseConnection }).db;
        const addSession = (
            title: string,
            relation?: { createdBySessionId: string; createdByRelation: 'consult' | 'delegated' },
        ) => {
            const session = connection.sessions.insert({
                projectId: project.id,
                title,
                ...relation,
            });
            const terminal = connection.terminals.insert({
                sessionId: session.id,
                kind: 'claude',
                cwd: directory,
                title: 'Claude',
            });
            connection.sessions.insertInitialState(session.id, terminal.id);
            return session;
        };

        const archivedHost = addSession('Archived host');
        const leafConsult = addSession('Leaf retired consult', {
            createdBySessionId: archivedHost.id,
            createdByRelation: 'consult',
        });
        const parentConsult = addSession('Parent retired consult', {
            createdBySessionId: archivedHost.id,
            createdByRelation: 'consult',
        });
        const childDelegated = addSession('Grandchild delegated', {
            createdBySessionId: parentConsult.id,
            createdByRelation: 'delegated',
        });
        database.archiveSession(archivedHost.id);

        const snapshots = createWorkbenchSnapshots({
            automaticNamingNotices: () => [],
            configuration: config,
            database,
            liveTerminalRecord: (terminal) => terminal,
            subagentSummaries: () => new Map(),
        });
        const state = snapshots.bootstrap();
        const sessionIds = new Set(state.sessions.map(({ id }) => id));
        const slimmedIds = new Set(state.archivedTerminals.map(({ sessionId }) => sessionId));
        const sessionStateIds = new Set(state.sessionStates.map(({ sessionId }) => sessionId));

        expect(sessionIds.has(leafConsult.id)).toBe(false);
        expect(sessionIds.has(parentConsult.id)).toBe(true);
        expect(slimmedIds.has(parentConsult.id)).toBe(true);
        expect(sessionStateIds.has(parentConsult.id)).toBe(false);
        expect(sessionIds.has(childDelegated.id)).toBe(true);
    });
});
