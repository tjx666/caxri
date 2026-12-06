import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AgentProvider } from '@caxri/protocol';
import { StructuredLogger } from '@caxri/system';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CaxriDatabase } from '../../db/repository';
import { AgentCoordinator } from '../coordinator';
import { HOOK_TURN_PRESERVE_MS, UNKNOWN_RECOVERY_MS } from '../hook-launch-tracker';
import type { AgentAdapter } from '../service';
import { AgentService } from '../service';

const loggers: StructuredLogger[] = [];

function createLogger(...arguments_: ConstructorParameters<typeof StructuredLogger>) {
    const logger = new StructuredLogger(...arguments_);
    loggers.push(logger);
    return logger;
}

async function flushLoggers(): Promise<void> {
    const pendingLoggers = [...loggers];
    loggers.length = 0;
    await Promise.all(pendingLoggers.map((logger) => logger.flush()));
}
const temporaryDirectories: string[] = [];

afterEach(async () => {
    await flushLoggers();
    await Promise.all(
        temporaryDirectories.map((directory) => rm(directory, { force: true, recursive: true })),
    );
    temporaryDirectories.length = 0;
});

describe('AgentCoordinator Session Activity', () => {
    it('accepts a running latest turn as evidence after an explicit Terminal resume', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'caxri-agent-resume-activity-'));
        temporaryDirectories.push(directory);
        const database = new CaxriDatabase(join(directory, 'state.db'));
        const created = database.createSession(database.createProject(directory).id, 'codex');
        database.rebindAgentSession(created.terminal!.id, 'codex', 'resumed-thread');
        const snapshot: AgentAdapter['snapshot'] = () =>
            Promise.resolve({
                activitySource: 'latestTurn',
                activityTurnId: 'resumed-turn',
                available: true,
                observedAt: Date.now(),
                provider: 'codex',
                sessionId: 'resumed-thread',
                status: 'running',
            });
        const renameSession: AgentAdapter['renameSession'] = () => new Promise<never>(() => {});
        const adapters: Record<AgentProvider, AgentAdapter> = {
            claude: { provider: 'claude', renameSession, snapshot },
            codex: { provider: 'codex', renameSession, snapshot },
            grok: { provider: 'grok', renameSession, snapshot },
            antigravity: { provider: 'antigravity', renameSession, snapshot },
        };
        const coordinator = new AgentCoordinator(
            database,
            new AgentService(undefined, adapters),
            () => {},
            createLogger(join(directory, 'logs')),
        );

        try {
            coordinator.prepareTerminalResume(created.terminal!.id);
            await coordinator.probeTerminalNow(created.terminal!.id);
            expect(database.getSession(created.session.id)?.agentActivityState).toBe('running');
        } finally {
            await coordinator.close();
            database.close();
        }
    });

    it('does not derive Session activity from a process-only baseline probe', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'caxri-agent-process-baseline-'));
        temporaryDirectories.push(directory);
        const database = new CaxriDatabase(join(directory, 'state.db'));
        const project = database.createProject(directory);
        const idle = database.createSession(project.id, 'codex');
        const completed = database.createSession(project.id, 'codex');
        const staleRunning = database.createSession(project.id, 'codex');
        database.updateAgentLifecycle({
            launchId: 'completed-launch',
            phase: 'turnFinished',
            provider: 'codex',
            terminalId: completed.terminal!.id,
        });
        database.database
            .prepare('UPDATE terminals SET last_process_state = ? WHERE id IN (?, ?, ?)')
            .run('running', idle.terminal!.id, completed.terminal!.id, staleRunning.terminal!.id);
        database.database
            .prepare('UPDATE sessions SET agent_activity_state = ? WHERE id = ?')
            .run('running', staleRunning.session.id);
        const snapshot = vi.fn<AgentAdapter['snapshot']>(() =>
            Promise.resolve({
                provider: 'codex',
                status: 'unknown',
                observedAt: Date.now(),
                available: true,
            }),
        );
        const renameSession: AgentAdapter['renameSession'] = () => new Promise<never>(() => {});
        const adapters: Record<AgentProvider, AgentAdapter> = {
            claude: { provider: 'claude', renameSession, snapshot },
            codex: { provider: 'codex', renameSession, snapshot },
            grok: { provider: 'grok', renameSession, snapshot },
            antigravity: { provider: 'antigravity', renameSession, snapshot },
        };
        const coordinator = new AgentCoordinator(
            database,
            new AgentService(undefined, adapters),
            () => {},
            createLogger(join(directory, 'logs')),
        );

        try {
            coordinator.probeTerminal(idle.terminal!.id);
            coordinator.probeTerminal(completed.terminal!.id);
            coordinator.probeTerminal(staleRunning.terminal!.id);
            await vi.waitFor(() => expect(snapshot).toHaveBeenCalledTimes(3));
            expect(database.getSession(idle.session.id)).toMatchObject({
                agentActivityState: 'idle',
                sessionActivityReason: 'created',
            });
            expect(database.getSession(completed.session.id)).toMatchObject({
                agentActivityState: 'completed',
                sessionActivityReason: 'agent_completed',
            });
            expect(database.getSession(staleRunning.session.id)).toMatchObject({
                agentActivityState: 'unknown',
                sessionActivityReason: 'created',
            });
        } finally {
            await coordinator.close();
            database.close();
        }
    });

    it('distinguishes a stale Codex running baseline from reliable and newer activity', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'caxri-agent-running-baseline-'));
        temporaryDirectories.push(directory);
        const database = new CaxriDatabase(join(directory, 'state.db'));
        const project = database.createProject(directory);
        const session = database.createSession(project.id, 'codex');
        const claudeSession = database.createSession(project.id, 'claude');
        database.updateAgentLifecycle({
            launchId: 'completed-launch',
            phase: 'turnFinished',
            provider: 'codex',
            terminalId: session.terminal!.id,
        });
        const snapshot = vi
            .fn<AgentAdapter['snapshot']>()
            .mockImplementationOnce(() =>
                Promise.resolve({
                    provider: 'codex',
                    activitySource: 'latestTurn',
                    activityTurnId: 'stale-turn',
                    status: 'running',
                    observedAt: Date.now(),
                    available: true,
                }),
            )
            .mockImplementationOnce(() =>
                Promise.resolve({
                    provider: 'codex',
                    activitySource: 'latestTurn',
                    activityTurnId: 'new-turn',
                    status: 'running',
                    observedAt: Date.now(),
                    available: true,
                }),
            );
        const renameSession: AgentAdapter['renameSession'] = () => new Promise<never>(() => {});
        const claudeSnapshot = vi.fn<AgentAdapter['snapshot']>(() =>
            Promise.resolve({
                provider: 'claude',
                status: 'running',
                observedAt: Date.now(),
                available: true,
            }),
        );
        const adapters: Record<AgentProvider, AgentAdapter> = {
            claude: { provider: 'claude', renameSession, snapshot: claudeSnapshot },
            codex: { provider: 'codex', renameSession, snapshot },
            grok: { provider: 'grok', renameSession, snapshot },
            antigravity: { provider: 'antigravity', renameSession, snapshot },
        };
        const coordinator = new AgentCoordinator(
            database,
            new AgentService(undefined, adapters),
            () => {},
            createLogger(join(directory, 'logs')),
        );

        try {
            coordinator.probeTerminal(session.terminal!.id);
            await vi.waitFor(() => expect(snapshot).toHaveBeenCalledOnce());
            expect(database.getSession(session.session.id)).toMatchObject({
                agentActivityState: 'completed',
                sessionActivityReason: 'agent_completed',
            });
            coordinator.probeTerminal(session.terminal!.id);
            await vi.waitFor(() => expect(snapshot).toHaveBeenCalledTimes(2));
            expect(database.getSession(session.session.id)).toMatchObject({
                agentActivityState: 'running',
                sessionActivityReason: 'agent_started',
            });
            coordinator.probeTerminal(claudeSession.terminal!.id);
            await vi.waitFor(() => expect(claudeSnapshot).toHaveBeenCalledOnce());
            expect(database.getSession(claudeSession.session.id)).toMatchObject({
                agentActivityState: 'running',
                sessionActivityReason: 'created',
            });
        } finally {
            await coordinator.close();
            database.close();
        }
    });

    it('keeps a running Chat turn active past unknown-evidence and hard-timeout windows while refreshing titles', async () => {
        vi.useFakeTimers();
        const directory = await mkdtemp(join(tmpdir(), 'caxri-agent-chat-running-'));
        temporaryDirectories.push(directory);
        const database = new CaxriDatabase(join(directory, 'state.db'));
        const project = database.createProject(directory);
        const created = database.createSession(project.id, null);
        const terminal = database.createTerminal(
            created.session.id,
            'antigravity',
            undefined,
            'chat',
        );
        const terminalId = terminal.id;
        let title = 'Initial chat title';
        const snapshot = vi.fn<AgentAdapter['snapshot']>(() =>
            Promise.resolve({
                provider: 'antigravity',
                status: 'unknown',
                title,
                observedAt: Date.now(),
                available: true,
            }),
        );
        const renameSession: AgentAdapter['renameSession'] = () => new Promise<never>(() => {});
        const adapters: Record<AgentProvider, AgentAdapter> = {
            claude: { provider: 'claude', renameSession, snapshot },
            codex: { provider: 'codex', renameSession, snapshot },
            grok: { provider: 'grok', renameSession, snapshot },
            antigravity: { provider: 'antigravity', renameSession, snapshot },
        };
        const coordinator = new AgentCoordinator(
            database,
            new AgentService(undefined, adapters),
            () => {},
            createLogger(join(directory, 'logs')),
        );

        try {
            coordinator.beginTerminalLaunch(terminalId, 'chat-launch-1');
            expect(
                coordinator.observeLifecycleSignal({
                    agentSessionId: 'antigravity-chat-1',
                    launchId: 'chat-launch-1',
                    phase: 'turnStarted',
                    provider: 'antigravity',
                    terminalId,
                }),
            ).toBe('accepted');
            expect(database.getSession(created.session.id)?.agentActivityState).toBe('running');

            await coordinator.probeTerminalNow(terminalId);
            await vi.advanceTimersByTimeAsync(UNKNOWN_RECOVERY_MS + 10_000);
            await coordinator.probeTerminalNow(terminalId);
            expect(database.getSession(created.session.id)).toMatchObject({
                agentActivityState: 'running',
                title: 'Initial chat title',
            });

            title = 'Refreshed chat title';
            await vi.advanceTimersByTimeAsync(HOOK_TURN_PRESERVE_MS + 10_000);
            await coordinator.probeTerminalNow(terminalId);
            expect(database.getSession(created.session.id)).toMatchObject({
                agentActivityState: 'running',
                title: 'Refreshed chat title',
            });

            expect(
                coordinator.observeLifecycleSignal({
                    agentSessionId: 'antigravity-chat-1',
                    launchId: 'chat-launch-1',
                    phase: 'turnFinished',
                    provider: 'antigravity',
                    terminalId,
                }),
            ).toBe('accepted');
            expect(database.getSession(created.session.id)?.agentActivityState).toBe('completed');
        } finally {
            await coordinator.close();
            database.close();
            vi.useRealTimers();
        }
    });
});
