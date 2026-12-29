import { z } from 'zod';

import { agentProviderIds } from '../../agent/agents.js';
import { identifierSchema } from '../identifiers.js';

const count = z.number().int().nonnegative();
export const usageLocalDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const usageAgentProviderSchema = z.enum(agentProviderIds);

const usagePullRequestStateSchema = z.enum(['open', 'merged', 'closed', 'missing']);
export type UsagePullRequestState = z.infer<typeof usagePullRequestStateSchema>;

/**
 * `input` excludes cache reads and writes (Codex reports cached input inside `input_tokens`; the Server splits it out),
 * `output` includes reasoning, and `reasoning` is informational only. `total` is `input + output + cacheRead +
 * cacheWrite`, the same definition ccusage uses.
 */
export const usageTokenBreakdownSchema = z.object({
    input: count,
    output: count,
    cacheRead: count,
    cacheWrite: count,
    reasoning: count,
    total: count,
});
export type UsageTokenBreakdown = z.infer<typeof usageTokenBreakdownSchema>;

/**
 * Standard API unit prices in USD per 1M tokens for one model's base tier. Missing cache prices are omitted.
 */
export const usageModelUnitPriceSchema = z.object({
    inputPerMillionUsd: z.number().nonnegative(),
    outputPerMillionUsd: z.number().nonnegative(),
    cacheReadPerMillionUsd: z.number().nonnegative().optional(),
    cacheWritePerMillionUsd: z.number().nonnegative().optional(),
    cacheWrite1hPerMillionUsd: z.number().nonnegative().optional(),
});
export type UsageModelUnitPrice = z.infer<typeof usageModelUnitPriceSchema>;

/**
 * Prompt-cache validity window (TTL) for a model or conversation. `exact` comes from explicit provider records (for
 * example Claude Code's 5m/1h cache-creation split), `estimated` reflects documented or observed retention when
 * transcripts omit explicit TTL fields, and `unlimited` means no fixed expiry window applies.
 */
export const usageCacheTtlSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('exact'), minutes: z.number().positive() }),
    z.object({ kind: z.literal('estimated'), minutes: z.number().positive() }),
    z.object({ kind: z.literal('unlimited') }),
]);
export type UsageCacheTtl = z.infer<typeof usageCacheTtlSchema>;

export const usagePullRequestRowSchema = z.object({
    url: z.url(),
    number: z.number().int().positive(),
    repository: z.string(),
    title: z.string(),
    state: usagePullRequestStateSchema,
    mergedAt: count.optional(),
    sessionId: identifierSchema.optional(),
    additions: count,
    deletions: count,
});
export type UsagePullRequestRow = z.infer<typeof usagePullRequestRowSchema>;

const usageLimitWindowSchema = z.object({
    windowMinutes: count,
    usedPercent: z.number().min(0).max(100),
    resetsAt: count.optional(),
    /**
     * Which general plan window this is, as the provider names it (Claude Code's `five_hour` and `seven_day`, Codex's
     * primary and secondary windows of its `codex` limit). Absent for a window the provider did not name, so the usage
     * guard never mistakes a model-specific window for the account's weekly one by its length alone.
     */
    scope: z.enum(['session', 'weekly']).optional(),
    /**
     * The models whose shared quota this window measures, as a short display name (Antigravity's `Gemini` and `Claude &
     * GPT` groups, each with its own windows). Absent for a window that covers the whole account. A used-up group
     * leaves the others usable, so `usageLimitedUntil` judges each group on its own.
     */
    group: z.string().min(1).max(80).optional(),
});

/**
 * Pay-as-you-go credits the account can spend once a plan window is used up, as the provider reports them (Codex's
 * `credits`). `balance` is absent when the account is unlimited or the provider named no amount.
 */
export const usageCreditsSchema = z.object({
    unlimited: z.boolean(),
    balance: z.number().nonnegative().optional(),
    /**
     * ISO 4217 code when `balance` is money in major units (Claude Code's extra usage left this month); absent for
     * Codex's own credits, which are a count.
     */
    currency: z
        .string()
        .regex(/^[A-Z]{3}$/)
        .optional(),
});
export type UsageCredits = z.infer<typeof usageCreditsSchema>;

/**
 * The plan notices a user can dismiss (`usage.dismissNotice`): the pace reminder, which warns that a window runs out
 * before it resets, and the credits notice, shown while the weekly window is at the usage guard but the account keeps
 * working on credits.
 */
export const usageNoticeSchema = z.enum(['planPace', 'credits']);
export type UsageNotice = z.infer<typeof usageNoticeSchema>;

/**
 * Banked rate-limit resets the account holds: a Codex reset credit is a stored, one-time reset of the plan windows that
 * the user spends when they choose. `nextExpiresAt` is absent when no available credit names an expiry.
 */
const usageResetCreditsSchema = z.object({
    availableCount: count,
    nextExpiresAt: count.optional(),
});
export type UsageResetCredits = z.infer<typeof usageResetCreditsSchema>;

/**
 * Latest provider-reported plan rate-limit windows: Codex writes them into its own transcript, and a running Claude
 * Code Chat answers them when asked (its `/usage`). Account-wide, not limited to Caxri Sessions.
 */
export const usageLimitSchema = z.object({
    provider: usageAgentProviderSchema,
    observedAt: count,
    planType: z.string().max(64).optional(),
    /**
     * Claude Code's account rate-limit tier, e.g. `default_claude_max_5x`, which tells Max 5x from Max 20x where
     * `planType` only says `max`. Read from Claude Code's own account config; absent for Codex or when unknown.
     */
    rateLimitTier: z.string().max(64).optional(),
    windows: z.array(usageLimitWindowSchema).max(4),
    /**
     * Absent when the provider does not report credits, or reports an account without any.
     */
    credits: usageCreditsSchema.optional(),
    /**
     * Banked resets the account holds, asked of a running Codex Chat (its transcript records none). Absent when none
     * are held or the count is not known yet.
     */
    resetCredits: usageResetCreditsSchema.optional(),
    /**
     * When the user last dismissed this provider's pace reminder (`usage.dismissNotice`), from any Client. Clients hide
     * the reminder while it falls on their current local day (`isPlanPaceDismissed`).
     */
    paceDismissedAt: count.optional(),
    /**
     * When the user last dismissed this provider's credits notice (`usage.dismissNotice`), from any Client. Clients
     * hide the notice for a day after it (`weeklyCreditsNotice`).
     */
    creditsNoticeDismissedAt: count.optional(),
});
export type UsageLimit = z.infer<typeof usageLimitSchema>;
