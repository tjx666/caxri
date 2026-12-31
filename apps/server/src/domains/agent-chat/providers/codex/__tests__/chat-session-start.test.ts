import type { AgentChatPatchOperation, AgentChatSnapshot } from '@caxri/protocol';
import { applyAgentChatOperation, emptyAgentChatSnapshot } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    connectAndOpenCodexThread: vi.fn(),
}));

vi.mock('../thread-open', () => ({
    connectAndOpenCodexThread: mocks.connectAndOpenCodexThread,
}));

import type { AgentChatSessionHost } from '../../../chat-provider';
import type { JsonRpcConnection } from '../../../json-rpc-connection';
import { codexChatDriver } from '../chat-session';

describe('codexChatDriver.start', () => {
    it('resolves without waiting on account/read and updates cache TTL when account/read completes', async () => {
        const accountRead = Promise.withResolvers<{ account: { type: string } }>();
        let isOpen = true;
        let onNotification:
            ((method: string, parameters: Record<string, unknown>) => void) | undefined;
        const request = vi.fn((method: string) => {
            if (method === 'model/list')
                return Promise.resolve({
                    data: [
                        {
                            model: 'gpt-5.4',
                            displayName: 'GPT-5.4',
                            defaultReasoningEffort: 'high',
                            supportedReasoningEfforts: [{ reasoningEffort: 'high' }],
                        },
                    ],
                });
            if (method === 'thread/goal/read') return Promise.resolve({ goal: null });
            if (method === 'account/read') return accountRead.promise;
            return Promise.resolve({});
        });
        const connection = {
            get isOpen() {
                return isOpen;
            },
            pid: 4242,
            counters: { serverRequests: 0, droppedFrames: 0 },
            request,
            close: vi.fn(() => {
                isOpen = false;
                return Promise.resolve();
            }),
        } as unknown as JsonRpcConnection;

        mocks.connectAndOpenCodexThread.mockImplementation(
            (options: {
                onConnection: (c: JsonRpcConnection) => void;
                onNotification: (method: string, parameters: Record<string, unknown>) => void;
            }) => {
                options.onConnection(connection);
                onNotification = options.onNotification;
                return Promise.resolve({
                    outcome: 'started',
                    threadId: 'thread-1',
                    model: 'gpt-5.4',
                });
            },
        );

        let snapshot: AgentChatSnapshot = emptyAgentChatSnapshot('terminal-1');
        const host = {
            terminalId: 'terminal-1',
            provider: 'codex',
            cwd: '/workspace/demo',
            executable: '/usr/local/bin/codex',
            environment: {},
            isRealAgentE2E: false,
            launch: { args: [] },
            read: () => snapshot,
            apply: (operations: AgentChatPatchOperation[]) => {
                snapshot = operations.reduce(applyAgentChatOperation, snapshot);
            },
            applyTask: vi.fn(),
            lifecycle: vi.fn(),
            observeLifecycle: vi.fn(() => Promise.resolve()),
            onExit: vi.fn(),
            onForkReleaseFailed: vi.fn(),
            onSessionBound: vi.fn(),
            onTurnFinished: vi.fn(),
        } as unknown as AgentChatSessionHost;

        const session = codexChatDriver.create(host);
        const outcome = await session.start();

        expect(outcome).toBe('started');
        expect(request).toHaveBeenCalledWith('account/read', {}, expect.any(Number));
        expect(snapshot.models?.map((model) => model.id)).toEqual(['gpt-5.4']);

        // Token usage arriving while `account/read` is still in flight uses the 30-minute default estimate.
        onNotification?.('thread/tokenUsage/updated', {
            threadId: 'thread-1',
            tokenUsage: {
                last: {
                    totalTokens: 1_200,
                    inputTokens: 1_000,
                    cachedInputTokens: 800,
                    outputTokens: 200,
                },
                modelContextWindow: 200_000,
            },
        });
        expect(snapshot.usage?.cacheTtlMinutes).toBe(30);

        // Background `account/read` resolves as a ChatGPT subscription (forever cache -> no expiry estimate).
        accountRead.resolve({ account: { type: 'chatgpt' } });
        await vi.waitFor(() => expect(snapshot.usage?.cacheTtlMinutes).toBeUndefined());

        await session.close();
    });

    it('extends observed cacheTtlMinutes after a warm pause on an API-key sign-in', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-31T00:00:00.000Z'));
        try {
            let isOpen = true;
            let onNotification:
                ((method: string, parameters: Record<string, unknown>) => void) | undefined;
            const request = vi.fn((method: string) => {
                if (method === 'model/list')
                    return Promise.resolve({
                        data: [
                            {
                                model: 'gpt-5-codex',
                                displayName: 'GPT-5 Codex',
                                defaultReasoningEffort: 'high',
                                supportedReasoningEfforts: [{ reasoningEffort: 'high' }],
                            },
                        ],
                    });
                if (method === 'thread/goal/read') return Promise.resolve({ goal: null });
                if (method === 'account/read')
                    return Promise.resolve({ account: { type: 'apiKey' } });
                return Promise.resolve({});
            });
            const connection = {
                get isOpen() {
                    return isOpen;
                },
                pid: 456,
                counters: { serverRequests: 0, droppedFrames: 0 },
                request,
                close: vi.fn(() => {
                    isOpen = false;
                    return Promise.resolve();
                }),
            } as unknown as JsonRpcConnection;

            mocks.connectAndOpenCodexThread.mockImplementation(
                (options: {
                    onConnection: (c: JsonRpcConnection) => void;
                    onNotification: (method: string, parameters: Record<string, unknown>) => void;
                }) => {
                    options.onConnection(connection);
                    onNotification = options.onNotification;
                    return Promise.resolve({
                        outcome: 'started',
                        threadId: 'thread-1',
                        model: 'gpt-5-codex',
                    });
                },
            );

            let snapshot: AgentChatSnapshot = emptyAgentChatSnapshot('term-codex-ttl');
            const host = {
                terminalId: 'term-codex-ttl',
                provider: 'codex',
                cwd: '/workspace/demo',
                executable: '/usr/local/bin/codex',
                environment: {},
                isRealAgentE2E: false,
                launch: { args: [] },
                read: () => snapshot,
                apply: (operations: AgentChatPatchOperation[]) => {
                    snapshot = operations.reduce(applyAgentChatOperation, snapshot);
                },
                applyTask: vi.fn(),
                lifecycle: vi.fn(),
                observeLifecycle: vi.fn(() => Promise.resolve()),
                onExit: vi.fn(),
                onForkReleaseFailed: vi.fn(),
                onSessionBound: vi.fn(),
                onTurnFinished: vi.fn(),
            } as unknown as AgentChatSessionHost;

            const session = codexChatDriver.create(host);
            expect(await session.start()).toBe('started');
            await vi.waitFor(() =>
                expect(request).toHaveBeenCalledWith('account/read', {}, expect.any(Number)),
            );

            onNotification?.('thread/tokenUsage/updated', {
                threadId: 'thread-1',
                tokenUsage: {
                    last: {
                        totalTokens: 80_200,
                        inputTokens: 80_000,
                        cachedInputTokens: 70_000,
                        outputTokens: 200,
                    },
                    modelContextWindow: 200_000,
                },
            });
            expect(snapshot.usage?.cacheTtlMinutes).toBe(30);

            vi.advanceTimersByTime(55 * 60_000);
            onNotification?.('thread/tokenUsage/updated', {
                threadId: 'thread-1',
                tokenUsage: {
                    last: {
                        totalTokens: 82_200,
                        inputTokens: 82_000,
                        cachedInputTokens: 80_000,
                        outputTokens: 200,
                    },
                    modelContextWindow: 200_000,
                },
            });
            expect(snapshot.usage?.cacheTtlMinutes).toBe(55);

            await session.close();
        } finally {
            vi.useRealTimers();
        }
    });
});
