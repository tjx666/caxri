import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Principal } from '@caxri/protocol';
import { afterEach, describe, expect, it } from 'vitest';

import { buildMobileDashboard } from '../../../core/mobile/dashboard';
import { CaxriDatabase } from '../../db/repository';
import { RecordQueryService } from '../records';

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

async function seed(archivedCount: number) {
    const directory = await mkdtemp(join(tmpdir(), 'caxri-work-summary-'));
    directories.push(directory);
    const database = new CaxriDatabase(join(directory, 'state.db'));
    connections.push(database);
    const roots = [join(directory, 'a'), join(directory, 'hidden')];
    await Promise.all(roots.map((root) => mkdir(root)));
    const project = database.createProject(roots[0]);
    const hiddenProject = database.createProject(roots[1]);
    database.createSession(project.id, 'shell', undefined, { windowKey: 'main' });
    const creator = database.createSession(project.id, 'shell', undefined, { windowKey: 'main' });
    const hiddenCreator = database.createSession(hiddenProject.id, 'shell', undefined, {
        windowKey: 'main',
    });
    for (const parent of [creator.session, hiddenCreator.session])
        database.createSession(project.id, 'shell', undefined, {
            windowKey: 'main',
            createdBySessionId: parent.id,
            createdByRelation: 'delegated',
        });
    for (let index = 0; index < archivedCount; index += 1) {
        // The global Terminal cap scales with memory down to 32 on a small CI runner, so with the five Terminals
        // above only the first 20 archived Sessions own one.
        const archived = database.createSession(
            project.id,
            index < 20 ? 'shell' : null,
            undefined,
            { windowKey: 'main' },
        );
        database.archiveSession(archived.session.id);
    }
    database.archiveSession(creator.session.id);
    database.archiveSession(hiddenCreator.session.id);
    database.hideProject(hiddenProject.id);
    return database;
}

function service(database: CaxriDatabase, isTrimmed: boolean) {
    return new RecordQueryService(
        {
            currentProjectId: () => {},
            currentSessionId: () => {},
            projects: () => database.listVisibleProjects(),
            sessions: () => database.listVisibleSessions(),
            terminals: () => database.listTerminals(),
            ...(isTrimmed && {
                activeSessionsWithArchivedCreators: () =>
                    database.visibleRecords.listActiveSessionsWithArchivedCreators(),
                activeTerminals: () => database.visibleRecords.listActiveTerminals(),
                workSummaryRows: () => database.listWorkSummaryRows(),
            }),
        },
        '/home',
    );
}

describe('work summary rows', () => {
    it('skips archived Sessions and their Terminals but keeps visible archived creators', async () => {
        const database = await seed(40);
        const rows = database.listWorkSummaryRows();

        expect(rows.sessions.every((session) => session.archivedAt === undefined)).toBe(true);
        const liveIds = new Set(rows.sessions.map(({ id }) => id));
        expect(rows.terminals.length).toBeGreaterThan(0);
        expect(rows.terminals.every(({ sessionId }) => liveIds.has(sessionId))).toBe(true);
        expect(database.listTerminals().length).toBeGreaterThan(rows.terminals.length);
        // The creator in the hidden Project was never in the visible list, so it never counted as archived.
        expect(rows.archivedSessionIds.size).toBe(1);
        expect(service(database, true).workSummary()).toEqual(
            service(database, false).workSummary(),
        );
    });

    it('reads a mostly-archived history faster than the full lists', async () => {
        const database = await seed(1500);
        const time = (isTrimmed: boolean): number => {
            const reader = service(database, isTrimmed);
            reader.workSummary();
            const startedAt = performance.now();
            for (let run = 0; run < 5; run += 1) reader.workSummary();
            return (performance.now() - startedAt) / 5;
        };
        const full = time(false);
        const trimmed = time(true);
        // Reported for the performance record; the equivalence test above owns correctness.
        console.log(
            `CAXRI_WORK_SUMMARY_BENCHMARK full=${full.toFixed(1)}ms trimmed=${trimmed.toFixed(1)}ms`,
        );
        expect(trimmed).toBeLessThan(full);
    }, 60_000);

    it('serves active-session paired-device dashboard reads identically to full scans while skipping archived history', async () => {
        const database = await seed(1500);
        const visibleProjects = database.listVisibleProjects();
        const device: Extract<Principal, { kind: 'paired-device' }> = {
            deviceId: 'device-1',
            generation: 1,
            id: 'device-1',
            kind: 'paired-device',
            projectIds: visibleProjects.map(({ id }) => id),
            role: 'control',
        };
        const readDashboard = (isTrimmed: boolean) => {
            const reader = service(database, isTrimmed);
            const projects = reader.project({ mode: 'list' }, device).projects;
            const sessionResult = reader.session(
                { activeWithArchivedCreators: isTrimmed, mode: 'list' },
                device,
            );
            const terminals = reader.terminal(
                { activeSessionsOnly: isTrimmed, mode: 'list' },
                device,
            ).terminals;
            return buildMobileDashboard({
                deviceRole: device.role,
                hostDisplayName: 'Workstation',
                projects,
                sessions: sessionResult.sessions,
                terminals,
            });
        };

        expect(readDashboard(true)).toEqual(readDashboard(false));

        const measure = (isTrimmed: boolean): number => {
            readDashboard(isTrimmed);
            const startedAt = performance.now();
            for (let run = 0; run < 5; run += 1) readDashboard(isTrimmed);
            return (performance.now() - startedAt) / 5;
        };
        const full = measure(false);
        const trimmed = measure(true);
        console.log(
            `CAXRI_MOBILE_DASHBOARD_ACTIVE_ONLY_BENCHMARK full=${full.toFixed(1)}ms trimmed=${trimmed.toFixed(1)}ms`,
        );
        expect(trimmed).toBeLessThan(full);
    }, 60_000);
});
