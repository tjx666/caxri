/**
 * Observes a Chat's real prompt-cache lifetime from pause gaps between same-model turns, modeled after Codync's bounded
 * live TTL (`cache_ttl.rs` and `observed.rs`).
 *
 * A provider's explicit TTL report (`reported`, such as Claude Code's `ephemeral_1h_input_tokens` /
 * `ephemeral_5m_input_tokens`) always wins and is never overridden. When a provider reports no explicit TTL (or omits
 * the bucket split), pauses after a large prompt (>= {@link CACHE_TTL_OBSERVE_MIN_TOKENS}) tighten the upper bound on a
 * cold miss (`gone`) and raise the lower bound on a warm hit (`kept`).
 */

/**
 * Smallest prior prompt whose cache retention belongs to this Chat rather than shared system/tool prefixes kept warm by
 * sibling Chats. Matches Codync's `OWN = 50_000`.
 */
export const CACHE_TTL_OBSERVE_MIN_TOKENS = 50_000;

/**
 * Shortest pause after which a full cache miss can be attributed to TTL expiry rather than an in-flight prefix break.
 */
const CACHE_TTL_MIN_GONE_GAP_MS = 5 * 60_000;

const MINUTE_MS = 60_000;

type AgentChatCacheTtlSource = 'reported' | 'observed' | 'default';

export type AgentChatCachePauseOutcome = 'kept' | 'gone';

export interface AgentChatCacheTtlState {
    defaultMinutes?: number;
    reportedMinutes?: number;
    observedWarmForMinutes?: number;
    observedColdAfterMinutes?: number;
}

export interface AgentChatCachePauseSample {
    previousPromptTokens: number;
    currentPromptTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens?: number;
    /**
     * Whether this session has ever reported positive cache read or write tokens; all-zero figures from a provider
     * without cache telemetry are never treated as a cold read.
     */
    hasCacheTelemetry?: boolean;
    /**
     * False when a prefix change (compaction, tool/instruction edit, model switch) explains a miss on its own.
     */
    samePrefix?: boolean;
}

export interface AgentChatCacheTtlReading {
    minutes: number;
    source: AgentChatCacheTtlSource;
}

/**
 * Classifies a request arriving `gapMs` after the previous same-model request in the same compaction epoch.
 *
 * - `kept`: at least 75% of the comparable prior prompt (>= 50k tokens) came back from the cache.
 * - `gone`: nothing came back from the cache after at least 5 minutes with the same prefix and live cache telemetry.
 * - `undefined`: inconclusive (too small, partial prefix break, no cache telemetry, or too short a gap).
 */
export function classifyAgentChatCachePause(
    sample: AgentChatCachePauseSample,
    gapMs: number,
): AgentChatCachePauseOutcome | undefined {
    if (gapMs <= 0 || sample.currentPromptTokens <= 0) return undefined;
    if (sample.previousPromptTokens < CACHE_TTL_OBSERVE_MIN_TOKENS) return undefined;
    const comparable = Math.min(sample.previousPromptTokens, sample.currentPromptTokens);
    const read = Math.max(0, sample.cacheReadTokens);
    const uncached = Math.max(0, sample.currentPromptTokens - read);
    if (comparable >= CACHE_TTL_OBSERVE_MIN_TOKENS && uncached * 4 <= comparable) return 'kept';
    const hasTelemetry = sample.hasCacheTelemetry ?? (sample.cacheWriteTokens ?? 0) > 0;
    if (
        hasTelemetry &&
        read === 0 &&
        sample.samePrefix !== false &&
        gapMs >= CACHE_TTL_MIN_GONE_GAP_MS
    )
        return 'gone';
    return undefined;
}

/**
 * Records an explicit TTL reported by the provider API, overriding any fallback or pause observation.
 */
export function recordReportedAgentChatCacheTtl(
    state: AgentChatCacheTtlState,
    minutes: number,
): AgentChatCacheTtlState {
    if (!Number.isFinite(minutes) || minutes <= 0) return state;
    const wholeMinutes = Math.trunc(minutes);
    if (wholeMinutes <= 0) return state;
    return { ...state, reportedMinutes: wholeMinutes };
}

/**
 * Updates observed warm/cold TTL bounds from a classified pause outcome. Never second-guesses a `reported` TTL.
 */
export function observeAgentChatCacheTtl(
    state: AgentChatCacheTtlState,
    gapMs: number,
    outcome: AgentChatCachePauseOutcome,
): AgentChatCacheTtlState {
    if (state.reportedMinutes !== undefined || gapMs <= 0) return state;
    if (outcome === 'kept') {
        const keptMinutes = Math.floor(gapMs / MINUTE_MS);
        if (keptMinutes <= 0) return state;
        const observedWarmForMinutes = Math.max(state.observedWarmForMinutes ?? 0, keptMinutes);
        // A proven hit past an earlier cold bound means that earlier miss was not a permanent TTL ceiling.
        const shouldClearCold =
            state.observedColdAfterMinutes !== undefined &&
            observedWarmForMinutes >= state.observedColdAfterMinutes;
        const next: AgentChatCacheTtlState = { ...state, observedWarmForMinutes };
        if (shouldClearCold) delete next.observedColdAfterMinutes;
        return next;
    }
    const goneMinutes = Math.ceil(gapMs / MINUTE_MS);
    if (goneMinutes <= 0) return state;
    if (state.observedWarmForMinutes !== undefined && goneMinutes <= state.observedWarmForMinutes)
        return state;
    const observedColdAfterMinutes =
        state.observedColdAfterMinutes === undefined
            ? goneMinutes
            : Math.min(state.observedColdAfterMinutes, goneMinutes);
    return { ...state, observedColdAfterMinutes };
}

/**
 * Resolves the effective cache TTL in minutes from reported, observed, and default bounds.
 *
 * A cold read past the default (for example missing after 2 hours on a 60-minute default) never inflates the default;
 * only a proven `kept` extends past it, and only a `gone` shorter than it tightens it.
 */
export function resolveAgentChatCacheTtl(
    state: AgentChatCacheTtlState,
): AgentChatCacheTtlReading | undefined {
    const { defaultMinutes, reportedMinutes, observedWarmForMinutes, observedColdAfterMinutes } =
        state;
    if (reportedMinutes !== undefined) return { minutes: reportedMinutes, source: 'reported' };
    if (observedColdAfterMinutes !== undefined) {
        if (
            defaultMinutes !== undefined &&
            defaultMinutes < observedColdAfterMinutes &&
            (observedWarmForMinutes === undefined || defaultMinutes >= observedWarmForMinutes)
        )
            return { minutes: defaultMinutes, source: 'default' };
        return { minutes: observedColdAfterMinutes, source: 'observed' };
    }
    if (observedWarmForMinutes !== undefined) {
        if (defaultMinutes !== undefined && defaultMinutes >= observedWarmForMinutes)
            return { minutes: defaultMinutes, source: 'default' };
        return { minutes: observedWarmForMinutes, source: 'observed' };
    }
    if (defaultMinutes !== undefined) return { minutes: defaultMinutes, source: 'default' };
    return undefined;
}

export interface AgentChatCacheTtlObservationInput {
    at: number;
    model?: string;
    promptTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens?: number;
    reportedTtlMinutes?: number;
    samePrefix?: boolean;
    /**
     * When false, the sample still updates the baseline timestamp/prompt without classifying a pause against the prior
     * request (for example a trailing call of a multi-tool turn whose first call was not observed).
     */
    canClassifyPause?: boolean;
}

/**
 * Per-conversation tracker that updates prompt-cache TTL bounds as live responses or replayed requests arrive.
 */
export class AgentChatCacheTtlTracker {
    private state: AgentChatCacheTtlState;
    private lastModel: string | undefined;
    private lastPromptTokens: number | undefined;
    private lastAt: number | undefined;
    private hasSeenCacheTelemetry = false;

    constructor(defaultMinutes?: number) {
        this.state = defaultMinutes !== undefined ? { defaultMinutes } : {};
    }

    current(): AgentChatCacheTtlReading | undefined {
        return resolveAgentChatCacheTtl(this.state);
    }

    /**
     * Updates the provider default (for example when a Codex sign-in switches between API key and ChatGPT), while
     * preserving any tighter/wider pause observations learned for the active session.
     */
    setDefault(defaultMinutes: number | undefined): void {
        if (defaultMinutes === undefined) {
            const next: AgentChatCacheTtlState = { ...this.state };
            delete next.defaultMinutes;
            this.state = next;
            return;
        }
        this.state = { ...this.state, defaultMinutes };
    }

    /**
     * Clears the previous-request baseline after a compaction so the post-compaction rewrite is not mistaken for a TTL
     * miss, while keeping any TTL bounds already learned.
     */
    markCompacted(): void {
        this.lastPromptTokens = undefined;
        this.lastAt = undefined;
    }

    reset(defaultMinutes = this.state.defaultMinutes): void {
        this.state = defaultMinutes !== undefined ? { defaultMinutes } : {};
        this.lastModel = undefined;
        this.lastPromptTokens = undefined;
        this.lastAt = undefined;
        this.hasSeenCacheTelemetry = false;
    }

    observe(input: AgentChatCacheTtlObservationInput): AgentChatCacheTtlReading | undefined {
        if (input.cacheReadTokens > 0 || (input.cacheWriteTokens ?? 0) > 0)
            this.hasSeenCacheTelemetry = true;
        if (input.reportedTtlMinutes !== undefined) {
            this.state = recordReportedAgentChatCacheTtl(this.state, input.reportedTtlMinutes);
        } else if (
            input.canClassifyPause !== false &&
            this.lastAt !== undefined &&
            this.lastPromptTokens !== undefined &&
            input.at > this.lastAt &&
            (!this.lastModel || !input.model || this.lastModel === input.model)
        ) {
            const gapMs = input.at - this.lastAt;
            const outcome = classifyAgentChatCachePause(
                {
                    previousPromptTokens: this.lastPromptTokens,
                    currentPromptTokens: input.promptTokens,
                    cacheReadTokens: input.cacheReadTokens,
                    cacheWriteTokens: input.cacheWriteTokens,
                    hasCacheTelemetry: this.hasSeenCacheTelemetry,
                    samePrefix: input.samePrefix,
                },
                gapMs,
            );
            if (outcome) this.state = observeAgentChatCacheTtl(this.state, gapMs, outcome);
        }
        if (input.promptTokens > 0) {
            this.lastPromptTokens = input.promptTokens;
            this.lastAt = input.at;
            if (input.model) this.lastModel = input.model;
        }
        return this.current();
    }
}
