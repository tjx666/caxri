import type {
    MobileClientPayload,
    MobileEventPayload,
    MobileStreamPayload,
    MobileSubscriptionResource,
} from '@caxri/mobile-transport';
import { mobileEventPayloadSchema, mobileStreamPayloadSchema } from '@caxri/mobile-transport';
import type { CommandReplyEnvelope } from '@caxri/protocol';
import { assertNever, commandReplyEnvelopeSchema } from '@caxri/protocol';

import { MobileGatewayRequestError, MobileGatewayTimeoutError } from './mobile-gateway-errors';

export type MobileSubscriptionMessage = MobileEventPayload | MobileStreamPayload;
export type MobileSubscriptionListener = (message: MobileSubscriptionMessage) => void;

export const MAXIMUM_IN_FLIGHT_REQUESTS = 32;
export const MAXIMUM_ACTIVE_SUBSCRIPTIONS = 32;
export const MAXIMUM_QUEUED_REQUESTS = 64;
const MAXIMUM_REMEMBERED_IDS = 256;

interface PendingReply {
    reject(error: Error): void;
    resolve(reply: CommandReplyEnvelope): void;
    timeout: ReturnType<typeof setTimeout>;
}

interface ActiveSubscription {
    listener: MobileSubscriptionListener;
    nextSequence: number;
    resource: MobileSubscriptionResource;
}

const isMessageForResource = (
    resource: MobileSubscriptionResource,
    message: MobileSubscriptionMessage,
): boolean => {
    if (message.kind === 'resync-required') return true;
    switch (resource.kind) {
        case 'dashboard':
            return message.kind === 'dashboard.changed';
        case 'conversation':
            return message.kind === 'conversation.changed';
        case 'changes':
            return message.kind === 'changes.changed';
        case 'extensionViews':
            return message.kind === 'extensionViews.changed';
        case 'terminal':
            return message.kind === 'terminal.snapshot' || message.kind === 'terminal.output';
        case 'agentChat':
            return message.kind === 'agentChat.patch' || message.kind === 'agentChat.changed';
        case 'botInbox':
            return message.kind === 'botInbox.changed';
        case 'deviceActions':
            return message.kind === 'deviceAction.requested';
        default:
            return assertNever(resource, 'Unhandled mobile subscription message');
    }
};

/**
 * Owns request correlation and per-subscription order below React and the WebSocket lifecycle.
 */
export class MobileFrameRouter {
    /**
     * Requests whose deadline passed while the connection stayed open. A starved Server still answers them, and that
     * late reply is dropped instead of being read as a protocol violation.
     */
    readonly #expiredReplyIds = new Set<string>();
    readonly #pending = new Map<string, PendingReply>();
    readonly #pendingSubscriptionRequests = new Set<string>();
    readonly #preAckMessages = new Map<string, MobileSubscriptionMessage[]>();
    readonly #retiredSubscriptionIds = new Set<string>();
    readonly #subscriptions = new Map<string, ActiveSubscription>();
    #preAckMessageCount = 0;

    #rememberRetired(subscriptionId: string): void {
        this.#retiredSubscriptionIds.add(subscriptionId);
        if (this.#retiredSubscriptionIds.size <= MAXIMUM_REMEMBERED_IDS) return;
        const oldest = this.#retiredSubscriptionIds.values().next().value;
        if (oldest) this.#retiredSubscriptionIds.delete(oldest);
    }

    get activeReplyCount(): number {
        return this.#pending.size;
    }

    get activeSubscriptionCount(): number {
        return this.#subscriptions.size;
    }

    /**
     * Pushes that arrive before their acknowledgement are held by Server subscription ID and checked against the
     * resource once the acknowledgement names it, so several subscriptions can be pending at once.
     */
    beginSubscriptionRequest(id: string): void {
        if (this.#pendingSubscriptionRequests.has(id))
            throw new Error('Mobile subscription request ID was reused.');
        this.#pendingSubscriptionRequests.add(id);
    }

    endSubscriptionRequest(id: string): void {
        this.#pendingSubscriptionRequests.delete(id);
        if (this.#pendingSubscriptionRequests.size > 0) return;
        this.#preAckMessages.clear();
        this.#preAckMessageCount = 0;
    }

    waitForReply(
        id: string,
        timeoutMs: number,
        onTimeout: () => void,
        timeoutError = new Error('Caxri did not respond in time.'),
    ): Promise<CommandReplyEnvelope> {
        if (this.#pending.has(id)) throw new Error('Mobile request ID was reused.');
        if (this.#pending.size >= MAXIMUM_IN_FLIGHT_REQUESTS)
            throw new Error('Too many mobile requests are in flight.');
        return new Promise<CommandReplyEnvelope>((resolve, reject) => {
            const timeout = setTimeout(() => {
                if (!this.#pending.delete(id)) return;
                this.#expiredReplyIds.add(id);
                if (this.#expiredReplyIds.size > MAXIMUM_REMEMBERED_IDS) {
                    const oldest = this.#expiredReplyIds.values().next().value;
                    if (oldest) this.#expiredReplyIds.delete(oldest);
                }
                reject(timeoutError);
                onTimeout();
            }, timeoutMs);
            this.#pending.set(id, { reject, resolve, timeout });
        });
    }

    receiveReply(raw: unknown): void {
        const reply = commandReplyEnvelopeSchema.parse(raw);
        if (reply.id === null) throw new Error('Caxri returned a reply without an ID.');
        const pending = this.#pending.get(reply.id);
        if (!pending) {
            if (this.#expiredReplyIds.delete(reply.id)) return;
            throw new Error('Caxri returned an unexpected reply.');
        }
        this.#pending.delete(reply.id);
        clearTimeout(pending.timeout);
        pending.resolve(reply);
    }

    rejectReply(id: string, error: Error): void {
        const pending = this.#pending.get(id);
        if (!pending) return;
        this.#pending.delete(id);
        clearTimeout(pending.timeout);
        pending.reject(error);
    }

    rejectAll(error: Error): void {
        for (const id of this.#pending.keys()) this.rejectReply(id, error);
        this.#pendingSubscriptionRequests.clear();
        this.#preAckMessages.clear();
        this.#preAckMessageCount = 0;
        this.#expiredReplyIds.clear();
        this.#retiredSubscriptionIds.clear();
        this.#subscriptions.clear();
    }

    addSubscription(
        subscriptionId: string,
        resource: MobileSubscriptionResource,
        listener: MobileSubscriptionListener,
    ): void {
        if (this.#subscriptions.has(subscriptionId))
            throw new Error('Caxri reused a mobile subscription ID.');
        if (this.#retiredSubscriptionIds.has(subscriptionId))
            throw new Error('Caxri reused a retired mobile subscription ID.');
        if (this.#subscriptions.size >= MAXIMUM_ACTIVE_SUBSCRIPTIONS)
            throw new Error('Too many mobile subscriptions are active.');
        this.#subscriptions.set(subscriptionId, { listener, nextSequence: 0, resource });
        const earlyMessages = this.#preAckMessages.get(subscriptionId) ?? [];
        this.#preAckMessages.delete(subscriptionId);
        this.#preAckMessageCount -= earlyMessages.length;
        for (const message of earlyMessages) this.receiveSubscriptionMessage(message);
    }

    removeSubscription(subscriptionId: string): void {
        this.#subscriptions.delete(subscriptionId);
        this.#rememberRetired(subscriptionId);
    }

    hasSubscription(subscriptionId: string): boolean {
        return this.#subscriptions.has(subscriptionId);
    }

    receiveSubscriptionMessage(raw: MobileSubscriptionMessage): void {
        const message =
            raw.type === 'event'
                ? mobileEventPayloadSchema.parse(raw)
                : mobileStreamPayloadSchema.parse(raw);
        const subscription = this.#subscriptions.get(message.subscriptionId);
        if (!subscription) {
            if (this.#retiredSubscriptionIds.has(message.subscriptionId)) return;
            if (this.#pendingSubscriptionRequests.size === 0)
                throw new Error('Caxri sent an unexpected subscription message.');
            if (this.#preAckMessageCount >= 128)
                throw new Error('Caxri exceeded the pre-ACK subscription message limit.');
            const messages = this.#preAckMessages.get(message.subscriptionId) ?? [];
            messages.push(message);
            this.#preAckMessages.set(message.subscriptionId, messages);
            this.#preAckMessageCount += 1;
            return;
        }
        if (!isMessageForResource(subscription.resource, message))
            throw new Error('Caxri sent a mobile subscription message for the wrong resource.');
        if (message.sequence !== subscription.nextSequence)
            throw new Error('Caxri mobile subscription sequence changed.');
        subscription.nextSequence += 1;
        if (message.kind === 'resync-required') this.removeSubscription(message.subscriptionId);
        // Isolate subscriber exceptions so one failing screen cannot tear down the socket read loop.
        try {
            subscription.listener(message);
        } catch {
            // Mobile has no structured-log sink to report into yet.
        }
    }
}

export interface QueuedMobileRequest {
    deadline: number;
    id: string;
    kind: 'mutation' | 'read' | 'subscription';
    payload: MobileClientPayload;
    reject: (error: Error) => void;
    resolve: (reply: CommandReplyEnvelope) => void;
    timeout: ReturnType<typeof setTimeout>;
}

/**
 * Bounded FIFO wait queue for requests arriving while `MobileFrameRouter` already holds its maximum in-flight count.
 * Expired entries never left the phone, so they reject only themselves without poisoning the live socket.
 */
export class MobileRequestQueue {
    readonly #entries: QueuedMobileRequest[] = [];

    get size(): number {
        return this.#entries.length;
    }

    enqueue(input: {
        id: string;
        kind: 'mutation' | 'read' | 'subscription';
        payload: MobileClientPayload;
        timeoutMs: number;
    }): Promise<CommandReplyEnvelope> {
        if (this.#entries.length >= MAXIMUM_QUEUED_REQUESTS)
            return Promise.reject(
                new MobileGatewayRequestError(
                    'CAPACITY',
                    'Too many mobile requests are in flight.',
                ),
            );
        const deadline = Date.now() + input.timeoutMs;
        return new Promise<CommandReplyEnvelope>((resolve, reject) => {
            const entry: QueuedMobileRequest = {
                deadline,
                id: input.id,
                kind: input.kind,
                payload: input.payload,
                reject,
                resolve,
                timeout: setTimeout(() => {
                    const index = this.#entries.indexOf(entry);
                    if (index === -1) return;
                    this.#entries.splice(index, 1);
                    reject(new MobileGatewayTimeoutError());
                }, input.timeoutMs),
            };
            this.#entries.push(entry);
        });
    }

    drain(input: {
        abortError: () => Error | undefined;
        canDispatch: () => boolean;
        dispatch: (entry: QueuedMobileRequest, remainingMs: number) => void;
    }): void {
        while (this.#entries.length > 0 && input.canDispatch()) {
            const abortError = input.abortError();
            if (abortError) {
                this.clear(abortError);
                return;
            }
            const next = this.#entries.shift()!;
            clearTimeout(next.timeout);
            const remainingMs = Math.max(1, next.deadline - Date.now());
            input.dispatch(next, remainingMs);
        }
    }

    clear(error: Error): void {
        const queued = [...this.#entries];
        this.#entries.length = 0;
        for (const entry of queued) {
            clearTimeout(entry.timeout);
            entry.reject(error);
        }
    }
}
