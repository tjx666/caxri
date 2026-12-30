import type { AgentLifecycleSignal } from '../../agents';

/**
 * Maximum mid-turn automatic naming retries after an opening request yielded no title. Two keep long autonomous turns
 * from staying `Untitled` once later assistant replies clarify the topic, while bounding low-cost model calls.
 */
export const MAX_MID_TURN_NAMING_ATTEMPTS = 2;

/**
 * Minimum spacing between mid-turn naming attempts inside the same running turn. Kept separate from the post-turn
 * cooldown so `turnFinished` can still run immediately once the turn ends.
 */
export const MID_TURN_NAMING_COOLDOWN_MS = 30_000;

export type AutomaticNamingTrigger = 'midTurnReply' | 'turnFinished' | 'turnStarted';

interface MidTurnNamingState {
    signal: AgentLifecycleSignal;
    openingExhausted: boolean;
    replyPending: boolean;
    attempts: number;
    retryAfter: number;
}

const RETRIABLE_REASONS = new Set(['insufficientContext', 'rejected', 'skipped']);

/**
 * Tracks running turns whose opening request could not name the Session so completed visible assistant replies can
 * retry automatic naming mid-turn instead of waiting for `turnFinished`.
 */
export class MidTurnNamingTracker {
    private readonly states = new Map<string, MidTurnNamingState>();

    constructor(private readonly capacity: number) {}

    /**
     * Records a running turn. Idempotent for the same signal object so transcript settle timers do not wipe a pending
     * assistant reply that arrived while the opening attempt was settling. When `deferredUntil` is set, the opening
     * request skipped due to a post-turn cooldown and mid-turn replies may try once that cooldown expires.
     */
    onTurnStarted(sessionId: string, signal: AgentLifecycleSignal, deferredUntil?: number): void {
        if (this.states.get(sessionId)?.signal === signal) return;
        this.states.delete(sessionId);
        this.states.set(sessionId, {
            signal,
            openingExhausted: deferredUntil !== undefined,
            replyPending: false,
            attempts: 0,
            retryAfter: deferredUntil ?? 0,
        });
        while (this.states.size > this.capacity)
            this.states.delete(this.states.keys().next().value!);
    }

    /**
     * Updates state when the opening attempt settles. Returns the turn signal to chain an immediate mid-turn attempt
     * when a visible assistant reply already landed while the opening attempt was still running or settling.
     */
    onOpeningFinished(
        sessionId: string,
        signal: AgentLifecycleSignal,
        reason: string,
    ): AgentLifecycleSignal | undefined {
        const state = this.states.get(sessionId);
        if (!state || state.signal !== signal) return undefined;
        if (!RETRIABLE_REASONS.has(reason)) {
            this.states.delete(sessionId);
            return undefined;
        }
        state.openingExhausted = true;
        if (!state.replyPending || state.attempts >= MAX_MID_TURN_NAMING_ATTEMPTS) return undefined;
        state.replyPending = false;
        state.attempts += 1;
        return state.signal;
    }

    onMidTurnFinished(
        sessionId: string,
        signal: AgentLifecycleSignal,
        reason: string,
        now: number = Date.now(),
    ): void {
        const state = this.states.get(sessionId);
        if (!state || state.signal !== signal) return;
        if (!RETRIABLE_REASONS.has(reason)) {
            this.states.delete(sessionId);
            return;
        }
        state.retryAfter = now + MID_TURN_NAMING_COOLDOWN_MS;
    }

    /**
     * Observes a completed visible assistant reply on `terminalId`. Queues a follow-up while the opening attempt is
     * still in flight; otherwise returns the active turn signal when another mid-turn attempt is allowed.
     */
    onReply(
        sessionId: string,
        terminalId: string,
        isBusy: boolean,
        now: number = Date.now(),
    ): AgentLifecycleSignal | undefined {
        const state = this.states.get(sessionId);
        if (!state || state.signal.terminalId !== terminalId) return undefined;
        if (!state.openingExhausted) {
            state.replyPending = true;
            return undefined;
        }
        if (isBusy || state.attempts >= MAX_MID_TURN_NAMING_ATTEMPTS || now < state.retryAfter)
            return undefined;
        state.attempts += 1;
        return state.signal;
    }

    delete(sessionId: string): void {
        this.states.delete(sessionId);
    }

    clear(): void {
        this.states.clear();
    }
}
