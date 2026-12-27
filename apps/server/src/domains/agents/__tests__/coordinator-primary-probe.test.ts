import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AgentProvider } from '@caxri/protocol';
import { agentProviderIds } from '@caxri/protocol';
import { StructuredLogger } from '@caxri/system';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CaxriDatabase } from '../../db/repository';
import { AgentCoordinator } from '../coordinator';
import type { AgentAdapter } from '../service';
import { AgentService } from '../service';

const loggers: StructuredLogger[] = [];
const temporaryDirectories: string[] = [];

function createAgents(snapshot: AgentAdapter['snapshot']): AgentService {
    const renameSession: AgentAdapter['renameSession'] = () => new Promise<never>(() => {});
    const adapters = Object.fromEntries(
        agentProviderIds.map((provider) => [provider, { provider, renameSession, snapshot }]),
    ) as Record<AgentProvider, AgentAdapter>;
    return new AgentService(undefined, adapters);
}

afterEach(async () => {
    const pendingLoggers = [...loggers];
    loggers.length = 0;
    await Promise.all(pendingLoggers.map((logger) => logger.flush()));
    const pendingCleanup = [...temporaryDirectories];
    temporaryDirectories.length = 0;
    await Promise.all(pendingCleanup.map((path) => rm(path, { recursive: true, force: true })));
});

describe('AgentCoordinator primary probe deduplication', () => {
    it('collapses duplicate synchronous primary-Agent probes inside one turn and probes again on the next', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'caxri-agent-primary-dedup-'));
        temporaryDirectories.push(directory);
        const database = new CaxriDatabase(join(directory, 'state.db'));
        const created = database.createSession(database.createProject(directory).id, 'codex');
        const snapshot = vi.fn<AgentAdapter['snapshot']>(() =>
            Promise.reject(new Error('probe exploded')),
        );
        const logger = new StructuredLogger(join(directory, 'logs'));
        loggers.push(logger);
        const coordinator = new AgentCoordinator(
            database,
            createAgents(snapshot),
            () => {},
            logger,
        );

        try {
            coordinator.probeSessionPrimaryAgent(created.session.id);
            coordinator.probeSessionPrimaryAgent(created.session.id);
            await expect.poll(() => snapshot.mock.calls.length).toBe(1);
            await new Promise((resolve) => setTimeout(resolve, 20));
            expect(snapshot).toHaveBeenCalledTimes(1);

            await Promise.resolve();
            coordinator.probeSessionPrimaryAgent(created.session.id);
            await expect.poll(() => snapshot.mock.calls.length).toBe(2);
        } finally {
            await coordinator.close();
            database.close();
        }
    });
});
