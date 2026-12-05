import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AgentSnapshot } from '@caxri/protocol';
import { StructuredLogger } from '@caxri/system';
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as agentFunctions from '../agents';
import { AgentCoordinator, AgentService } from '../agents';
import { CaxriDatabase } from '../db';
import { SessionAutoNamingService } from '../session/naming/automatic';
import { SessionRenameService } from '../session/naming/rename';
import { createPendingAgentAdapters } from './create-test-domain-services';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
    const pending = [...cleanups];
    cleanups.length = 0;
    await Promise.all(pending.map((cleanup) => cleanup()));
    vi.restoreAllMocks();
});

/**
 * What `agy` writes for a Chinese conversation: an English Title Case summary.
 */
const PROVIDER_TITLE = 'Status Page Security And Sorting Analysis';

async function fixture() {
    const directory = await mkdtemp(join(tmpdir(), 'caxri-local-naming-'));
    const database = new CaxriDatabase(join(directory, 'state.db'));
    const projectId = database.createProject(directory).id;
    const created = database.createSession(projectId, 'antigravity', directory);
    const terminalId = created.terminal!.id;
    database.rebindAgentSession(terminalId, 'antigravity', 'agy-conversation');
    const snapshot = (): AgentSnapshot => ({
        provider: 'antigravity',
        available: true,
        status: 'completed',
        observedAt: Date.now() + 100,
        sessionId: 'agy-conversation',
        title: PROVIDER_TITLE,
        titleSource: 'automatic',
    });
    const renameSession = vi.fn();
    const agents = new AgentService(
        undefined,
        createPendingAgentAdapters({
            antigravity: {
                provider: 'antigravity',
                renameSession,
                snapshot: () => Promise.resolve(snapshot()),
            },
        }),
    );
    const logger = new StructuredLogger(join(directory, 'logs'));
    const coordinator = new AgentCoordinator(database, agents, () => {}, logger);
    const renames = new SessionRenameService(database, agents, coordinator, () => {}, logger);
    const service = new SessionAutoNamingService(
        database,
        agents,
        renames,
        { homeDirectory: directory, variables: {} },
        () => true,
        logger,
    );
    cleanups.push(async () => {
        await service.close();
        await coordinator.close();
        database.close();
        await logger.flush();
        await rm(directory, { recursive: true, force: true });
    });
    return {
        agents,
        database,
        renameSession,
        renames,
        service,
        sessionId: created.session.id,
        snapshot,
        terminalId,
    };
}

describe('Automatic naming for a provider without native rename', () => {
    it('names an Antigravity Session in the conversation language and keeps it over the provider title', async () => {
        const f = await fixture();
        f.database.updateAgentMetadata(f.terminalId, f.snapshot());
        expect(f.database.getSession(f.sessionId)?.title).toBe(PROVIDER_TITLE);
        vi.spyOn(agentFunctions, 'readAgentTitleContext').mockResolvedValue({
            opening: [
                { role: 'user', text: '看看状态页的安全问题和排序问题' },
                { role: 'assistant', text: '我先读状态页的排序实现。' },
            ],
            recent: [],
        });
        const generate = vi.spyOn(f.agents, 'generateTitle').mockResolvedValue('状态页安全与排序');

        f.service.observe({
            provider: 'antigravity',
            terminalId: f.terminalId,
            launchId: 'test-launch',
            phase: 'turnFinished',
            agentSessionId: 'agy-conversation',
        });

        await vi.waitFor(() =>
            expect(f.database.automaticSessionNaming(f.sessionId)?.status).toBe('complete'),
        );
        expect(generate).toHaveBeenCalledOnce();
        expect(f.database.getSession(f.sessionId)?.title).toBe('状态页安全与排序');
        expect(f.renameSession).not.toHaveBeenCalled();
        // The next metadata probe still reports the provider's English title; it must not replace Caxri's.
        f.database.updateAgentMetadata(f.terminalId, f.snapshot());
        expect(f.database.getSession(f.sessionId)?.title).toBe('状态页安全与排序');
    });

    it('leaves a Session the user renamed while the title was generating', async () => {
        const f = await fixture();
        vi.spyOn(agentFunctions, 'readAgentTitleContext').mockResolvedValue({
            opening: [
                { role: 'user', text: '排查状态页' },
                { role: 'assistant', text: '好的。' },
            ],
            recent: [],
        });
        const generation = Promise.withResolvers<string>();
        const generate = vi.spyOn(f.agents, 'generateTitle').mockReturnValue(generation.promise);

        f.service.observe({
            provider: 'antigravity',
            terminalId: f.terminalId,
            launchId: 'test-launch',
            phase: 'turnFinished',
            agentSessionId: 'agy-conversation',
        });
        await vi.waitFor(() => expect(generate).toHaveBeenCalled());
        await f.renames.rename(f.sessionId, 'Typed by hand');
        generation.resolve('状态页排查');
        // Let the resolved generation reach its eligibility check before asserting nothing was written.
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(f.database.getSession(f.sessionId)?.title).toBe('Typed by hand');
        expect(f.database.automaticSessionNaming(f.sessionId)?.status).not.toBe('complete');
    });
});
