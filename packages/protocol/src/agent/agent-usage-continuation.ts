import { z } from 'zod';

import { identifierSchema } from '../domain/identifiers.js';
import {
    DEFAULT_ANTIGRAVITY_SESSION_USAGE_GUARD_PERCENT,
    DEFAULT_WEEKLY_USAGE_GUARD_PERCENT,
    MAX_USAGE_GUARD_PERCENT,
    MIN_USAGE_GUARD_PERCENT,
} from '../domain/usage/usage-guard-settings.js';
import type { UsageCredits, UsageLimit } from '../domain/usage-contract.js';
import { hasUsableCredits } from '../domain/usage-contract.js';
import { commandPolicy, ownerOnlyCommandPolicy } from '../transport/method-spec.js';
import { agentChatModelSchema } from './agent-chat-models.js';
import { agentProviderSchema } from './agents.js';

/**
 * Default raw weekly usage, in percent, at which Server Core stops ordinary model requests for the provider's account
 * and keeps the rest for one hand-off (issue #2580). Compared against the provider's own figure, never a rounded
 * display value.
 */
const AGENT_USAGE_GUARD_PERCENT = DEFAULT_WEEKLY_USAGE_GUARD_PERCENT;

/**
 * Default raw 5-hour usage, in percent, of an Antigravity model group at which Server Core stops that group's ordinary
 * requests (issue #4339). Switching to another group's model is its way forward, so the guard keeps the rest for one
 * compaction while the conversation's cache is still warm: the model that takes over then writes a short summary into
 * its cache instead of the whole conversation. Measured on `agy` 1.5.28, a used-up group already refuses requests with
 * about 0.5% left, and readings come at most once a minute, so the reserve is three percent rather than one.
 */
const AGENT_SESSION_GUARD_PERCENT = DEFAULT_ANTIGRAVITY_SESSION_USAGE_GUARD_PERCENT;

/**
 * Which plan window a provider reported as used up: `session` is the 5-hour window, `weekly` the account's general
 * weekly window, and `unknown` a limit the provider did not attribute to either.
 */
export const agentUsageLimitWindowSchema = z.enum(['session', 'weekly', 'unknown']);
export type AgentUsageLimitWindow = z.infer<typeof agentUsageLimitWindowSchema>;

/**
 * The Session another Agent continued this work in, so the source links to its continuation.
 */
const agentChatContinuationSchema = z.strictObject({
    sessionId: identifierSchema,
    provider: agentProviderSchema,
});
export type AgentChatContinuation = z.infer<typeof agentChatContinuationSchema>;

/**
 * The model a usage card offers to continue on: a model of the Chat's own provider whose quota group still has room.
 */
const agentChatModelSwitchSchema = z.strictObject({
    model: z.string().min(1).max(200),
    displayName: z.string().min(1).max(200),
});
export type AgentChatModelSwitch = z.infer<typeof agentChatModelSwitchSchema>;

/**
 * At most this far ahead may a reset be for the Chat to wait for it on its own: a 5-hour window always fits, a weekly
 * window days away does not (issue #2220). Claude Code's own `autoContinueAtUsageLimit` uses the same horizon.
 */
export const AGENT_CHAT_AUTO_CONTINUE_HORIZON_MS = 24 * 60 * 60 * 1000;

/**
 * Automatic continuations a Chat makes in a row without the user's input. The first wait plus two more covers a reset
 * that a provider reports a little early, as Claude Code's own wait does; a limit that keeps failing the continuation
 * is left to the user.
 */
export const AGENT_CHAT_AUTO_CONTINUE_MAX_ATTEMPTS = 3;

/**
 * Why a Chat does not continue on its own once this limit resets: the provider named no reset time, the reset is beyond
 * {@link AGENT_CHAT_AUTO_CONTINUE_HORIZON_MS}, the Chat already continued {@link AGENT_CHAT_AUTO_CONTINUE_MAX_ATTEMPTS}
 * times in a row into the limit, or the account's weekly usage guard holds new requests back.
 */
const agentChatAutoContinueSkipReasonSchema = z.enum([
    'resetUnknown',
    'resetTooFar',
    'attemptsUsed',
    'usageGuard',
]);
export type AgentChatAutoContinueSkipReason = z.infer<typeof agentChatAutoContinueSkipReasonSchema>;

/**
 * The Chat continuing on its own after the limit resets (issue #2220), as Server Core schedules it: `waiting` until
 * `at` (the reset plus a short stagger), `continued` once a new turn started at `at`, `missed` when the Chat could not
 * continue near the reset (the Mac slept through it, or Server Core was not running), so the user decides instead, and
 * `skipped` with why it never waited. A cancelled wait drops the field. Server Core persists the latest wait per
 * Terminal, so a restart keeps a `waiting` Chat waiting, and a history replay that lost the failed turn's notice
 * (Claude Code's transcript keeps none) gets it back while the wait is `waiting` or `missed`.
 */
export const agentChatAutoContinueSchema = z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('waiting'), at: z.number().int().positive() }),
    z.strictObject({ status: z.literal('continued'), at: z.number().int().positive() }),
    z.strictObject({ status: z.literal('missed') }),
    z.strictObject({
        status: z.literal('skipped'),
        reason: agentChatAutoContinueSkipReasonSchema,
        /**
         * The usage guard window active when the wait was skipped for `usageGuard`, so later guard changes never reword
         * the skip line.
         */
        guardWindow: z.enum(['session', 'weekly']).optional(),
    }),
]);
export type AgentChatAutoContinue = z.infer<typeof agentChatAutoContinueSchema>;

/**
 * Set on a turn's `error` notice when the provider failed it because the plan's usage limit is used up, so a Client can
 * offer to continue in another Agent instead of matching provider text. Ordinary rate limits, overload, network, and
 * authentication failures never carry it.
 */
export const agentChatUsageLimitSchema = z.strictObject({
    window: agentUsageLimitWindowSchema,
    /**
     * The model group whose quota ran out when reported (for example Antigravity's `Gemini` or `Claude & GPT`).
     */
    group: z.string().min(1).max(80).optional(),
    /**
     * When the provider says the window resets, in epoch milliseconds.
     */
    resetsAt: z.number().int().positive().optional(),
    /**
     * Where another Agent continued from this failure. Server Core stamps it from the continuation's own delegation
     * record, so it survives a history replay.
     */
    continuedIn: agentChatContinuationSchema.optional(),
    /**
     * Whether the Chat continues on its own once the limit resets; absent while that is off or was cancelled.
     */
    autoContinue: agentChatAutoContinueSchema.optional(),
    /**
     * Set when Caxri's own weekly usage guard stopped the turn, not the provider's failure (issue #2733): the notice is
     * the wait's anchor after the guard lifts, and a Client words its headline for the guard instead of a failed turn.
     */
    trigger: z.literal('usageGuard').optional(),
    /**
     * A model of another quota group of the same account that still has quota (Antigravity's `Gemini` and `Claude &
     * GPT` groups), so the card offers to continue this Chat on it (`agentChat.continueWithModel`) instead of waiting.
     */
    switchModel: agentChatModelSwitchSchema.optional(),
    /**
     * Set when a later turn of the same Chat failed on a plan limit too, so that turn's notice carries the wait and its
     * actions. A Chat whose background work keeps waking the provider while the limit holds fails a turn on every wake;
     * Clients collapse each superseded notice to its headline instead of repeating the whole card.
     */
    superseded: z.literal(true).optional(),
});
export type AgentChatUsageLimit = z.infer<typeof agentChatUsageLimitSchema>;

/**
 * In-flight background model switch driven by `agentChat.continueWithModel`, synced across Desktop and Mobile.
 */
export const agentChatModelSwitchStateSchema = z.strictObject({
    targetModel: z.string().min(1).max(200),
    targetModelLabel: z.string().min(1).max(200).optional(),
    phase: z.enum(['compacting', 'switching']),
    startedAt: z.number().int().nonnegative(),
});
export type AgentChatModelSwitchState = z.infer<typeof agentChatModelSwitchStateSchema>;

/**
 * State of the account-wide hand-off budget kept back by the usage guard: `available` until one Chat generates a
 * hand-off, `generating` while it does, `used` once it ran (whatever the outcome), so the last percent is spent at most
 * once per account and weekly window.
 */
const agentUsageHandoffLeaseSchema = z.enum(['available', 'generating', 'used']);

/**
 * A provider account at or above its configured weekly threshold (default {@link AGENT_USAGE_GUARD_PERCENT}) or 5-hour
 * threshold (default {@link AGENT_SESSION_GUARD_PERCENT} for Antigravity model groups, disabled otherwise): ordinary
 * model requests (of that group's models, when `group` is set) are refused until `resetsAt`.
 */
export const agentUsageGuardSchema = z.strictObject({
    provider: agentProviderSchema,
    /**
     * The window the guard protects: the account's weekly window or 5-hour window.
     */
    window: z.enum(['session', 'weekly']).default('weekly'),
    /**
     * The model group a grouped guard covers, as the usage reading names it (`Gemini`).
     */
    group: z.string().min(1).max(80).optional(),
    /**
     * The active threshold (1 to 99) that armed or governs this guard.
     */
    thresholdPercent: z
        .number()
        .int()
        .min(MIN_USAGE_GUARD_PERCENT)
        .max(MAX_USAGE_GUARD_PERCENT)
        .optional(),
    usedPercent: z.number().min(0).max(100),
    resetsAt: z.number().int().positive(),
    handoff: agentUsageHandoffLeaseSchema,
});
export type AgentUsageGuard = z.infer<typeof agentUsageGuardSchema>;

/**
 * A hand-off document the source model wrote on the guard's reserved budget. `failed` keeps no text; the deterministic
 * path still works. Private user content: never logged.
 */
export const agentChatHandoffSchema = z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('generating'), startedAt: z.number().int().positive() }),
    z.strictObject({
        status: z.literal('generated'),
        text: z.string().min(1).max(16_000),
        createdAt: z.number().int().positive(),
    }),
    z.strictObject({
        status: z.literal('failed'),
        reason: z.enum(['rejected', 'timeout', 'unavailable', 'empty']),
        createdAt: z.number().int().positive(),
    }),
]);
export type AgentChatHandoff = z.infer<typeof agentChatHandoffSchema>;

/**
 * The usage guard as one Chat sees it: its account's guard, plus this Chat's hand-off document and the Session its work
 * continued in, both only for the guard's window, and whether the turn the guard stopped continues on its own once the
 * window resets (issue #2733; `autoContinueTurnId` names that turn for Cancel).
 */
export const agentChatUsageGuardSchema = agentUsageGuardSchema.extend({
    /**
     * For a `session` guard: the model of another group the card offers to compact and continue on.
     */
    switchModel: agentChatModelSwitchSchema.optional(),
    document: agentChatHandoffSchema.optional(),
    continuedIn: agentChatContinuationSchema.optional(),
    autoContinue: agentChatAutoContinueSchema.optional(),
    autoContinueTurnId: z.string().min(1).max(200).optional(),
});
export type AgentChatUsageGuard = z.infer<typeof agentChatUsageGuardSchema>;

/**
 * What the usage guard's card offers right now, on Desktop and the phone alike. `generate` is the one hand-off, offered
 * while the account's lease is free, the provider can run a tool-less side turn, and the window is not already at 100%,
 * where the provider would refuse the turn and spend the lease on nothing. `used` tells the user why it is gone when
 * another Chat took it.
 */
export function agentChatUsageGuardOffer(
    guard: Pick<
        AgentChatUsageGuard,
        'document' | 'group' | 'handoff' | 'switchModel' | 'usedPercent' | 'window'
    >,
    canAskSideQuestion: boolean,
): { generate: boolean; used: boolean; compactAndSwitch: boolean; switchOnly: boolean } {
    // A model-group guard (Antigravity 5-hour or weekly) keeps its reserve for one compaction before another group's
    // model takes over, not a hand-off. Once the group is used up there is nothing left to compact with, so the card
    // only switches.
    if (guard.group !== undefined) {
        const canSwitch = guard.switchModel !== undefined;
        return {
            generate: false,
            used: false,
            compactAndSwitch: canSwitch && guard.usedPercent < 100,
            switchOnly: canSwitch && guard.usedPercent >= 100,
        };
    }
    // An ungrouped 5-hour guard (Claude or Codex custom cap) has no model-group switch or weekly hand-off lease.
    if (guard.window === 'session') {
        return { generate: false, used: false, compactAndSwitch: false, switchOnly: false };
    }
    const isOpen = guard.handoff === 'available' && guard.document === undefined;
    return {
        generate: isOpen && canAskSideQuestion && guard.usedPercent < 100,
        used: guard.handoff !== 'available' && guard.document === undefined,
        compactAndSwitch: false,
        switchOnly: false,
    };
}

/**
 * Why a provider cannot take over the work. `current` is the Chat's own provider; `unsupported` has no Agent Chat.
 */
const agentChatContinuationTargetUnavailableSchema = z.enum([
    'current',
    'notInstalled',
    'unsupported',
    'usageLimited',
]);

const agentChatContinuationTargetSchema = z.strictObject({
    provider: agentProviderSchema,
    unavailable: agentChatContinuationTargetUnavailableSchema.optional(),
    /**
     * For `usageLimited`: when that provider's weekly window resets.
     */
    resetsAt: z.number().int().positive().optional(),
});
export type AgentChatContinuationTarget = z.infer<typeof agentChatContinuationTargetSchema>;

/**
 * How long dismissing the credits notice hides it, from any Client.
 */
export const CREDITS_NOTICE_DISMISS_MS = 24 * 60 * 60_000;

/**
 * Weekly windows whose raw usage is at or past `threshold` (default {@link AGENT_USAGE_GUARD_PERCENT}) and that have not
 * reset by `now`. A window without a known reset cannot be held to an end, so it never qualifies.
 */
function weeklyWindowsAtGuard(
    limit: Pick<UsageLimit, 'windows'> | null | undefined,
    now: number,
    threshold: number = AGENT_USAGE_GUARD_PERCENT,
): Array<{ group?: string; usedPercent: number; resetsAt: number }> {
    return (limit?.windows ?? []).flatMap(({ group, scope, usedPercent, resetsAt }) =>
        scope === 'weekly' && resetsAt !== undefined && resetsAt > now && usedPercent >= threshold
            ? [{ ...(group !== undefined && { group }), usedPercent, resetsAt }]
            : [],
    );
}

/**
 * 5-hour windows at or past `threshold` (default {@link AGENT_SESSION_GUARD_PERCENT}) that have not reset by `now`.
 * Supports both grouped (Antigravity) and ungrouped (Claude, Codex) windows; `null` disables the check.
 */
export function sessionGuardWindows(
    limit: Pick<UsageLimit, 'windows'> | null | undefined,
    now: number,
    threshold: number | null = AGENT_SESSION_GUARD_PERCENT,
): Array<{ group?: string; usedPercent: number; resetsAt: number }> {
    if (threshold === null) return [];
    return (limit?.windows ?? []).flatMap(({ group, scope, usedPercent, resetsAt }) =>
        scope === 'session' && resetsAt !== undefined && resetsAt > now && usedPercent >= threshold
            ? [{ ...(group !== undefined && { group }), usedPercent, resetsAt }]
            : [],
    );
}

/**
 * Weekly windows that arm the usage guard. At the built-in threshold (99%), an account with usable credits keeps
 * working past its weekly window by spending them, so it gets the credits notice instead ({@link weeklyCreditsNotice}).
 * A custom threshold below 99% is honored even when usable credits are present.
 */
export function weeklyUsageGuardWindows(
    limit: Pick<UsageLimit, 'windows' | 'credits'> | undefined,
    now: number,
    threshold: number | null = AGENT_USAGE_GUARD_PERCENT,
): Array<{ group?: string; usedPercent: number; resetsAt: number }> {
    if (threshold === null) return [];
    if (threshold >= AGENT_USAGE_GUARD_PERCENT && hasUsableCredits(limit?.credits)) return [];
    return weeklyWindowsAtGuard(limit, now, threshold);
}

/**
 * The first weekly window that arms the usage guard ({@link weeklyUsageGuardWindows}).
 */
export function weeklyUsageGuardWindow(
    limit: Pick<UsageLimit, 'windows' | 'credits'> | undefined,
    now: number,
    threshold: number | null = AGENT_USAGE_GUARD_PERCENT,
): { group?: string; usedPercent: number; resetsAt: number } | undefined {
    return weeklyUsageGuardWindows(limit, now, threshold)[0];
}

/**
 * The weekly window at the guard of an account that still has usable credits: requests go on, now spending credits,
 * until the window resets. The pace reminder gives way to the credits notice while this holds.
 */
export function weeklyCreditsWindow(
    limit: Pick<UsageLimit, 'windows' | 'credits'> | null | undefined,
    now: number,
): { usedPercent: number; resetsAt: number; credits: UsageCredits } | undefined {
    const credits = limit?.credits;
    if (!credits || !hasUsableCredits(credits)) return undefined;
    const window = weeklyWindowsAtGuard(limit, now, AGENT_USAGE_GUARD_PERCENT).at(0);
    if (!window) return undefined;
    return { usedPercent: window.usedPercent, resetsAt: window.resetsAt, credits };
}

/**
 * What the composer's credits notice shows: the {@link weeklyCreditsWindow}, except for {@link CREDITS_NOTICE_DISMISS_MS}
 * after the user dismissed it on any Client. Without usable credits the guard itself shows instead.
 */
export function weeklyCreditsNotice(
    limit: Pick<UsageLimit, 'windows' | 'credits' | 'creditsNoticeDismissedAt'> | null | undefined,
    now: number,
): { usedPercent: number; resetsAt: number; credits: UsageCredits } | undefined {
    const dismissedAt = limit?.creditsNoticeDismissedAt;
    if (dismissedAt !== undefined && now - dismissedAt < CREDITS_NOTICE_DISMISS_MS)
        return undefined;
    return weeklyCreditsWindow(limit, now);
}

const terminalTarget = { terminalId: identifierSchema };

/**
 * The usage-limit, usage guard, and cross-Agent continuation methods of `agentChatMethods`.
 */
export const agentChatUsageMethods = {
    /**
     * Every Agent provider with whether it can take this Chat's work over in a new Session
     * (`agentChat.continueInAgent`), and why not. Reads executables and the usage guard only; starts nothing.
     */
    'agentChat.continuationTargets': {
        ...commandPolicy('server', 'read'),
        params: z.strictObject(terminalTarget),
        result: z.strictObject({
            targets: z.array(agentChatContinuationTargetSchema).max(8),
        }),
    },
    /**
     * Continues this Chat's work in a new Session of the same Project with another Agent, without asking this Chat's
     * provider anything: Server Core writes the brief from what the Chat already shows (its hand-off document when one
     * was generated). `turnId` names the turn a usage limit failed; `manual` is the user's Continue in Another Agent
     * from a menu, which needs no limit but refuses a running turn; with neither, the continuation is the usage guard's
     * "Open in another Agent". The same turn, guard window, or (for `manual`) latest turn always resolves to the same
     * Session, so a retry or double click opens it instead of creating another. Fails with `CONFLICT` when the Chat has
     * nothing to continue from, and with `USAGE_LIMITED` when the target's own account is at the guard.
     */
    'agentChat.continueInAgent': {
        ...ownerOnlyCommandPolicy('server', 'control'),
        params: z.strictObject({
            ...terminalTarget,
            provider: agentProviderSchema,
            turnId: z.string().min(1).max(200).optional(),
            manual: z.literal(true).optional(),
        }),
        result: z.strictObject({
            sessionId: identifierSchema,
            delegationId: identifierSchema,
        }),
    },
    /**
     * Acts on the automatic continuation of the turn `turnId` that failed on a used-up plan limit (its notice's
     * `usageLimit.autoContinue`): `cancel` drops a pending wait, so the turn stays failed as if the Chat never waited;
     * `continueNow` continues the work in this Chat right away, the same way the wait would at the reset (also from a
     * `missed` wait). Fails with `CONFLICT` when that turn is not the Chat's latest usage-limit failure or the Chat is
     * busy.
     */
    'agentChat.usageLimitWait': {
        ...commandPolicy('server', 'control'),
        params: z.strictObject({
            ...terminalTarget,
            turnId: z.string().min(1).max(200),
            action: z.enum(['cancel', 'continueNow']),
        }),
        result: z.null(),
    },
    /**
     * Spends the usage guard's reserved budget on one tool-less turn in which this Chat's own model writes a hand-off
     * document. Returns once the lease is taken; the document lands in the snapshot's `usageGuard.document`. Once per
     * account and weekly window: a second call, from this Chat or another one on the same account, fails with
     * `CONFLICT`, as does a call while the Chat is not at the guard.
     */
    'agentChat.generateHandoff': {
        ...ownerOnlyCommandPolicy('server', 'control'),
        params: z.strictObject(terminalTarget),
        result: z.null(),
    },
    /**
     * Admits requests past the active guard for the rest of its window. `scope: 'chat'` admits only this Chat's direct
     * requests without waking other paused Chats, queues, or delegations; `scope: 'all'` (the default) lifts the guard
     * for the whole provider account (or model group). Does nothing when no guard is active.
     */
    'agentChat.bypassUsageGuard': {
        ...ownerOnlyCommandPolicy('server', 'control'),
        params: z.strictObject({
            ...terminalTarget,
            scope: z.enum(['chat', 'all']).optional(),
        }),
        result: z.null(),
    },
    /**
     * Continues this Chat on another model of its own provider whose quota group still has room (issue #4339): the
     * usage-limit card's "Continue with {model}" for the turn `turnId` that failed on a used-up group, or the 5-hour
     * guard card's "Compact and continue with {model}" (`compact`), which first compacts the conversation on the
     * current model with the budget the guard kept, while its cache is still warm. The Chat then switches models and,
     * when a turn was cut short (`turnId`, or the turn the guard stopped), picks the work up with a hidden prompt.
     * Returns once the work is underway; a busy Chat fails with `CONFLICT`.
     */
    'agentChat.continueWithModel': {
        ...commandPolicy('server', 'control'),
        params: z.strictObject({
            ...terminalTarget,
            model: agentChatModelSchema.shape.id,
            turnId: z.string().min(1).max(200).optional(),
            compact: z.literal(true).optional(),
        }),
        result: z.null(),
    },
};
