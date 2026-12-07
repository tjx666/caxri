import type { AgentChatItem, AgentChatPatchOperation, AgentChatSnapshot } from '@caxri/protocol';
import { emptyAgentChatSnapshot } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatNetworkRetries, observeNetworkRetries } from '../continuation/chat-network-retries';
import {
    isHiddenContinuePrompt,
    isTransientNetworkError,
    NETWORK_ERROR_CONTINUE_PROMPT,
} from '../continuation/transient-network-error';
import { USAGE_LIMIT_CONTINUE_PROMPT } from '../continuation/usage-limit-continue-prompt';

type Notice = Extract<AgentChatItem, { type: 'notice' }>;

function errorNotice(turnId: string, message: string, extra: Partial<Notice> = {}): Notice {
    return {
        id: `${turnId}:error`,
        turnId,
        type: 'notice',
        kind: 'error',
        message,
        ...extra,
    };
}

describe('isTransientNetworkError', () => {
    it('matches transient network, proxy, timeout, and 5xx connectivity errors', () => {
        for (const message of [
            'API Error: Connection dropped (ECONNRESET). Check the proxy set in https_proxy, then try again.',
            'There was a network issue connecting to the server, please try again.',
            'stream disconnected before completion',
            'fetch failed: socket hang up',
            'Request timed out after 60s',
            'ETIMEDOUT connecting to upstream',
            'unavailable (code 503)',
            'API Error: 529 Overloaded',
            'API Error: 503 Service Unavailable',
            '502 Bad Gateway',
        ]) {
            expect(isTransientNetworkError(message), message).toBe(true);
        }
    });

    it('rejects auth, client, model, quota, and empty errors', () => {
        for (const message of [
            undefined,
            '',
            ' '.repeat(3),
            'API Error: 401 Unauthorized',
            'API Error: 403 Forbidden',
            'NOT_FOUND (code 404): Requested entity was not found.',
            'Unknown model ID: gemini-4-neon',
            'plan model not specified',
            'You have exhausted your quota on this model.',
            'Prompt is too long: context length exceeded',
            '400 invalid_request_error: bad parameter',
        ]) {
            expect(isTransientNetworkError(message), String(message)).toBe(false);
        }
    });
});

describe('isHiddenContinuePrompt', () => {
    it('recognizes both usage-limit and network-error continuation prompts', () => {
        expect(isHiddenContinuePrompt(USAGE_LIMIT_CONTINUE_PROMPT)).toBe(true);
        expect(isHiddenContinuePrompt(`  ${NETWORK_ERROR_CONTINUE_PROMPT}\n`)).toBe(true);
        expect(isHiddenContinuePrompt('Please continue')).toBe(false);
    });
});

describe('ChatNetworkRetries', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    function createHarness(
        options: {
            isUsageGuarded?: boolean;
            isArchived?: boolean;
            lastProcessState?: 'running' | 'detached' | 'stopped';
            snapshot?: Partial<AgentChatSnapshot>;
            mustWait?: boolean;
            continueAfterUsageLimit?: (reason?: 'networkError' | 'usageLimit') => Promise<void>;
        } = {},
    ) {
        const write = vi.fn<StructuredLogger['write']>();
        const logger = { write } as unknown as StructuredLogger;
        const applied: AgentChatPatchOperation[] = [];
        let isUsageGuarded = options.isUsageGuarded ?? false;
        let isArchived = options.isArchived ?? false;
        let lastProcessState = options.lastProcessState ?? 'running';
        const continueAfterUsageLimit =
            options.continueAfterUsageLimit ?? vi.fn(() => Promise.resolve());
        const snapshot: AgentChatSnapshot = {
            ...emptyAgentChatSnapshot('terminal-1'),
            ...options.snapshot,
        };
        const database = {
            getTerminal: vi.fn(() => ({
                id: 'terminal-1',
                sessionId: 'session-1',
                provider: 'claude' as const,
                surface: 'chat' as const,
                lastProcessState,
            })),
            getSession: vi.fn(() => ({
                id: 'session-1',
                ...(isArchived && { archivedAt: 1 }),
            })),
        };
        const retries = new ChatNetworkRetries({
            database: database as never,
            logger,
            isUsageGuarded: () => isUsageGuarded,
            delaysMs: [100, 200, 400],
        });
        retries.attach({
            states: {
                has: () => true,
                apply: (_terminalId: string, operations: AgentChatPatchOperation[]) =>
                    applied.push(...operations),
            } as never,
            deliver: async (_terminalId, deliver) => {
                await deliver(
                    { continueAfterUsageLimit } as never,
                    {
                        projection: { snapshot },
                        followUps: { mustWait: () => options.mustWait ?? false },
                    } as never,
                );
            },
        });
        return {
            retries,
            write,
            applied,
            continueAfterUsageLimit,
            snapshot,
            setUsageGuarded: (isGuarded: boolean) => {
                isUsageGuarded = isGuarded;
            },
            setArchived: (isSessionArchived: boolean) => {
                isArchived = isSessionArchived;
            },
            setProcessState: (value: 'running' | 'detached' | 'stopped') => {
                lastProcessState = value;
            },
        };
    }

    it('retries with exponential backoff up to 3 consecutive attempts, then stops as exhausted', async () => {
        const harness = createHarness();
        const message = 'API Error: Connection dropped (ECONNRESET).';

        // Attempt 1 (100ms)
        harness.retries.observeFailure('terminal-1', 'claude', errorNotice('turn-1', message));
        expect(harness.retries.isWaiting('terminal-1')).toBe(true);
        expect(harness.applied.at(-1)).toMatchObject({
            op: 'upsertItem',
            item: {
                id: 'turn-1:network-retry',
                kind: 'retrying',
                retry: { cause: 'connection', attempt: 1, maxAttempts: 3 },
            },
        });
        await vi.advanceTimersByTimeAsync(99);
        expect(harness.continueAfterUsageLimit).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(harness.continueAfterUsageLimit).toHaveBeenCalledExactlyOnceWith('networkError');
        expect(harness.applied.at(-1)).toMatchObject({
            op: 'upsertItem',
            item: {
                id: 'turn-1:network-retry',
                retry: { cause: 'connection', attempt: 1, maxAttempts: 3, resolved: true },
            },
        });

        // Attempt 2 (200ms)
        harness.retries.observeFailure('terminal-1', 'claude', errorNotice('turn-2', message));
        await vi.advanceTimersByTimeAsync(199);
        expect(harness.continueAfterUsageLimit).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(harness.continueAfterUsageLimit).toHaveBeenCalledTimes(2);

        // Attempt 3 (400ms)
        harness.retries.observeFailure('terminal-1', 'claude', errorNotice('turn-3', message));
        await vi.advanceTimersByTimeAsync(400);
        expect(harness.continueAfterUsageLimit).toHaveBeenCalledTimes(3);

        // 4th consecutive failure is exhausted
        harness.retries.observeFailure('terminal-1', 'claude', errorNotice('turn-4', message));
        expect(harness.retries.isWaiting('terminal-1')).toBe(false);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(harness.continueAfterUsageLimit).toHaveBeenCalledTimes(3);
        expect(harness.write).toHaveBeenCalledWith('info', 'agent_chat.network_retry', {
            fields: {
                terminalId: 'terminal-1',
                provider: 'claude',
                outcome: 'exhausted',
                reason: null,
                code: null,
                attempt: 3,
                delayMs: null,
            },
        });
    });

    it('resets consecutive attempts after a turn completes normally or after human input', async () => {
        const harness = createHarness();
        const message = 'There was a network issue connecting to the server, please try again.';

        harness.retries.observeFailure('terminal-1', 'antigravity', errorNotice('turn-1', message));
        await vi.advanceTimersByTimeAsync(1_000);
        harness.retries.observeFailure('terminal-1', 'antigravity', errorNotice('turn-2', message));
        await vi.advanceTimersByTimeAsync(1_000);
        harness.retries.observeFailure('terminal-1', 'antigravity', errorNotice('turn-3', message));
        await vi.advanceTimersByTimeAsync(1_000);
        expect(harness.continueAfterUsageLimit).toHaveBeenCalledTimes(3);

        // A completed turn resets the consecutive counter so a future outage gets a fresh 3 attempts.
        harness.retries.observeTurnCompleted('terminal-1');
        harness.retries.observeFailure('terminal-1', 'antigravity', errorNotice('turn-4', message));
        expect(harness.retries.isWaiting('terminal-1')).toBe(true);
        await vi.advanceTimersByTimeAsync(100);
        expect(harness.continueAfterUsageLimit).toHaveBeenCalledTimes(4);
    });

    it('cancels a pending retry on human input, usage guard, detach/archive, or shutdown', async () => {
        const harness = createHarness();
        const message = 'API Error: Connection dropped (ECONNRESET).';

        harness.retries.observeFailure('terminal-1', 'claude', errorNotice('turn-1', message));
        harness.retries.cancel('terminal-1', 'userInput');
        expect(harness.retries.isWaiting('terminal-1')).toBe(false);
        await vi.advanceTimersByTimeAsync(500);
        expect(harness.continueAfterUsageLimit).not.toHaveBeenCalled();

        harness.retries.observeFailure('terminal-1', 'claude', errorNotice('turn-2', message));
        harness.setUsageGuarded(true);
        await vi.advanceTimersByTimeAsync(100);
        expect(harness.continueAfterUsageLimit).not.toHaveBeenCalled();

        harness.setUsageGuarded(false);
        harness.retries.observeFailure('terminal-1', 'claude', errorNotice('turn-3', message));
        harness.setProcessState('detached');
        await vi.advanceTimersByTimeAsync(100);
        expect(harness.continueAfterUsageLimit).not.toHaveBeenCalled();

        harness.setProcessState('running');
        harness.retries.observeFailure('terminal-1', 'claude', errorNotice('turn-4', message));
        harness.retries.close();
        await vi.advanceTimersByTimeAsync(500);
        expect(harness.continueAfterUsageLimit).not.toHaveBeenCalled();
    });

    it('forgets every per-Terminal record once the Terminal closes', () => {
        const harness = createHarness();
        const notice = errorNotice('turn-1', 'API Error: Connection dropped (ECONNRESET).');

        harness.retries.observeFailure('terminal-1', 'claude', notice);
        harness.retries.cancel('terminal-1', 'closed');
        expect(harness.retries.isWaiting('terminal-1')).toBe(false);

        // The duplicate-turn record went with the Terminal, so the same notice is judged afresh instead of being
        // remembered for the rest of the Server Core lifetime.
        harness.retries.observeFailure('terminal-1', 'claude', notice);
        expect(harness.retries.isWaiting('terminal-1')).toBe(true);
        harness.retries.close();
    });

    it('skips non-retryable, usage-limit, duplicate, and busy-chat retries', async () => {
        const harness = createHarness({ snapshot: { activeTurnId: 'turn-active' } });
        harness.retries.observeFailure(
            'terminal-1',
            'claude',
            errorNotice('turn-1', 'API Error: 401 Unauthorized'),
        );
        harness.retries.observeFailure(
            'terminal-1',
            'claude',
            errorNotice('turn-2', 'Connection dropped (ECONNRESET)', {
                usageLimit: { window: 'session', resetsAt: Date.now() + 60_000 },
            }),
        );
        expect(harness.retries.isWaiting('terminal-1')).toBe(false);

        harness.retries.observeFailure(
            'terminal-1',
            'claude',
            errorNotice('turn-3', 'Connection dropped (ECONNRESET)'),
        );
        // Duplicate upsert for the same turnId is ignored.
        harness.retries.observeFailure(
            'terminal-1',
            'claude',
            errorNotice('turn-3', 'Connection dropped (ECONNRESET)'),
        );
        await vi.advanceTimersByTimeAsync(100);
        // Active turn prevents firing.
        expect(harness.continueAfterUsageLimit).not.toHaveBeenCalled();
    });
});

describe('observeNetworkRetries', () => {
    it('routes live error notices, turn starts, and new turn completions', () => {
        const observeFailure = vi.fn();
        const observeTurnStarted = vi.fn();
        const observeTurnCompleted = vi.fn();
        const notice = errorNotice('turn-1', 'Connection dropped (ECONNRESET)');

        observeNetworkRetries(
            [
                { op: 'upsertItem', item: notice },
                { op: 'state', state: { activeTurnId: 'turn-2' } },
                {
                    op: 'state',
                    state: {
                        turns: [
                            { id: 'turn-0', status: 'completed' },
                            { id: 'turn-2', status: 'completed' },
                        ],
                    },
                },
            ],
            [{ id: 'turn-0', status: 'completed' }],
            { observeFailure, observeTurnStarted, observeTurnCompleted },
        );

        expect(observeFailure).toHaveBeenCalledExactlyOnceWith(notice);
        expect(observeTurnStarted).toHaveBeenCalledOnce();
        expect(observeTurnCompleted).toHaveBeenCalledOnce();
    });
});
