import { z } from 'zod';

import { agentProviderIds } from '../agent/agents.js';
import { commandPolicy, ownerOnlyCommandPolicy } from '../transport/method-spec.js';
import { identifierSchema } from './identifiers.js';
import { delegationCostSummarySchema, sessionCostSchema } from './usage/session-cost.js';
import {
    sessionUsageReportParametersSchema,
    sessionUsageReportSchema,
} from './usage/session-usage-contract.js';
import type { UsageCredits, UsageLimit } from './usage/usage-primitives.js';
import {
    usageAgentProviderSchema,
    usageCreditsSchema,
    usageLimitSchema,
    usageLocalDateSchema,
    usageModelUnitPriceSchema,
    usageNoticeSchema,
    usagePullRequestRowSchema,
    usageTokenBreakdownSchema,
} from './usage/usage-primitives.js';
import { weeklyLimitActivitySchema } from './usage/weekly-limit-activity.js';

export type { DelegationCostSummary, SessionCost } from './usage/session-cost.js';
export type {
    UsageCacheTtl,
    UsageCredits,
    UsageLimit,
    UsageModelUnitPrice,
    UsageNotice,
    UsagePullRequestRow,
    UsagePullRequestState,
    UsageResetCredits,
    UsageTokenBreakdown,
} from './usage/usage-primitives.js';
export { usageCreditsSchema, usageLimitSchema, usageNoticeSchema, usageTokenBreakdownSchema };

/**
 * Selectable report windows. Each preset ends today in the requested time zone (`today` is that day alone, `all` has no
 * lower bound); `custom` spans the request's own `start` through `end`.
 */
export const usageRangeIds = ['today', '7d', '30d', '90d', '365d', 'all', 'custom'] as const;
export type UsageRange = (typeof usageRangeIds)[number];

/**
 * Which Agent Sessions a report counts: `caxri` only those Caxri Sessions hosted (the usage ledger), `all` every Agent
 * transcript on this machine, including conversations run outside Caxri.
 */
export const usageScopeIds = ['caxri', 'all'] as const;
export type UsageScope = (typeof usageScopeIds)[number];

const count = z.number().int().nonnegative();
const usd = z.number().nonnegative();
const localDate = usageLocalDateSchema;
const agentProvider = usageAgentProviderSchema;

export const usageReportParametersSchema = z
    .object({
        /**
         * IANA zone the Client renders in; day boundaries, the heatmap, and hour-of-day use it.
         */
        timeZone: z.string().min(1).max(64),
        range: z.enum(usageRangeIds),
        /**
         * First and last local day of a `custom` range, both inclusive; required by `custom` and rejected otherwise.
         */
        start: localDate.optional(),
        end: localDate.optional(),
        provider: agentProvider.optional(),
        /**
         * Defaults to `caxri`.
         */
        scope: z.enum(usageScopeIds).optional(),
    })
    .refine(
        ({ end, range, start }) =>
            range === 'custom'
                ? start !== undefined && end !== undefined && start <= end
                : start === undefined && end === undefined,
        { error: 'A custom range needs start <= end; other ranges take neither' },
    );
export type UsageReportParameters = z.infer<typeof usageReportParametersSchema>;

const usageDaySchema = z.object({
    date: localDate,
    tokens: count,
    costUsd: usd,
    activeMs: count,
});
export type UsageDay = z.infer<typeof usageDaySchema>;

const usageWindowSchema = z.object({ costUsd: usd, tokens: count });

const usageProviderRowSchema = z.object({
    provider: agentProvider,
    costUsd: usd,
    tokens: usageTokenBreakdownSchema,
    sessions: count,
    activeMs: count,
});

const usageModelRowSchema = z.object({
    model: z.string().min(1).max(200),
    resolvedModel: z.string().min(1).max(200).optional(),
    unitPrice: usageModelUnitPriceSchema.optional(),
    provider: agentProvider,
    costUsd: usd,
    tokens: usageTokenBreakdownSchema,
    /**
     * False when no price is known for the model; its cost counts as zero and the Client says so.
     */
    isPriced: z.boolean(),
});

const usageProjectRowSchema = z.object({
    projectId: identifierSchema,
    title: z.string(),
    /**
     * True when the Project's metadata was removed after the usage was recorded.
     */
    isRemoved: z.boolean(),
    /**
     * The bucket for Agent Sessions run outside Caxri whose working directory is in no Project.
     */
    isOutsideCaxri: z.boolean(),
    costUsd: usd,
    tokens: count,
    sessions: count,
    activeMs: count,
    pullRequestsMerged: count,
});
export type UsageProjectRow = z.infer<typeof usageProjectRowSchema>;

const usageSessionRowSchema = z.object({
    sessionId: identifierSchema,
    title: z.string(),
    projectTitle: z.string(),
    isArchived: z.boolean(),
    isDeleted: z.boolean(),
    /**
     * One Agent Session run outside Caxri rather than a Caxri Session; its title is the working directory's name.
     */
    isOutsideCaxri: z.boolean(),
    providers: z.array(agentProvider).max(agentProviderIds.length),
    costUsd: usd,
    tokens: count,
    activeMs: count,
    lastActivityAt: count,
    pullRequestsMerged: count,
});
export type UsageSessionRow = z.infer<typeof usageSessionRowSchema>;

const modelName = z.string().max(200);

/**
 * Whether the account keeps working past its plan windows by spending credits. A reported account without a named
 * balance has credits on the provider's word.
 */
export function hasUsableCredits(credits: UsageCredits | undefined): boolean {
    if (!credits) return false;
    return credits.unlimited || credits.balance === undefined || credits.balance > 0;
}

/**
 * Whether a quota group (`Gemini`, `Claude & GPT`) covers `model`, by one of the group's words appearing in the id.
 */
export function isUsageQuotaGroupForModel(
    group: string | undefined,
    model: string | undefined,
): boolean {
    if (!group || !model) return false;
    const id = model.toLowerCase();
    return group
        .toLowerCase()
        .split(/[^a-z\d]+/u)
        .some((word) => word.length > 1 && id.includes(word));
}

/**
 * When the latest of the plan windows that are used up resets, or `undefined` when the provider would take a request
 * now: no window is at 100% with a later reset, or the account keeps working past its windows on credits. `window`
 * narrows the check to one general window; an unnamed window then never counts.
 *
 * Windows that name a model `group` are judged per group: without a `model` (or when no group names it), the account is
 * limited only while every group has a used-up window, since a request to another group's model still goes through, and
 * it is limited until the first group frees up. When `model` matches one or more groups, only those groups and any
 * ungrouped account-wide windows apply, so a Chat on a used-up group is treated as limited even while another group
 * still has quota. Windows without a group form one group, so an account-wide provider reads as before.
 */
export function usageLimitedUntil(
    limit: Pick<UsageLimit, 'credits' | 'windows'> | undefined,
    now: number,
    window?: 'session' | 'weekly',
    model?: string,
): number | undefined {
    if (!limit || hasUsableCredits(limit.credits)) return undefined;
    const hasMatchingGroup =
        model !== undefined &&
        limit.windows.some((item) => isUsageQuotaGroupForModel(item.group, model));
    const relevantWindows = hasMatchingGroup
        ? limit.windows.filter(
              (item) => item.group === undefined || isUsageQuotaGroupForModel(item.group, model),
          )
        : limit.windows;
    const groups = new Map<string, number | undefined>();
    for (const { resetsAt, scope, usedPercent, group = '' } of relevantWindows) {
        // When narrowed to one model, every remaining window (its own group plus any account-wide window) must have
        // quota for that model's request to go through.
        const groupKey = hasMatchingGroup ? '' : group;
        if (!groups.has(groupKey)) groups.set(groupKey, undefined);
        if (resetsAt === undefined || usedPercent < 100 || resetsAt <= now) continue;
        if (window !== undefined && scope !== window) continue;
        groups.set(groupKey, Math.max(groups.get(groupKey) ?? 0, resetsAt));
    }
    let until: number | undefined;
    for (const groupUntil of groups.values()) {
        if (groupUntil === undefined) return undefined;
        until = Math.min(until ?? groupUntil, groupUntil);
    }
    return until;
}

/**
 * How a request to spend one banked reset ended (`usage.redeemResetCredit`). `reset` and `alreadyRedeemed` both mean
 * the credit was spent and the plan windows were reset; `nothingToReset`, `noCredit`, and `alreadyRedeemed` are Codex's
 * own answers. `notEligible` is Caxri's check, which spends nothing: no credit is held, or no plan window is nearly
 * used up. `unavailable` means no running Codex Chat could be asked. `unconfirmed` means the request was sent but Codex
 * did not confirm it (a timeout or a dropped connection): retrying with the same `attemptId` checks that attempt
 * instead of spending another credit.
 */
const usageResetCreditOutcomeSchema = z.enum([
    'reset',
    'alreadyRedeemed',
    'nothingToReset',
    'noCredit',
    'notEligible',
    'unavailable',
    'unconfirmed',
]);
export type UsageResetCreditOutcome = z.infer<typeof usageResetCreditOutcomeSchema>;

const usageRedeemResetCreditResultSchema = z.strictObject({
    outcome: usageResetCreditOutcomeSchema,
});

/**
 * Running totals of the conversation bound to one Agent Terminal, for the status bar. Priced by the same rules as the
 * Usage page, but over that conversation's own transcript files only (forked or resumed history included, since the
 * conversation carries it). `limit` is the newest rate-limit observation for the provider from any conversation or
 * Usage report Server Core has read, not only this one, because a plan limit is account-wide. Codex reports it in its
 * transcript; Claude Code reports it only while one of its Chats is running (see `PlanLimitRefresh`).
 */
export const agentUsageReadoutSchema = z.object({
    provider: agentProvider,
    tokens: usageTokenBreakdownSchema,
    costUsd: usd,
    models: z.array(modelName).max(64),
    unpricedModels: z.array(modelName).max(64),
    limit: usageLimitSchema.optional(),
});
export type AgentUsageReadout = z.infer<typeof agentUsageReadoutSchema>;

export const usageReportSchema = z.object({
    generatedAt: count,
    timeZone: z.string(),
    range: z.enum(usageRangeIds),
    provider: agentProvider.optional(),
    scope: z.enum(usageScopeIds),
    today: localDate,
    /**
     * First local day of the selected range; absent for `all`.
     */
    rangeStart: localDate.optional(),
    /**
     * Last local day of the selected range; absent when the range ends today.
     */
    rangeEnd: localDate.optional(),
    totals: z.object({
        costUsd: usd,
        tokens: usageTokenBreakdownSchema,
        /**
         * What the cache reads would have cost at the uncached input price, minus what they cost.
         */
        cacheSavingsUsd: usd,
        activeMs: count,
        sessionsCreated: count,
        sessionsArchived: count,
        sessionsWithUsage: count,
        /**
         * Agent Sessions run outside Caxri with usage in range; always 0 for the `caxri` scope.
         */
        outsideSessionsWithUsage: count,
        pullRequestsCreated: count,
        pullRequestsMerged: count,
        linesAdded: count,
        linesDeleted: count,
    }),
    /**
     * Fixed burn windows independent of `range`, filtered by `provider`.
     */
    windows: z.object({
        today: usageWindowSchema,
        last7Days: usageWindowSchema,
        last30Days: usageWindowSchema,
    }),
    /**
     * Days with usage within the last 53 weeks, oldest first, independent of `range`. Days without usage are omitted.
     */
    activity: z.array(usageDaySchema).max(371),
    /**
     * Tokens per local hour of day within `range`.
     */
    hourOfDay: z.array(count).length(24),
    providers: z.array(usageProviderRowSchema).max(agentProviderIds.length),
    models: z.array(usageModelRowSchema).max(200),
    projects: z.array(usageProjectRowSchema).max(500),
    sessions: z.array(usageSessionRowSchema).max(200),
    /**
     * Merged pull requests within `range`, most recent first.
     */
    pullRequests: z.array(usagePullRequestRowSchema).max(50),
    limits: z.array(usageLimitSchema).max(agentProviderIds.length),
    /**
     * Daily consumption shares for each provider's weekly plan limit (and model quota group, when applicable).
     */
    weeklyLimitActivity: z.array(weeklyLimitActivitySchema).max(16).optional(),
    pricing: z.object({
        source: z.enum(['remote', 'cache', 'bundled']),
        updatedAt: count.optional(),
    }),
    coverage: z.object({
        agentSessions: count,
        /**
         * Agent Sessions whose transcript was never found, so their usage is unknown.
         */
        unavailable: count,
        /**
         * Agent Sessions in Caxri Sessions whose transcript the background scan has not read yet; their usage is
         * missing or from the previous scan until it does. A first open over hundreds of transcripts, or the first open
         * after an upgrade that changes what is stored, reads them in the background instead of blocking the report.
         */
        pendingScans: count,
        /**
         * Created pull requests whose GitHub outcome has not been fetched yet.
         */
        pendingPullRequests: count,
        unpricedModels: z.array(modelName).max(50),
        /**
         * Present for the `all` scope.
         */
        outsideCaxri: z
            .object({
                /**
                 * Agent transcripts found outside the usage ledger.
                 */
                agentSessions: count,
                /**
                 * Transcripts the first background scan has not read yet; their usage is missing until it does.
                 */
                pendingScans: count,
            })
            .optional(),
    }),
});
export type UsageReport = z.infer<typeof usageReportSchema>;

export const usageMethods = {
    'usage.report': {
        ...commandPolicy('server', 'read'),
        params: usageReportParametersSchema,
        result: usageReportSchema,
    },
    /**
     * Dedicated single-Session usage analysis report backing the `caxri-session-usage://<sessionId>` tab.
     */
    'usage.sessionReport': {
        ...commandPolicy('server', 'read'),
        params: sessionUsageReportParametersSchema,
        result: sessionUsageReportSchema,
    },
    /**
     * Everything one Session's Agent conversations have cost so far, attributed the way the Usage page's Session rows
     * are (to the Session that first hosted each conversation) and priced the same way. `null` while the ledger holds
     * no usage for it.
     */
    'usage.sessionCost': {
        ...commandPolicy('server', 'read'),
        params: z.strictObject({ sessionId: identifierSchema }),
        result: sessionCostSchema.nullable(),
    },
    /**
     * What the Sessions one Session delegated to or consulted (transitively) have cost, for its Delegated Sessions
     * strip. Owner-only. Figures are estimates unless a provider reported its own cost; never a charge.
     * `delegatedSessions` is 0 and `children` empty when no descendant has ledger usage.
     */
    'usage.delegationSummary': {
        ...ownerOnlyCommandPolicy('server', 'read'),
        params: z.strictObject({ sessionId: identifierSchema }),
        result: delegationCostSummarySchema,
    },
    /**
     * The newest plan rate-limit reading of every provider Server Core has seen, from the usage ledger and running
     * conversations, for a surface with no Agent Terminal in view. A provider with no reading yet is absent.
     */
    'usage.limits': {
        ...commandPolicy('server', 'read'),
        params: z.strictObject({}),
        result: z.array(usageLimitSchema).max(agentProviderIds.length),
    },
    /**
     * Hides one of the provider's plan notices on every Client: the pace reminder for the rest of the local day, the
     * credits notice for a day. The Server keeps the time in `app_state` and returns it on the reading
     * (`UsageLimit.paceDismissedAt`, `UsageLimit.creditsNoticeDismissedAt`), so a restart or another device does not
     * bring it back.
     */
    'usage.dismissNotice': {
        ...commandPolicy('server', 'write'),
        params: z.strictObject({ provider: agentProvider, notice: usageNoticeSchema }),
        result: z.null(),
    },
    /**
     * Spends one Codex banked reset through the Terminal's running Codex Chat, irreversibly. The Server rechecks the
     * account's credits and plan windows first (see `isResetCreditRedeemable`) and sends nothing when they no longer
     * qualify. `attemptId` is one user confirmation: a retry after `unconfirmed` reuses it, so Codex's backend
     * deduplicates instead of spending a second credit. Owner-only, so no Agent Endpoint can spend a credit.
     */
    'usage.redeemResetCredit': {
        ...ownerOnlyCommandPolicy('server', 'write'),
        params: z.strictObject({
            terminalId: identifierSchema,
            attemptId: z.string().min(8).max(100),
        }),
        result: usageRedeemResetCreditResultSchema,
    },
    /**
     * Null when the Terminal has no bound Agent session, its transcript is not found, or it recorded no usage yet.
     * Polled by the status bar like `terminal.agentThroughput`; each call parses only bytes appended since the last.
     */
    'terminal.agentUsage': {
        ...commandPolicy('server', 'read'),
        params: z.object({ terminalId: identifierSchema }),
        result: agentUsageReadoutSchema.nullable(),
    },
    /**
     * What one subagent of the Terminal's bound conversation billed, by the Chat task id (the tool call that spawned
     * it), priced like `terminal.agentUsage` and without `limit`. Null for a provider that keeps no per-subagent
     * transcript (Codex, Grok Build), a subagent whose transcript is not found yet, or one that recorded no usage yet.
     */
    'terminal.agentTaskUsage': {
        ...commandPolicy('server', 'read'),
        params: z.object({ terminalId: identifierSchema, taskId: z.string().min(1).max(200) }),
        result: agentUsageReadoutSchema.nullable(),
    },
} as const;
