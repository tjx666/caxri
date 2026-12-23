import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { lstat, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

import { defaultAgentProviderSettings } from '@caxri/protocol';
import {
    defaultUnixSocketDirectory,
    ensureUnixSocketDirectory,
    StructuredLogger,
    unixSocketPath,
} from '@caxri/system';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentHookManager } from '../manager';

const loggers: StructuredLogger[] = [];
const temporaryDirectories: string[] = [];

afterEach(async () => {
    vi.restoreAllMocks();
    const pendingLoggers = [...loggers];
    loggers.length = 0;
    await Promise.all(pendingLoggers.map((logger) => logger.flush()));
    const pendingCleanup = [...temporaryDirectories];
    temporaryDirectories.length = 0;
    await Promise.all(pendingCleanup.map((path) => rm(path, { recursive: true, force: true })));
});

describe('AgentHookManager stale socket cleanup', () => {
    it('removes a stale hook socket left by a crashed Server Core for the same profile', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'caxri-agent-hooks-stale-socket-'));
        temporaryDirectories.push(directory);
        const userDataPath = join(directory, 'profile');
        await mkdir(userDataPath, { recursive: true });
        const profileId = createHash('sha256').update(userDataPath).digest('hex').slice(0, 16);
        const staleSocketPath = unixSocketPath(
            defaultUnixSocketDirectory(),
            `caxri-hooks-${profileId}-2147483646.sock`,
        );
        await ensureUnixSocketDirectory(staleSocketPath);
        const staleServer = createServer();
        staleServer.listen(staleSocketPath);
        await once(staleServer, 'listening');
        const logger = new StructuredLogger(join(directory, 'logs'));
        loggers.push(logger);
        const manager = new AgentHookManager({
            environment: { homeDirectory: directory, variables: {} },
            logger,
            onAuthorityLost: vi.fn(),
            onLaunchEnded: vi.fn(),
            onLaunchStarted: vi.fn(),
            onSignal: vi.fn(() => 'accepted' as const),
            discoverExecutable: () => Promise.resolve(process.execPath),
            hookExecutable: process.execPath,
            send: vi.fn(),
            sharedPath: join(directory, 'shared'),
            userDataPath,
        });

        try {
            await manager.initialize(structuredClone(defaultAgentProviderSettings));

            await expect(lstat(staleSocketPath)).rejects.toMatchObject({ code: 'ENOENT' });
        } finally {
            await manager.close();
            await new Promise<void>((resolve) => staleServer.close(() => resolve()));
            await rm(staleSocketPath, { force: true });
        }
    });
});
