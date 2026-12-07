import type {
    AgentChatItem,
    AgentChatPatchOperation,
    AgentChatTurn,
    AgentProvider,
} from '@caxri/protocol';
import { agentChatPendingKnownQueueLength, isChatTerminal, toWireError } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { logEventCatalog } from '@caxri/system';

import type { CaxriDatabase } from '../../db';
import { isCompactionFailureNotice } from '../chat-items';
import type { ChatStateDelivery, ChatStates } from '../chat-states';
import { isTransientNetworkError } from './transient-network-error';

/**
 * Backoff schedule for automatic continuation after a transient network error: 15s, 30s, 60s. Bounded at 3 consecutive
 * attempts so an extended outage does not loop forever; human input or a completed turn resets the counter.
 */
const NETWORK_RETRY_DELAYS_MS: readonly number[] = [15_000, 30_000, 60_000];

export type NetworkRetryCancelReason =
    | 'busy'
    | 'closed'
    | 'continuedElsewhere'
    | 'shutdown'
    | 'turnStarted'
    | 'unsupported'
    | 'usageGuard'
    | 'userInput';

/**
 * The Chat service parts a network retry drives; set once the service exists.
 */
export interface NetworkRetryChatHost {
    states: ChatStates;
    deliver(terminalId: string, deliver: ChatStateDelivery): Promise<void>;
}

/**
 * What a Chat's projection tells {@link ChatNetworkRetries}, bound to its Terminal.
 */
export interface ProjectionNetworkRetries {
    observeFailure(notice: Extract<AgentChatItem, { type: 'notice' }>): void;
    observeTurnStarted(): void;
    observeTurnCompleted(): void;
}

/**
 * Binds one Terminal's projection callbacks to a {@link ChatNetworkRetries} instance.
 */
export function bindProjectionNetworkRetries(
    database: Pick<CaxriDatabase, 'getTerminal'>,
    terminalId: string,
    retries: ChatNetworkRetries,
): ProjectionNetworkRetries {
    return {
        observeFailure: (notice) => {
            const provider = database.getTerminal(terminalId)?.provider;
            if (provider) retries.observeFailure(terminalId, provider, notice);
        },
        observeTurnStarted: () => retries.observeTurnStarted(terminalId),
        observeTurnCompleted: () => retries.observeTurnCompleted(terminalId),
    };
}

/**
 * Reports live error notices, turn starts, and turn completions in `operations` to {@link ProjectionNetworkRetries}.
 */
export function observeNetworkRetries(
    operations: readonly AgentChatPatchOperation[],
    previousTurns: readonly AgentChatTurn[],
    retries: ProjectionNetworkRetries | undefined,
): void {
    if (!retries) return;
    const previousStatus = new Map(previousTurns.map((turn) => [turn.id, turn.status]));
    for (const operation of operations) {
        if (operation.op === 'upsertItem') {
            const { item } = operation;
            if (item.type === 'notice' && item.kind === 'error') retries.observeFailure(item);
            continue;
        }
        if (operation.op !== 'state') continue;
        if (typeof operation.state.activeTurnId === 'string') retries.observeTurnStarted();
        const turns = operation.state.turns ?? [];
        for (const turn of turns)
            if (turn.status === 'completed' && previousStatus.get(turn.id) !== 'completed')
                retries.observeTurnCompleted();
    }
}

interface PendingRetry {
    terminalId: string;
    turnId: string;
    provider: AgentProvider;
    attempt: number;
    delayMs: number;
    noticeId: string;
    timer: ReturnType<typeof setTimeout>;
}

interface Options {
    database: Pick<CaxriDatabase, 'getSession' | 'getTerminal'>;
    logger: StructuredLogger;
    isUsageGuarded(terminalId: string): boolean;
    delaysMs?: readonly number[];
}

/**
 * Continues a Chat on its own after a live turn fails on a transient network error (issue #4274), such as Claude Code
 * exhausting its internal `ECONNRESET` retries or Antigravity returning an in-band network error. Uses bounded
 * exponential backoff (15s, 30s, 60s; 3 attempts max), posts a standard `retrying` notice while waiting, and cancels
 * immediately on human input, close, archive, surface switch, usage guard, or shutdown.
 */
export class ChatNetworkRetries {
    private chat: NetworkRetryChatHost | undefined;
    private readonly delaysMs: readonly number[];
    private readonly pending = new Map<string, PendingRetry>();
    private readonly consecutiveAttempts = new Map<string, number>();
    private readonly observedTurn = new Map<string, string>();
    private readonly firing = new Set<string>();

    constructor(private readonly options: Options) {
        this.delaysMs = options.delaysMs ?? NETWORK_RETRY_DELAYS_MS;
    }

    private log(
        fields: {
            terminalId: string;
            provider: AgentProvider;
            attempt: number;
            delayMs: number | null;
        },
        outcome: 'cancelled' | 'continued' | 'exhausted' | 'failed' | 'scheduled',
        extra: { reason?: NetworkRetryCancelReason; code?: string } = {},
    ): void {
        this.options.logger.write(
            outcome === 'failed' ? 'warn' : 'info',
            logEventCatalog.agentChat.networkRetry,
            {
                fields: {
                    terminalId: fields.terminalId,
                    provider: fields.provider,
                    outcome,
                    reason: extra.reason ?? null,
                    code: extra.code ?? null,
                    attempt: fields.attempt,
                    delayMs: fields.delayMs,
                },
            },
        );
    }

    private isClosed(terminalId: string): boolean {
        const { database } = this.options;
        const terminal = database.getTerminal(terminalId);
        if (!terminal || !isChatTerminal(terminal) || terminal.lastProcessState === 'detached')
            return true;
        return database.getSession(terminal.sessionId)?.archivedAt !== undefined;
    }

    private upsertRetryNotice(entry: PendingRetry, isResolved: boolean): void {
        const chat = this.chat;
        if (!chat?.states.has(entry.terminalId)) return;
        chat.states.apply(entry.terminalId, [
            {
                op: 'upsertItem',
                item: {
                    id: entry.noticeId,
                    turnId: entry.turnId,
                    type: 'notice',
                    kind: 'retrying',
                    retry: {
                        cause: 'connection',
                        attempt: entry.attempt,
                        maxAttempts: this.delaysMs.length,
                        ...(isResolved && { resolved: true }),
                    },
                },
            },
        ]);
    }

    private async fire(entry: PendingRetry): Promise<void> {
        const { terminalId } = entry;
        if (this.pending.get(terminalId) !== entry) return;
        this.pending.delete(terminalId);
        if (this.isClosed(terminalId)) {
            this.consecutiveAttempts.delete(terminalId);
            this.log(entry, 'cancelled', { reason: 'closed' });
            return;
        }
        if (this.options.isUsageGuarded(terminalId)) {
            this.consecutiveAttempts.delete(terminalId);
            this.log(entry, 'cancelled', { reason: 'usageGuard' });
            return;
        }
        const chat = this.chat;
        if (!chat) return;
        this.firing.add(terminalId);
        let cancelReason: NetworkRetryCancelReason | undefined;
        try {
            await chat.deliver(terminalId, async (session, state) => {
                if (this.isClosed(terminalId)) {
                    cancelReason = 'closed';
                    return;
                }
                if (this.options.isUsageGuarded(terminalId)) {
                    cancelReason = 'usageGuard';
                    return;
                }
                const { snapshot } = state.projection;
                if (
                    snapshot.activeTurnId ||
                    state.followUps.mustWait() ||
                    snapshot.requests.length > 0 ||
                    agentChatPendingKnownQueueLength(snapshot) > 0
                ) {
                    cancelReason = 'busy';
                    return;
                }
                if (!session.continueAfterUsageLimit) {
                    cancelReason = 'unsupported';
                    return;
                }
                this.consecutiveAttempts.set(terminalId, entry.attempt);
                this.upsertRetryNotice(entry, true);
                await session.continueAfterUsageLimit('networkError');
            });
        } catch (error) {
            this.consecutiveAttempts.delete(terminalId);
            this.log(entry, 'failed', { code: toWireError(error).code });
            return;
        } finally {
            this.firing.delete(terminalId);
        }
        if (cancelReason !== undefined) {
            this.consecutiveAttempts.delete(terminalId);
            this.log(entry, 'cancelled', { reason: cancelReason });
            return;
        }
        this.log(entry, 'continued');
    }

    attach(chat: NetworkRetryChatHost): void {
        this.chat = chat;
    }

    /**
     * Whether a Chat currently has a pending automatic network retry timer.
     */
    isWaiting(terminalId: string): boolean {
        return this.pending.has(terminalId);
    }

    /**
     * Observes a live error notice and schedules an automatic continuation when it describes a transient network error.
     */
    observeFailure(
        terminalId: string,
        provider: AgentProvider,
        notice: Extract<AgentChatItem, { type: 'notice' }>,
    ): void {
        if (
            !notice.turnId ||
            notice.kind !== 'error' ||
            notice.usageLimit ||
            isCompactionFailureNotice(notice) ||
            !isTransientNetworkError(notice.message)
        )
            return;
        if (this.observedTurn.get(terminalId) === notice.turnId) return;
        this.observedTurn.set(terminalId, notice.turnId);
        if (this.isClosed(terminalId)) return;
        if (this.options.isUsageGuarded(terminalId)) {
            this.consecutiveAttempts.delete(terminalId);
            this.log({ terminalId, provider, attempt: 0, delayMs: null }, 'cancelled', {
                reason: 'usageGuard',
            });
            return;
        }
        const attempt = (this.consecutiveAttempts.get(terminalId) ?? 0) + 1;
        if (attempt > this.delaysMs.length) {
            this.consecutiveAttempts.delete(terminalId);
            this.log(
                { terminalId, provider, attempt: this.delaysMs.length, delayMs: null },
                'exhausted',
            );
            return;
        }
        this.cancel(terminalId, 'turnStarted', false);
        const delayMs = this.delaysMs[attempt - 1];
        const entry: PendingRetry = {
            terminalId,
            turnId: notice.turnId,
            provider,
            attempt,
            delayMs,
            noticeId: `${notice.turnId}:network-retry`,
            timer: setTimeout(() => {
                void this.fire(entry);
            }, delayMs),
        };
        entry.timer.unref();
        this.pending.set(terminalId, entry);
        this.upsertRetryNotice(entry, false);
        this.log(entry, 'scheduled');
    }

    /**
     * A new turn started in the Chat outside this scheduler: cancel any pending retry timer.
     */
    observeTurnStarted(terminalId: string): void {
        if (!this.firing.has(terminalId)) this.cancel(terminalId, 'turnStarted', false);
    }

    /**
     * A turn completed normally: reset consecutive retry count and cancel any stale timer.
     */
    observeTurnCompleted(terminalId: string): void {
        this.consecutiveAttempts.delete(terminalId);
        this.cancel(terminalId, 'turnStarted', false);
    }

    /**
     * Cancels any pending retry for `terminalId`, optionally resetting the consecutive attempt count (for human input,
     * close, or continuation elsewhere). `closed` also drops the duplicate-turn record, so a closed Terminal leaves no
     * entry behind for the rest of the Server Core lifetime; archive does not close, and keeps it.
     */
    cancel(
        terminalId: string,
        reason: NetworkRetryCancelReason,
        shouldResetAttempts = ['closed', 'continuedElsewhere', 'usageGuard', 'userInput'].includes(
            reason,
        ),
    ): void {
        if (shouldResetAttempts) this.consecutiveAttempts.delete(terminalId);
        if (reason === 'closed') this.observedTurn.delete(terminalId);
        const existing = this.pending.get(terminalId);
        if (!existing) return;
        clearTimeout(existing.timer);
        this.pending.delete(terminalId);
        this.log(existing, 'cancelled', { reason });
    }

    /**
     * Cancels every pending retry timer on Server Core shutdown.
     */
    close(): void {
        for (const [terminalId, entry] of this.pending) {
            clearTimeout(entry.timer);
            this.log(entry, 'cancelled', { reason: 'shutdown' });
            this.pending.delete(terminalId);
        }
        this.consecutiveAttempts.clear();
        this.observedTurn.clear();
    }
}
