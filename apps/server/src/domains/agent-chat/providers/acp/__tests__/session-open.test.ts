import type { Buffer } from 'node:buffer';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import type { AgentChatSessionHost } from '../../../chat-provider';
import { AgentChatStartError } from '../../../chat-provider';
import type { JsonRpcConnection } from '../../../json-rpc-connection';
import { StartTimings } from '../../start-timings';
import { connectAndOpenAcpSession } from '../session-open';
import { AcpUpdates } from '../updates';

interface RpcFrame {
    id?: number;
    method?: string;
    params?: Record<string, unknown>;
}

/**
 * A fake ACP child process whose stdin parses each outgoing JSON-RPC frame and passes it to `onRequest`.
 */
function fakeAcpChild(onRequest: (frame: RpcFrame, send: (value: unknown) => void) => void) {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    let buffer = '';
    const send = (value: unknown) => {
        stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', ...(value as Record<string, unknown>) })}\n`,
        );
    };
    stdin.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        let newline = buffer.indexOf('\n');
        while (newline !== -1) {
            const line = buffer.slice(0, newline);
            buffer = buffer.slice(newline + 1);
            if (line.trim()) {
                const frame = JSON.parse(line) as RpcFrame;
                if (frame.method === 'initialize' && frame.id !== undefined) {
                    send({
                        id: frame.id,
                        result: {
                            protocolVersion: 1,
                            agentInfo: { name: 'antigravity', version: '1.6.5' },
                        },
                    });
                } else {
                    onRequest(frame, send);
                }
            }
            newline = buffer.indexOf('\n');
        }
    });
    // eslint-disable-next-line unicorn/prefer-event-target -- ChildProcess exposes EventEmitter, which this test seam mirrors.
    const emitter = new EventEmitter();
    let hasClosed = false;
    const emitClose = (exitCode: number | null, signal: NodeJS.Signals | null) => {
        if (hasClosed) return;
        hasClosed = true;
        emitter.emit('close', exitCode, signal);
    };
    const child = Object.assign(emitter, {
        stdin,
        stdout,
        stderr: new PassThrough(),
        pid: undefined,
        exitCode: null,
        signalCode: null,
        kill: () => {
            emitClose(null, 'SIGTERM');
            return true;
        },
    });
    // Real ACP children exit on stdin EOF; ProviderProcess waits for `close` when `pid` is undefined.
    stdin.once('end', () => emitClose(0, null));
    return {
        child: child as unknown as ChildProcessWithoutNullStreams,
        emitExit: () => emitClose(1, null),
    };
}

function openSession(
    onRequest: (
        frame: RpcFrame,
        send: (value: unknown) => void,
        controls: { emitExit: () => void },
    ) => void,
    options: { sessionOpenTimeoutMs?: number; sessionId?: string } = {},
) {
    let activeConnection: JsonRpcConnection | undefined;
    const timings = new StartTimings();
    const updates = new AcpUpdates({
        apply: vi.fn(),
        activeTurnId: () => {},
        presentation: {
            nameAndSubject: () => ({ name: 'tool' }),
            shellCommand: () => '',
            isRejected: () => false,
        },
    });
    const fake = fakeAcpChild((frame, send) => onRequest(frame, send, { emitExit: fake.emitExit }));
    const host = {
        cwd: '/project',
        executable: '/fake/agy',
        environment: {},
        clientVersion: '0.0.0-test',
        sessionOpenTimeoutMs: options.sessionOpenTimeoutMs ?? 80,
        apply: vi.fn(),
        spawnProcess: () => fake.child,
    } as unknown as AgentChatSessionHost;
    const sessionId = options.sessionId ?? 'session-1';
    const promise = connectAndOpenAcpSession({
        dialect: {
            provider: 'antigravity',
            label: 'Antigravity',
            settledReplayTurns: 'completed',
        },
        host,
        arguments_: ['acp'],
        isCurrent: (connection) => connection === activeConnection,
        onConnection: (connection) => {
            activeConnection = connection;
        },
        onNotification: () => {},
        onServerRequest: () => {},
        onEnd: () => {},
        isSessionBound: true,
        sessionId,
        sessionParameters: () => ({ cwd: '/project', mcpServers: [] }),
        newSessionParameters: () => ({ cwd: '/project', mcpServers: [] }),
        timings,
        updates,
    });
    return { promise, timings, child: fake.child };
}

describe('connectAndOpenAcpSession session/load', () => {
    it('classifies a timeout as handshake_failed and records phase timings', async () => {
        const { promise, timings } = openSession(() => {}, { sessionOpenTimeoutMs: 60 });
        await expect(promise).rejects.toSatisfy((error: unknown) => {
            expect(error).toBeInstanceOf(AgentChatStartError);
            expect(error).toMatchObject({
                reason: 'handshake_failed',
                diagnostics: { phase: 'session_load', cause: 'timeout' },
            });
            return true;
        });
        expect(timings.values.initializeMs).toEqual(expect.any(Number));
        expect(timings.values.openSessionMs).toEqual(expect.any(Number));
    });

    it('classifies a process exit during session/load as process_exited', async () => {
        const { promise } = openSession((frame, _send, controls) => {
            if (frame.method === 'session/load') controls.emitExit();
        });
        await expect(promise).rejects.toMatchObject({
            reason: 'process_exited',
            diagnostics: { phase: 'session_load', cause: 'process_exited' },
        });
    });

    it('classifies a JSON-RPC error during session/load as resume_failed with rpcCode', async () => {
        const { promise } = openSession((frame, send) => {
            if (frame.method === 'session/load' && frame.id !== undefined) {
                send({
                    id: frame.id,
                    error: { code: -32_002, message: 'conversation not found' },
                });
            }
        });
        await expect(promise).rejects.toMatchObject({
            reason: 'resume_failed',
            diagnostics: { phase: 'session_load', cause: 'rpc_error', rpcCode: -32_002 },
        });
    });

    it('extends idle timeout on matching session/update frames and ignores other sessions', async () => {
        const matching = openSession(
            (frame, send) => {
                if (frame.method !== 'session/load' || frame.id === undefined) return;
                const { id } = frame;
                setTimeout(() => {
                    send({
                        method: 'session/update',
                        params: {
                            sessionId: 'session-1',
                            update: { sessionUpdate: 'session_info_update', title: 'Loading' },
                        },
                    });
                }, 40);
                setTimeout(() => {
                    send({
                        method: 'session/update',
                        params: {
                            sessionId: 'session-1',
                            update: { sessionUpdate: 'session_info_update', title: 'Almost' },
                        },
                    });
                }, 80);
                setTimeout(() => {
                    send({ id, result: { configOptions: [] } });
                }, 120);
            },
            { sessionOpenTimeoutMs: 70 },
        );
        await expect(matching.promise).resolves.toMatchObject({ outcome: 'resumed' });

        const mismatched = openSession(
            (frame, send) => {
                if (frame.method !== 'session/load' || frame.id === undefined) return;
                const timer = setInterval(() => {
                    send({
                        method: 'session/update',
                        params: {
                            sessionId: 'other-session',
                            update: { sessionUpdate: 'session_info_update', title: 'Noise' },
                        },
                    });
                }, 30);
                timer.unref();
                mismatched.child.once('close', () => clearInterval(timer));
            },
            { sessionOpenTimeoutMs: 70 },
        );
        await expect(mismatched.promise).rejects.toMatchObject({
            reason: 'handshake_failed',
            diagnostics: { phase: 'session_load', cause: 'timeout' },
        });
    });

    it('fails at maxMs even when matching session/update frames keep arriving', async () => {
        const run = openSession(
            (frame, send) => {
                if (frame.method !== 'session/load' || frame.id === undefined) return;
                const timer = setInterval(() => {
                    send({
                        method: 'session/update',
                        params: {
                            sessionId: 'session-1',
                            update: { sessionUpdate: 'session_info_update', title: 'Spinning' },
                        },
                    });
                }, 20);
                timer.unref();
                run.child.once('close', () => clearInterval(timer));
            },
            { sessionOpenTimeoutMs: 60 },
        );
        await expect(run.promise).rejects.toMatchObject({
            reason: 'handshake_failed',
            diagnostics: { phase: 'session_load', cause: 'timeout' },
        });
    });
});
