import type { AgentChatPatch, AgentChatSnapshot, RevisionDecision } from '@caxri/protocol';
import {
    agentChatPatchSchema,
    applyAgentChatPatch,
    createRevisionConvergence,
    isCaxriError,
    shouldAdoptRead,
} from '@caxri/protocol';

import { MobileGatewayRequestError } from '../connection/mobile-gateway-errors';

interface AgentChatSubscription {
    unsubscribe(): Promise<void>;
}

/**
 * The subset of a mobile subscription message the reader acts on.
 */
export interface AgentChatSubscriptionEvent {
    kind: string;
    patch?: unknown;
}

const POLL_INTERVAL_MS = 2_500;
const MAX_READ_RETRY_MS = 30_000;
const MAX_CONSECUTIVE_REREADS = 8;
const PERMANENT_READ_ERROR_CODES = new Set([
    'FORBIDDEN',
    'INVALID_PARAMS',
    'METHOD_NOT_FOUND',
    'NOT_FOUND',
    'PATH_DENIED',
]);

function isPermanentReadError(error: unknown): boolean {
    if (error instanceof MobileGatewayRequestError || isCaxriError(error))
        return PERMANENT_READ_ERROR_CODES.has(error.code);
    return false;
}

/**
 * Keeps one phone copy of a Chat current. The first read travels right behind the subscribe instead of waiting for its
 * ACK, saving a round trip on a Relay; the Server turns a change it saw before the ACK into an `agentChat.changed`
 * hint, so a read that predates the change is corrected by a second one. The revision-chain policy (holding patches
 * during a read, replaying the newer ones, falling back to a fresh read on a gap, overflow, or invalid payload) is the
 * shared `createRevisionConvergence` core, and this reader owns the subscription, polling, timers, and read
 * serialization around it. Without a subscription the reader polls.
 */
export const startAgentChatReader = ({
    onError,
    onRetry,
    onSnapshot,
    read,
    subscribe,
}: {
    onError: (error?: unknown) => void;
    /**
     * Called after the gateway asked for a resync; the owner re-creates the reader with a new subscription.
     */
    onRetry: () => void;
    onSnapshot: (snapshot: AgentChatSnapshot) => void;
    read: () => Promise<AgentChatSnapshot>;
    subscribe?: (
        onEvent: (event: AgentChatSubscriptionEvent) => void,
    ) => Promise<AgentChatSubscription>;
}): (() => void) => {
    let isActive = true;
    let isReading = false;
    let isReadAgain = false;
    let isResyncRequired = false;
    let snapshot: AgentChatSnapshot | undefined;
    let handle: AgentChatSubscription | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    /**
     * A failed read retried while the subscription is the only source. An idle Chat sends no patch or change hint, so a
     * read that failed as the connection came back (the request raced the reconnect) left the saved copy and its "could
     * not be updated" notice up until the reader tapped Retry.
     */
    let readRetryTimer: ReturnType<typeof setTimeout> | null = null;
    /**
     * Whether the latest read in this drain failed, so `readLatest` schedules the retry.
     */
    let hasReadFailed = false;
    let hasPermanentFailure = false;
    let consecutiveFailures = 0;
    const convergence = createRevisionConvergence<AgentChatPatch, AgentChatSnapshot>({
        apply: applyAgentChatPatch,
    });

    const stopPolling = (): void => {
        if (poll === null) {
            return;
        }

        clearInterval(poll);
        poll = null;
    };

    const scheduleReadRetry = (delayMs: number, retry: () => void): void => {
        if (readRetryTimer !== null || !isActive) return;
        readRetryTimer = setTimeout(() => {
            readRetryTimer = null;
            retry();
        }, delayMs);
    };

    /**
     * Publishes what the core decided and reports whether it asked for a fresh read.
     */
    const requiresRead = (decision: RevisionDecision<AgentChatSnapshot>): boolean => {
        if (decision.publish) {
            snapshot = decision.publish;
            onSnapshot(decision.publish);
        }
        return decision.reread;
    };

    /**
     * Read through functions: the flags change in event callbacks while a read is awaited, which control-flow narrowing
     * cannot see.
     */
    const isCurrent = (): boolean => isActive;
    const hasQueuedRead = (): boolean => isReadAgain;
    const didReadFail = (): boolean => hasReadFailed;
    const isPermanentlyFailed = (): boolean => hasPermanentFailure;

    /**
     * Reads are serialized so held patches replay onto one base; a read requested meanwhile runs iteratively in the
     * loop up to `MAX_CONSECUTIVE_REREADS`, then yields to a timer so a permanently unstable stream cannot spin.
     */
    const drainReads = async (): Promise<'done' | 'retry-limit'> => {
        for (let attempt = 0; isCurrent(); attempt += 1) {
            isReadAgain = false;
            convergence.beginRead();
            try {
                // react-doctor-disable-next-line react-doctor/async-await-in-loop -- reads must serialize against one convergence base
                const result = await read(); // eslint-disable-line no-await-in-loop -- reads must serialize against one convergence base
                if (!isCurrent()) return 'done';
                hasReadFailed = false;
                hasPermanentFailure = false;
                consecutiveFailures = 0;
                if (shouldAdoptRead(snapshot, result)) {
                    snapshot = result;
                    onSnapshot(result);
                }
                if (requiresRead(convergence.settleRead(snapshot))) isReadAgain = true;
            } catch (error) {
                convergence.abandonRead();
                if (isCurrent()) {
                    hasReadFailed = true;
                    consecutiveFailures += 1;
                    if (isPermanentReadError(error)) {
                        hasPermanentFailure = true;
                        stopPolling();
                    }
                    onError(error);
                }
                return 'done';
            }
            if (!hasQueuedRead()) return 'done';
            if (attempt + 1 >= MAX_CONSECUTIVE_REREADS) {
                isReadAgain = false;
                return 'retry-limit';
            }
        }
        return 'done';
    };

    const readLatest = async (): Promise<void> => {
        if (!isActive || isPermanentlyFailed()) return;
        if (isReading) {
            isReadAgain = true;
            return;
        }
        isReading = true;
        hasReadFailed = false;
        let outcome: 'done' | 'retry-limit';
        try {
            outcome = await drainReads();
        } finally {
            isReading = false;
        }
        if (poll !== null || !isCurrent() || isPermanentlyFailed()) return;
        if (outcome === 'retry-limit') {
            scheduleReadRetry(POLL_INTERVAL_MS, () => {
                void readLatest();
            });
            return;
        }
        // Polling already reads again on its own interval; permanent failures stop until resubscribed or recreated.
        if (!didReadFail()) return;
        const retryDelayMs = Math.min(
            POLL_INTERVAL_MS * 2 ** Math.max(0, consecutiveFailures - 1),
            MAX_READ_RETRY_MS,
        );
        scheduleReadRetry(retryDelayMs, () => {
            void readLatest();
        });
    };

    const onPatch = (payload: unknown): void => {
        const parsed = agentChatPatchSchema.safeParse(payload);
        const decision = parsed.success
            ? convergence.receivePatch(snapshot, parsed.data, isReading)
            : convergence.receiveUntrustedPatch();
        if (requiresRead(decision)) {
            hasPermanentFailure = false;
            void readLatest();
        }
    };

    const startPolling = (): void => {
        if (poll !== null || hasPermanentFailure) return;
        void readLatest();
        poll = setInterval(() => {
            void readLatest();
        }, POLL_INTERVAL_MS);
    };

    const release = (subscription: AgentChatSubscription): void => {
        void subscription.unsubscribe().catch(() => {});
    };

    if (subscribe) {
        void subscribe((event) => {
            if (!isActive || isResyncRequired) return;
            switch (event.kind) {
                case 'resync-required': {
                    isResyncRequired = true;
                    convergence.reset();
                    if (handle) release(handle);
                    startPolling();
                    retryTimer = setTimeout(onRetry, POLL_INTERVAL_MS);
                    return;
                }
                case 'agentChat.patch': {
                    onPatch(event.patch);
                    return;
                }
                case 'agentChat.changed': {
                    hasPermanentFailure = false;
                    void readLatest();
                    return;
                }
                default:
            }
        })
            .then((subscribed) => {
                if (!isActive || isResyncRequired) {
                    release(subscribed);
                    return;
                }
                handle = subscribed;
            })
            .catch(() => {
                if (isActive && !isResyncRequired) startPolling();
            });
        void readLatest();
    } else startPolling();

    return () => {
        isActive = false;
        convergence.dispose();
        if (handle) release(handle);
        stopPolling();
        if (retryTimer !== null) clearTimeout(retryTimer);
        if (readRetryTimer !== null) clearTimeout(readRetryTimer);
    };
};
