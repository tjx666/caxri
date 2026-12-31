import type { AgentChatUsage, AgentProvider } from '@caxri/protocol';

import { estimateCacheRewriteUsd, estimateIdleCompactionMinTokens } from '../usage';

/**
 * Adds price-derived fields to a Chat's context usage: what rewriting the context into an expired prompt cache would
 * cost (`cacheRewriteUsd`), and the minimum context size from which idle compaction breaks even
 * (`idleCompactionMinTokens`). The model is the one that answered, as the provider names it.
 */
export function withCacheRewriteEstimate(
    usage: AgentChatUsage,
    model: string | undefined,
    provider?: AgentProvider,
): AgentChatUsage {
    const ttlMinutes = usage.cacheTtlMinutes;
    const cost =
        model && ttlMinutes
            ? estimateCacheRewriteUsd(usage.totalTokens, model, ttlMinutes)
            : undefined;
    const minTokens =
        provider && model && ttlMinutes
            ? estimateIdleCompactionMinTokens(provider, model, ttlMinutes)
            : undefined;
    if (cost === undefined && minTokens === undefined) return usage;
    return {
        ...usage,
        ...(cost !== undefined && { cacheRewriteUsd: cost }),
        ...(minTokens !== undefined && { idleCompactionMinTokens: minTokens }),
    };
}
