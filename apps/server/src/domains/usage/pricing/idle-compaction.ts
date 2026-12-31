import type { AgentProvider } from '@caxri/protocol';
import { agentChatIdleCompactionFloor } from '@caxri/protocol';

import type { ModelPrice } from './rates';
import { bundledModelPrices, cacheWritePrice, findModelPrice, stripBracketVariant } from './rates';

/**
 * Assumed compaction output tokens (a thorough summary) and post-compaction context tokens (system prompt, tools, and
 * summary rewritten on the next message) for solving idle-compaction breakeven, following Codync's `Price::pays_from`.
 */
const IDLE_COMPACTION_SUMMARY_OUTPUT_TOKENS = 8_000;
const IDLE_COMPACTION_POST_COMPACT_TOKENS = 50_000;
const IDLE_COMPACTION_STEP_TOKENS = 10_000;
const IDLE_COMPACTION_MAX_TOKENS = 1_000_000;

/**
 * Smallest context size, rounded up in 10k steps up to 1M tokens, where compacting on a warm prompt cache costs no more
 * than letting the cache expire and rewriting the full context on the next turn: `N * cacheRead + 8k * output + 50k *
 * cacheWrite <= N * cacheWrite`. Returns `null` when the model has no prompt-cache discount (`cacheRead` missing or >=
 * `cacheWrite`) or when breakeven exceeds 1M tokens.
 */
export function idleCompactionBreakevenTokens(
    price: ModelPrice,
    ttlMinutes: number,
): number | null {
    const readRate = price[2];
    const outputRate = price[1];
    const writeRate = cacheWritePrice(price, ttlMinutes);
    if (readRate === null || writeRate <= 0 || readRate >= writeRate) return null;
    const raw =
        (IDLE_COMPACTION_SUMMARY_OUTPUT_TOKENS * outputRate +
            IDLE_COMPACTION_POST_COMPACT_TOKENS * writeRate) /
        (writeRate - readRate);
    if (!Number.isFinite(raw) || raw > IDLE_COMPACTION_MAX_TOKENS) return null;
    const stepped = Math.ceil(raw / IDLE_COMPACTION_STEP_TOKENS) * IDLE_COMPACTION_STEP_TOKENS;
    return stepped <= IDLE_COMPACTION_MAX_TOKENS ? stepped : null;
}

/**
 * Minimum context size, in tokens, from which idle compaction pays for `provider` running `model` at `ttlMinutes`,
 * floored by the provider's empirical minimum (`agentChatIdleCompactionFloor`).
 *
 * - `number`: price-derived threshold (at least the provider floor).
 * - `null`: the model is priced and has no cache discount (or never breaks even within 1M tokens), so skip compaction.
 * - `undefined`: the provider does not run idle compaction or the model is absent from the bundled price list.
 */
export function estimateIdleCompactionMinTokens(
    provider: AgentProvider,
    model: string,
    ttlMinutes: number,
): number | null | undefined {
    const floor = agentChatIdleCompactionFloor(provider);
    if (floor === undefined) return undefined;
    const price = findModelPrice(bundledModelPrices, stripBracketVariant(model));
    if (!price) return undefined;
    const breakeven = idleCompactionBreakevenTokens(price, ttlMinutes);
    return breakeven === null ? null : Math.max(floor, breakeven);
}
