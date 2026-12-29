// oxlint-disable typescript/require-await -- Async fakes preserve the production Promise boundary.
import type { AgentChatPatch, AgentChatSnapshot } from '@caxri/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MobileGatewayRequestError } from '../../connection/mobile-gateway-errors';
import type { AgentChatSubscriptionEvent } from '../agent-chat-sync';
import { startAgentChatReader } from '../agent-chat-sync';

const snapshot = (revision: number, text = 'Hi'): AgentChatSnapshot => ({
    terminalId: 'terminal-1',
    revision,
    status: 'ready',
    truncated: false,
    items: [{ id: 'item-1', type: 'agentMessage', text, streaming: true }],
    turns: [],
    requests: [],
});

const append = (baseRevision: number, delta: string): AgentChatPatch => ({
    terminalId: 'terminal-1',
    baseRevision,
    revision: baseRevision + 1,
    operations: [{ op: 'appendText', itemId: 'item-1', delta }],
});

const flush = async (): Promise<void> => {
    await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
    });
};

const textOf = (value: AgentChatSnapshot | undefined): string | undefined =>
    (value?.items[0] as { text: string } | undefined)?.text;

function harness() {
    let emit: (event: AgentChatSubscriptionEvent) => void = () => {};
    const ack = Promise.withResolvers<{ unsubscribe(): Promise<void> }>();
    const reads: Array<PromiseWithResolvers<AgentChatSnapshot>> = [];
    const read = vi.fn(() => {
        const pending = Promise.withResolvers<AgentChatSnapshot>();
        reads.push(pending);
        return pending.promise;
    });
    const onSnapshot = vi.fn<(value: AgentChatSnapshot) => void>();
    const stop = startAgentChatReader({
        onError: vi.fn(),
        onRetry: vi.fn(),
        onSnapshot,
        read,
        subscribe: (listener) => {
            emit = listener;
            return ack.promise;
        },
    });
    return {
        ack: () => ack.resolve({ unsubscribe: async () => {} }),
        emit: (event: AgentChatSubscriptionEvent) => emit(event),
        latest: () => onSnapshot.mock.calls.at(-1)?.[0],
        read,
        reads,
        stop,
    };
}

describe('Agent Chat reader', () => {
    afterEach(() => vi.useRealTimers());

    it('reads right behind the subscribe and streams patches onto that read', async () => {
        const chat = harness();
        expect(chat.read).toHaveBeenCalledOnce();
        chat.ack();
        await flush();
        expect(chat.read).toHaveBeenCalledOnce();
        chat.reads[0]?.resolve(snapshot(1));
        await flush();
        chat.emit({ kind: 'agentChat.patch', patch: append(1, ' there') });
        expect(textOf(chat.latest())).toBe('Hi there');
        expect(chat.latest()?.revision).toBe(2);
        chat.stop();
    });

    it('reads again when the Server reports a change the pipelined first read may predate', async () => {
        const chat = harness();
        chat.reads[0]?.resolve(snapshot(1));
        await flush();
        chat.ack();
        chat.emit({ kind: 'agentChat.changed' });
        expect(chat.read).toHaveBeenCalledTimes(2);
        chat.reads[1]?.resolve(snapshot(2, 'newer'));
        await flush();
        expect(textOf(chat.latest())).toBe('newer');
        chat.stop();
    });

    it('reads again after a failed read while the subscription carries no change', async () => {
        vi.useFakeTimers();
        const chat = harness();
        chat.ack();
        chat.reads[0]?.reject(new Error('reconnecting'));
        await vi.advanceTimersByTimeAsync(0);
        expect(chat.read).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(2_500);
        expect(chat.read).toHaveBeenCalledTimes(2);
        chat.reads[1]?.resolve(snapshot(3, 'live'));
        await vi.advanceTimersByTimeAsync(0);
        expect(textOf(chat.latest())).toBe('live');
        await vi.advanceTimersByTimeAsync(10_000);
        expect(chat.read).toHaveBeenCalledTimes(2);
        chat.stop();
    });

    it('replays patches that arrived during a read only when they are newer than it', async () => {
        const chat = harness();
        chat.ack();
        await flush();
        chat.emit({ kind: 'agentChat.patch', patch: append(1, ' old') });
        chat.emit({ kind: 'agentChat.patch', patch: append(2, ' new') });
        chat.reads[0]?.resolve(snapshot(2, 'Hi old'));
        await flush();
        expect(textOf(chat.latest())).toBe('Hi old new');
        expect(chat.read).toHaveBeenCalledOnce();
        chat.stop();
    });

    it('re-reads when the revision chain breaks or the gateway reports a change it could not carry', async () => {
        const chat = harness();
        chat.ack();
        await flush();
        chat.reads[0]?.resolve(snapshot(1));
        await flush();
        chat.emit({ kind: 'agentChat.patch', patch: append(5, 'gap') });
        expect(chat.read).toHaveBeenCalledTimes(2);
        chat.reads[1]?.resolve(snapshot(6, 'fresh'));
        await flush();
        expect(textOf(chat.latest())).toBe('fresh');
        chat.emit({ kind: 'agentChat.changed' });
        expect(chat.read).toHaveBeenCalledTimes(3);
        chat.emit({ kind: 'agentChat.patch', patch: { not: 'a patch' } });
        chat.reads[2]?.resolve(snapshot(7, 'again'));
        await flush();
        // The invalid payload queued one more read behind the in-flight one.
        expect(chat.read).toHaveBeenCalledTimes(4);
        chat.stop();
    });

    it('re-reads once after a burst of patches overflows the hold during a read', async () => {
        const chat = harness();
        chat.ack();
        await flush();
        for (let revision = 1; revision <= 250; revision += 1) {
            chat.emit({ kind: 'agentChat.patch', patch: append(revision, 'x') });
        }
        chat.reads[0]?.resolve(snapshot(1));
        await flush();
        expect(chat.read).toHaveBeenCalledTimes(2);
        chat.reads[1]?.resolve(snapshot(251, 'fresh'));
        await flush();
        expect(textOf(chat.latest())).toBe('fresh');
        chat.stop();
    });

    it('publishes nothing after dispose, even with a read and a patch pending', async () => {
        const chat = harness();
        chat.ack();
        await flush();
        chat.reads[0]?.resolve(snapshot(1));
        await flush();
        chat.emit({ kind: 'agentChat.changed' });
        chat.emit({ kind: 'agentChat.patch', patch: append(1, ' held') });
        chat.stop();
        const published = chat.latest();
        chat.reads[1]?.resolve(snapshot(9, 'late'));
        chat.emit({ kind: 'agentChat.patch', patch: append(1, ' later') });
        await flush();
        expect(chat.latest()).toBe(published);
    });

    it('polls when the subscription is unavailable', async () => {
        vi.useFakeTimers();
        const read = vi.fn(async () => snapshot(1));
        const stop = startAgentChatReader({
            onError: vi.fn(),
            onRetry: vi.fn(),
            onSnapshot: vi.fn(),
            read,
            subscribe: async () => {
                throw new Error('offline');
            },
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(read).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(2_500);
        expect(read).toHaveBeenCalledTimes(2);
        stop();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(read).toHaveBeenCalledTimes(2);
    });

    it('asks its owner to resubscribe after a resync', async () => {
        vi.useFakeTimers();
        let emit: (event: AgentChatSubscriptionEvent) => void = () => {};
        const onRetry = vi.fn();
        const stop = startAgentChatReader({
            onError: vi.fn(),
            onRetry,
            onSnapshot: vi.fn(),
            read: async () => snapshot(1),
            subscribe: async (listener) => {
                emit = listener;
                return { unsubscribe: async () => {} };
            },
        });
        await vi.advanceTimersByTimeAsync(0);
        emit({ kind: 'resync-required' });
        await vi.advanceTimersByTimeAsync(2_500);
        expect(onRetry).toHaveBeenCalledOnce();
        stop();
    });

    it('backs off exponentially on transient read failures and resets after a success', async () => {
        vi.useFakeTimers();
        const chat = harness();
        chat.ack();
        const delays = [2_500, 5_000, 10_000, 20_000, 30_000, 30_000];
        for (const [index, delay] of delays.entries()) {
            chat.reads[index]?.reject(new Error(`transient-${index}`));
            // eslint-disable-next-line no-await-in-loop -- advancing virtual timers per backoff step
            await vi.advanceTimersByTimeAsync(delay - 1);
            expect(chat.read).toHaveBeenCalledTimes(index + 1);
            // eslint-disable-next-line no-await-in-loop -- advancing virtual timers per backoff step
            await vi.advanceTimersByTimeAsync(1);
            expect(chat.read).toHaveBeenCalledTimes(index + 2);
        }
        chat.reads[delays.length]?.resolve(snapshot(1, 'recovered'));
        await vi.advanceTimersByTimeAsync(0);
        chat.emit({ kind: 'agentChat.changed' });
        chat.reads[delays.length + 1]?.reject(new Error('transient-after-recovery'));
        await vi.advanceTimersByTimeAsync(2_500);
        expect(chat.read).toHaveBeenCalledTimes(delays.length + 3);
        chat.stop();
    });

    it('stops retrying and polling on permanent gateway errors and forwards the error', async () => {
        vi.useFakeTimers();
        const onError = vi.fn();
        const error = new MobileGatewayRequestError('NOT_FOUND', 'Terminal not found');
        const read = vi.fn(() => Promise.reject(error));
        const stop = startAgentChatReader({
            onError,
            onRetry: vi.fn(),
            onSnapshot: vi.fn(),
            read,
            subscribe: async () => {
                throw new Error('offline');
            },
        });
        await vi.advanceTimersByTimeAsync(60_000);
        expect(read).toHaveBeenCalledOnce();
        expect(onError).toHaveBeenCalledWith(error);
        stop();
    });

    it('caps consecutive iterative rereads and yields to a retry timer', async () => {
        vi.useFakeTimers();
        let emit: (event: AgentChatSubscriptionEvent) => void = () => {};
        const read = vi.fn(async () => {
            emit({ kind: 'agentChat.changed' });
            return snapshot(1);
        });
        const stop = startAgentChatReader({
            onError: vi.fn(),
            onRetry: vi.fn(),
            onSnapshot: vi.fn(),
            read,
            subscribe: async (listener) => {
                emit = listener;
                return { unsubscribe: async () => {} };
            },
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(read).toHaveBeenCalledTimes(8);
        await vi.advanceTimersByTimeAsync(2_500);
        expect(read).toHaveBeenCalledTimes(16);
        stop();
    });
});
