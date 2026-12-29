import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

import type { TerminalKind, TerminalRecord } from '@caxri/protocol';
import { CaxriError } from '@caxri/protocol';
import { StructuredLogger } from '@caxri/system';
import type { spawn as spawnPty } from 'node-pty';
import { afterEach, expect, it, vi } from 'vitest';

import { createTestDomainServices } from '../../__tests__/support/domain-services';
import { LocalTerminalExecution } from '../../__tests__/support/local-terminal-execution';
import { CaxriDatabase } from '../db/repository';
import { createFakePty } from './create-test-domain-services';

const FAKE_APP_SERVER = join(
    import.meta.dirname,
    '..',
    'agent-chat',
    '__tests__',
    'fixtures',
    'fake-codex-app-server.ts',
);
const temporaryDirectories: string[] = [];

afterEach(async () => {
    const pendingDirectories = temporaryDirectories.slice();
    temporaryDirectories.length = 0;
    await Promise.all(pendingDirectories.map((path) => rm(path, { recursive: true, force: true })));
});

/**
 * Behaves like the private Terminal Host supervisor, which refuses every launch once it was shut down (`Terminal Host
 * is stopped`). The in-process adapter alone would keep launching after a shutdown and hide the failure a reopened
 * window hit.
 */
class SupervisedHostExecution extends LocalTerminalExecution {
    private isStopped = false;

    override reserve(record: TerminalRecord): Promise<void> {
        if (this.isStopped)
            return Promise.reject(new CaxriError('UNAVAILABLE', 'Terminal Host is stopped'));
        return super.reserve(record);
    }

    override shutdown(): ReturnType<LocalTerminalExecution['shutdown']> {
        this.isStopped = true;
        return super.shutdown();
    }
}

it('keeps Server Core serving Terminals and Chats after Terminate and Close', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'caxri-terminate-all-'));
    temporaryDirectories.push(directory);
    const projectRoot = join(directory, 'project');
    await mkdir(projectRoot);
    // Server Core spawns the resolved executable directly, so the fake app-server sits behind a launcher script.
    const launcher = join(directory, 'codex');
    await writeFile(
        launcher,
        `#!/bin/sh\nFAKE_CODEX_STATE_DIR='${join(directory, 'codex-state')}' exec '${process.execPath}' '${FAKE_APP_SERVER}' "$@"\n`,
    );
    await chmod(launcher, 0o755);
    const logger = new StructuredLogger(join(directory, 'logs'));
    const spawn = vi.fn<typeof spawnPty>(() => createFakePty());
    const domains = await createTestDomainServices({
        agentEnvironment: { homeDirectory: join(directory, 'home'), variables: {} },
        userDataPath: join(directory, 'user-data'),
        logger,
        send: () => {},
        terminal: {
            resolveExecutable: (kind: TerminalKind) =>
                Promise.resolve(kind === 'shell' ? '/bin/zsh' : launcher),
            spawn,
        },
        terminalExecution: new SupervisedHostExecution({ logger, spawn }),
        terminalRestoreGridWaitMs: 0,
    });
    const record = async (terminalId: string) =>
        (await domains.handlers['app.bootstrap']({})).terminals.find(
            (terminal) => terminal.id === terminalId,
        );

    try {
        const project = await domains.handlers['project.create']({ rootPath: projectRoot });
        // A Session whose Shell is parked and resumes when it is selected again.
        const parked = await domains.handlers['session.create']({
            projectId: project.id,
            defaultAgent: 'shell',
        });
        await domains.handlers['session.archive']({ sessionId: parked.session.id });
        await domains.handlers['session.unarchive']({
            sessionId: parked.session.id,
            placement: 'top',
        });
        expect((await record(parked.terminal!.id))?.lastProcessState).toBe('suspended');
        const working = await domains.handlers['session.create']({
            projectId: project.id,
            defaultAgent: 'shell',
        });
        const shellId = working.terminal!.id;
        const chat = await domains.handlers['session.create']({
            projectId: project.id,
            defaultAgent: 'codex',
            surface: 'chat',
        });
        const chatId = chat.terminal!.id;
        const readChat = () => domains.handlers['agentChat.read']({ terminalId: chatId });
        await vi.waitFor(async () => expect((await readChat()).status).toBe('ready'), {
            timeout: 5_000,
        });
        expect(await domains.handlers['terminal.runningCount']({})).toEqual({
            terminals: 1,
            chats: 1,
        });

        await domains.handlers['terminal.terminateAll']({});
        expect(await domains.handlers['terminal.runningCount']({})).toEqual({
            terminals: 0,
            chats: 0,
        });
        expect(await record(shellId)).toMatchObject({ lastProcessState: 'stopped' });
        expect(await record(chatId)).toMatchObject({
            lastProcessState: 'stopped',
            lastAgentProcessState: 'stopped',
        });

        // A terminated Terminal stays stopped when its Session is selected again.
        await domains.handlers['session.select']({ sessionId: working.session.id });
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect((await record(shellId))?.lastProcessState).toBe('stopped');

        // Selection still restores the work it parked before the terminate.
        await domains.handlers['session.select']({ sessionId: parked.session.id });
        await vi.waitFor(async () =>
            expect((await record(parked.terminal!.id))?.lastProcessState).toBe('running'),
        );

        const created = await domains.handlers['terminal.create']({
            sessionId: working.session.id,
            kind: 'shell',
        });
        expect(created.lastProcessState).toBe('running');
        const restarted = await domains.handlers['terminal.restart']({
            terminalId: shellId,
            mode: 'resume',
        });
        expect(restarted.lastProcessState).toBe('running');
        await vi.waitFor(async () => expect((await readChat()).status).toBe('ready'), {
            timeout: 5_000,
        });
        expect((await record(chatId))?.lastProcessState).toBe('running');
    } finally {
        await domains.close();
    }
});

it('preserves persisted usage-limit waits across update and serverStop restarts, but cancels them on windowClose', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'caxri-terminate-all-waits-'));
    temporaryDirectories.push(directory);
    const userDataPath = join(directory, 'user-data');
    const projectRoot = join(directory, 'project');
    await mkdir(projectRoot);
    const launcher = join(directory, 'codex');
    await writeFile(
        launcher,
        `#!/bin/sh\nFAKE_CODEX_STATE_DIR='${join(directory, 'codex-state')}' exec '${process.execPath}' '${FAKE_APP_SERVER}' "$@"\n`,
    );
    await chmod(launcher, 0o755);
    const open = (name: string) =>
        createTestDomainServices({
            agentEnvironment: { homeDirectory: join(directory, 'home'), variables: {} },
            userDataPath,
            logger: new StructuredLogger(join(directory, `logs-${name}`)),
            send: () => {},
            terminal: {
                resolveExecutable: (kind: TerminalKind) =>
                    Promise.resolve(kind === 'shell' ? '/bin/zsh' : launcher),
                spawn: () => createFakePty(),
            },
            terminalRestoreGridWaitMs: 0,
        });

    const domainsA = await open('a');
    const project = await domainsA.handlers['project.create']({ rootPath: projectRoot });
    const chat = await domainsA.handlers['session.create']({
        projectId: project.id,
        defaultAgent: 'codex',
        surface: 'chat',
    });
    const chatId = chat.terminal!.id;
    await domainsA.close();

    const resetsAt = Date.now() + 60 * 60 * 1_000;
    const waitAt = resetsAt + 60_000;
    const direct = new CaxriDatabase(join(userDataPath, 'caxri.db'));
    direct.setAppState('agentChatUsageLimitWaits', [
        {
            terminalId: chatId,
            turnId: 'turn-1',
            provider: 'codex',
            window: 'session',
            resetsAt,
            source: 'usageGuard',
            message: 'Paused at usage guard',
            failedAt: Date.now() - 1_000,
            attempt: 1,
            autoContinue: { status: 'waiting', at: waitAt },
        },
    ]);
    direct.close();

    const readPersistedWaits = () => {
        const database = new CaxriDatabase(join(userDataPath, 'caxri.db'));
        try {
            return database.getAppState('agentChatUsageLimitWaits') ?? [];
        } finally {
            database.close();
        }
    };

    const terminalWaitAt = async (domains: Awaited<ReturnType<typeof open>>) =>
        (await domains.handlers['app.bootstrap']({})).terminals.find((t) => t.id === chatId)
            ?.usageLimitWaitAt;

    // 1. Restart to Update stops the live Chat but keeps the durable wait in `app_state`.
    const domainsB = await open('b');
    try {
        await vi.waitFor(
            async () =>
                expect(
                    (await domainsB.handlers['agentChat.read']({ terminalId: chatId })).status,
                ).toBe('ready'),
            { timeout: 5_000 },
        );
        expect(await terminalWaitAt(domainsB)).toBe(waitAt);
        await domainsB.handlers['terminal.terminateAll']({ reason: 'update' });
    } finally {
        await domainsB.close();
    }
    expect(readPersistedWaits()).toEqual([
        expect.objectContaining({
            terminalId: chatId,
            autoContinue: { status: 'waiting', at: waitAt },
        }),
    ]);

    // 2. Restarted Server Core loads the preserved wait; `serverStop` also keeps it.
    const domainsC = await open('c');
    try {
        expect(await terminalWaitAt(domainsC)).toBe(waitAt);
        await vi.waitFor(
            async () =>
                expect(
                    (await domainsC.handlers['agentChat.read']({ terminalId: chatId })).status,
                ).toBe('ready'),
            { timeout: 5_000 },
        );
        await domainsC.handlers['terminal.terminateAll']({ reason: 'serverStop' });
    } finally {
        await domainsC.close();
    }
    expect(readPersistedWaits()).toEqual([
        expect.objectContaining({
            terminalId: chatId,
            autoContinue: { status: 'waiting', at: waitAt },
        }),
    ]);

    // 3. Explicit Terminate and Close (`windowClose`) cancels and removes the persisted wait.
    const domainsD = await open('d');
    try {
        expect(await terminalWaitAt(domainsD)).toBe(waitAt);
        await vi.waitFor(
            async () =>
                expect(
                    (await domainsD.handlers['agentChat.read']({ terminalId: chatId })).status,
                ).toBe('ready'),
            { timeout: 5_000 },
        );
        await domainsD.handlers['terminal.terminateAll']({ reason: 'windowClose' });
        expect(await terminalWaitAt(domainsD)).toBeUndefined();
    } finally {
        await domainsD.close();
    }
    expect(readPersistedWaits()).toEqual([]);
});
