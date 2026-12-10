// eslint-disable-next-line unicorn/name-replacements -- this file tests `application.ts`, the CLI composition root's documented name (see project-architecture).
import type { ProtocolWelcome } from '@caxri/protocol';
import { CAXRI_PROTOCOL_VERSION, MAX_DELEGATION_WAIT_TIMEOUT_MS } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import type { CliIo, CliServerClient } from '../application';
import { runCli } from '../application';

function io() {
    let stdout = '';
    let stderr = '';
    const value: CliIo = {
        stderrIsTTY: false,
        stdinIsTTY: false,
        stdoutIsTTY: false,
        writeStderr: (text) => {
            stderr += text;
        },
        writeStdout: (text) => {
            stdout += text;
        },
    };
    return { io: value, stderr: () => stderr, stdout: () => stdout };
}

function server(result: unknown, method: string): CliServerClient {
    return {
        close: vi.fn(),
        request: vi.fn(() => Promise.resolve(result)),
        requestWithId: vi.fn(() => Promise.resolve(result)),
        welcome: {
            protocolVersion: CAXRI_PROTOCOL_VERSION,
            principal: { kind: 'human-cli', id: 'cli-test' },
            capabilities: ['agents.delegate'],
            commands: [method],
        } satisfies ProtocolWelcome,
    };
}

describe('CLI --timeout ceilings', () => {
    it('accepts the delegation wait schema ceiling as --timeout without stretching the connect deadline', async () => {
        const client = server({ outcome: 'timeout' }, 'agent.delegation.wait');
        const connect = vi.fn(() => Promise.resolve(client));
        const output = io();

        await runCli(
            [
                'agent',
                'delegate',
                'wait',
                'task-1',
                '--timeout',
                String(MAX_DELEGATION_WAIT_TIMEOUT_MS),
                '--json',
            ],
            {
                connect,
                environment: {
                    CAXRI_USER_DATA_DIR: '/profiles/external',
                    CAXRI_DELEGATION_CLIENT_ID: 'd1decb80-7644-44fd-b821-a7d6678fb0eb',
                    CAXRI_DELEGATION_GENERATION: '1',
                    CAXRI_DELEGATION_TOKEN: 'ab'.repeat(32),
                    CODEX_THREAD_ID: 'thread-1',
                },
                io: output.io,
            },
        );
        expect(output.stderr()).not.toContain('--timeout');
        expect(connect).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: 120_000 }));
        expect(client.request).toHaveBeenCalledWith('agent.delegation.wait', {
            delegationId: 'task-1',
            timeoutMs: MAX_DELEGATION_WAIT_TIMEOUT_MS,
        });

        const above = io();
        await expect(
            runCli(
                [
                    'agent',
                    'delegate',
                    'wait',
                    'task-1',
                    '--timeout',
                    String(MAX_DELEGATION_WAIT_TIMEOUT_MS + 1),
                    '--json',
                ],
                { connect, io: above.io },
            ),
        ).resolves.not.toBe(0);
        expect(above.stderr()).toContain(
            `--timeout must be 100-${MAX_DELEGATION_WAIT_TIMEOUT_MS} milliseconds`,
        );
    });

    it('keeps the 120-second --timeout ceiling on commands without a longer long poll', async () => {
        const connect = vi.fn();
        const output = io();

        await expect(
            runCli(['agent', 'message', 'wait', '--timeout', '120001', '--json'], {
                connect,
                io: output.io,
            }),
        ).resolves.not.toBe(0);
        expect(connect).not.toHaveBeenCalled();
        expect(output.stderr()).toContain('--timeout must be 100-120000 milliseconds');
    });
});

describe('CLI waits that run until an outcome', () => {
    const environment = {
        CAXRI_USER_DATA_DIR: '/profiles/external',
        CAXRI_DELEGATION_CLIENT_ID: 'd1decb80-7644-44fd-b821-a7d6678fb0eb',
        CAXRI_DELEGATION_GENERATION: '1',
        CAXRI_DELEGATION_TOKEN: 'ab'.repeat(32),
        CODEX_THREAD_ID: 'thread-1',
    };

    /**
     * Answers each request with the next result, repeating the last one once the list runs out.
     */
    function sequence(method: string, results: readonly unknown[]): CliServerClient {
        const client = server(undefined, method);
        const queue = [...results];
        const next = () => Promise.resolve(queue.length > 1 ? queue.shift() : queue[0]);
        client.request = vi.fn(next);
        client.requestWithId = vi.fn(next);
        return client;
    }

    it('keeps polling delegate wait at the ceiling until a task settles when --timeout is omitted', async () => {
        const settled = { outcome: 'settled', receipt: { delegationId: 'task-1' } };
        const client = sequence('agent.delegation.wait', [
            { outcome: 'timeout' },
            { outcome: 'timeout' },
            settled,
        ]);
        const output = io();

        const code = await runCli(['agent', 'delegate', 'wait', 'task-1', '--json'], {
            connect: () => Promise.resolve(client),
            environment,
            io: output.io,
        });

        expect(code).toBe(0);
        expect(client.request).toHaveBeenCalledTimes(3);
        expect(client.request).toHaveBeenLastCalledWith('agent.delegation.wait', {
            delegationId: 'task-1',
            timeoutMs: MAX_DELEGATION_WAIT_TIMEOUT_MS,
        });
        expect(JSON.parse(output.stdout())).toEqual(settled);
    });

    it('keeps polling ask-wait until the question is answered when --timeout is omitted', async () => {
        const client = sequence('agent.delegation.askWait', [
            { outcome: 'timeout' },
            { outcome: 'answered', answer: 'yes' },
        ]);
        const output = io();

        const code = await runCli(['agent', 'delegate', 'ask-wait', 'question-1', '--json'], {
            connect: () => Promise.resolve(client),
            environment,
            io: output.io,
        });

        expect(code).toBe(0);
        expect(client.request).toHaveBeenCalledTimes(2);
        expect(JSON.parse(output.stdout())).toMatchObject({ outcome: 'answered' });
    });

    it('polls once with an explicit --timeout and exits TIMEOUT after printing the receipt', async () => {
        const client = sequence('agent.delegation.wait', [{ outcome: 'timeout' }]);
        const output = io();

        const code = await runCli(
            ['agent', 'delegate', 'wait', 'task-1', '--timeout', '1000', '--json'],
            { connect: () => Promise.resolve(client), environment, io: output.io },
        );

        expect(code).toBe(7);
        expect(client.request).toHaveBeenCalledTimes(1);
        expect(JSON.parse(output.stdout())).toEqual({ outcome: 'timeout' });
        expect(output.stderr()).toBe('');
    });

    it('keeps caxri request agent.delegation.wait a single request', async () => {
        const client = sequence('agent.delegation.wait', [
            { outcome: 'timeout' },
            { outcome: 'settled' },
        ]);
        const output = io();

        const code = await runCli(
            ['request', 'agent.delegation.wait', '--params', '{"delegationId":"task-1"}', '--json'],
            { connect: () => Promise.resolve(client), environment, io: output.io },
        );

        expect(code).toBe(0);
        expect(client.request).toHaveBeenCalledTimes(1);
        expect(JSON.parse(output.stdout())).toEqual({ outcome: 'timeout' });
    });
});
