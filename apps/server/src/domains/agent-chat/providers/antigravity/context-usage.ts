import type { AgentChatSnapshot } from '@caxri/protocol';
import { AgentChatCacheTtlTracker } from '@caxri/protocol';

import {
    isAntigravityLatestStepCheckpoint,
    readAntigravityLatestGenerationUsage,
} from '../../../agents';
import type { AgentChatSessionHost } from '../../chat-provider';
import {
    ANTIGRAVITY_CACHE_TTL_MINUTES,
    antigravityUsage,
    antigravityUsageBreakdown,
} from './items';

/**
 * Tracks Antigravity's latest `usage_update` context reading across live turns, `/compact`, and `session/load` replay.
 * `agy acp` emits the pre-compaction summarization total during `/compact`, replays it on `session/load`, and can emit
 * it while idle after compaction; this state keeps that stale total suppressed until a non-compaction turn runs.
 *
 * Also observes pause-turn cache hits and misses from aligned `gen_metadata` entries so `cacheTtlMinutes` tracks real
 * cache retention rather than only the 60-minute Gemini default.
 */
export class AntigravityContextUsage {
    private context: { used: number; size: number } | undefined;

    private isCompactedContext = false;

    private readonly cacheTtl = new AgentChatCacheTtlTracker(ANTIGRAVITY_CACHE_TTL_MINUTES);

    constructor(
        private readonly options: {
            agentEnvironment: AgentChatSessionHost['agentEnvironment'];
            autoCompactOverride: string | undefined;
            sessionId: () => string | undefined;
            model?: () => string | undefined;
            now?: () => number;
        },
    ) {}

    private now(): number {
        return this.options.now?.() ?? Date.now();
    }

    private read(
        result: unknown,
        respondedAt: number | null = this.now(),
        canClassifyPause = false,
    ): AgentChatSnapshot['usage'] {
        const sessionId = this.options.sessionId();
        const generation =
            sessionId && this.options.agentEnvironment
                ? readAntigravityLatestGenerationUsage(this.options.agentEnvironment, sessionId)
                : undefined;
        const currentTtl = this.cacheTtl.current()?.minutes ?? ANTIGRAVITY_CACHE_TTL_MINUTES;
        const usage = antigravityUsage(
            result,
            this.context,
            respondedAt,
            this.options.autoCompactOverride,
            generation,
            currentTtl,
        );
        if (!usage || respondedAt === null || !generation) return usage;
        // Only feed generations whose scale matches `totalTokens`; stale or auxiliary generations must not skew TTL.
        if (!antigravityUsageBreakdown(generation, usage.totalTokens)) return usage;
        const cached = Math.max(0, Math.trunc(generation.cacheRead));
        const cacheWrite = Math.max(0, Math.trunc(generation.cacheWrite));
        const fresh = Math.max(0, Math.trunc(generation.input)) + cacheWrite;
        const model = this.options.model?.();
        const observed = this.cacheTtl.observe({
            at: respondedAt,
            ...(model && { model }),
            promptTokens: cached + fresh,
            cacheReadTokens: cached,
            cacheWriteTokens: cacheWrite,
            canClassifyPause,
        });
        const resolvedTtl = observed?.minutes ?? currentTtl;
        return resolvedTtl === usage.cacheTtlMinutes
            ? usage
            : { ...usage, cacheTtlMinutes: resolvedTtl };
    }

    /**
     * Clears tracked context state at the start of a fresh open or idle process recycle.
     */
    reset(): void {
        this.context = undefined;
        this.isCompactedContext = false;
        this.cacheTtl.reset(ANTIGRAVITY_CACHE_TTL_MINUTES);
    }

    /**
     * Records that the conversation ended with a completed compaction, suppressing stale context usage until the next
     * non-compaction turn runs.
     */
    markCompacted(): void {
        this.context = undefined;
        this.isCompactedContext = true;
        this.cacheTtl.markCompacted();
    }

    /**
     * Reads usage at the end of a non-compaction turn, clearing any post-compaction suppression.
     */
    readTurnUsage(result: unknown, canClassifyPause = true): AgentChatSnapshot['usage'] {
        this.isCompactedContext = false;
        return this.read(result, this.now(), canClassifyPause);
    }

    /**
     * Resolves the context usage applied after `session/new` or `session/load`. Drops stale pre-compaction usage when
     * the replay ended with a completed `/compact` turn or when the conversation database ends with a completed
     * `CHECKPOINT` step.
     */
    resolveOpeningUsage(hasEndedWithCompaction: boolean): AgentChatSnapshot['usage'] {
        const sessionId = this.options.sessionId();
        const shouldClear =
            hasEndedWithCompaction ||
            Boolean(
                sessionId &&
                this.context &&
                this.options.agentEnvironment &&
                isAntigravityLatestStepCheckpoint(this.options.agentEnvironment, sessionId),
            );
        if (shouldClear) {
            this.markCompacted();
            return undefined;
        }
        // `session/load` replays `usage_update` without a timestamp; leave `lastResponseAt` unset so resuming an old
        // conversation does not look like a warm cache and trigger idle compaction or an away recap.
        return this.context && this.read(undefined, null, false);
    }

    /**
     * Records a `usage_update` frame and returns the snapshot usage to apply live, or `undefined` when suppressed or
     * deferred during `session/load` replay.
     */
    observeContextUsage(
        used: number,
        size: number,
        state: {
            isCompactionTurn: boolean;
            isActiveTurn: boolean;
            isReplaying: boolean;
            lastResponseAt: number | null;
            canClassifyPause?: boolean;
        },
    ): AgentChatSnapshot['usage'] | undefined {
        // `agy` emits a pre-compaction summarization `usage_update` while `/compact` runs and can replay or emit it
        // while idle after compaction; keep it from sticking until a new non-compaction turn runs.
        if (state.isCompactionTurn) return undefined;
        if (state.isActiveTurn) {
            this.isCompactedContext = false;
        } else if (!state.isReplaying && this.isCompactedContext) {
            return undefined;
        }
        this.context = { used, size };
        if (state.isReplaying) return undefined;
        // Only a live turn establishes a new response time; an out-of-band update while idle keeps whatever timestamp
        // the Chat already had (or leaves it unset after a replay).
        return this.read(
            undefined,
            state.isActiveTurn ? this.now() : state.lastResponseAt,
            state.isActiveTurn && state.canClassifyPause !== false,
        );
    }
}
