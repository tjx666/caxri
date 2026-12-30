import { z } from 'zod';

import { sessionRelationSchema } from '../../domain/domain.js';
import { identifierSchema } from '../../domain/identifiers.js';
import type { MethodSpec } from '../../transport/method-spec.js';
import { ownerOnlyCommandPolicy } from '../../transport/method-spec.js';
import { agentProviderIds } from '../agents.js';
import { delegationApprovalSummarySchema } from './agent-delegation-approval.js';
import { agentDelegationApprovalMethods } from './agent-delegation-approval-contract.js';
import {
    agentDelegationStatusSchema,
    delegationRetryScheduleOutcomeSchema,
} from './agent-delegation-contract.js';
import {
    delegationQuestionSummarySchema,
    delegationWaitingOnSchema,
} from './agent-delegation-question.js';
import {
    agentDelegationQuestionMethods,
    agentDelegationQuestionOwnerMethods,
} from './agent-delegation-question-contract.js';
import { agentDelegationControlOwnerMethods } from './request/control-owner.js';

export type { DelegationDetachReply } from './request/control-owner.js';
import {
    agentDelegationFailureSchema,
    delegationProviderSchema,
    delegationSelectionSchema,
    delegationTypeSchema,
} from './agent-delegation-settings.js';

/**
 * Most creating Sessions one `agent.delegation.sessions` read names; the sidebar asks for the Sessions it lists.
 */
export const MAX_DELEGATION_CREATORS = 64;

/**
 * Most Sessions one `agent.delegation.sessions` read returns, newest first. A creating Session with more has older
 * Sessions the read leaves out.
 */
export const MAX_DELEGATION_SESSIONS = 1000;

/**
 * Longest `step` of a Delegated Session, in characters. A step is one short line, never a transcript excerpt.
 */
export const MAX_DELEGATION_STEP_LENGTH = 120;

/**
 * Longest stored result summary, in characters (Unicode code points).
 */
export const MAX_DELEGATION_RESULT_SUMMARY_LENGTH = 280;

/**
 * Where a result summary came from: `authored` is the closing `Summary:` line the delegated Agent was told to write,
 * `excerpt` is the first paragraph of its answer, used when it wrote no such line.
 */
export const delegationResultSourceSchema = z.enum(['authored', 'excerpt']);
export type DelegationResultSource = z.infer<typeof delegationResultSourceSchema>;

/**
 * A step is clipped by characters, so a text of astral characters is up to twice as many UTF-16 units; the schema bound
 * is in units, which is what `z.string().max` counts.
 */
const stepSchema = z.string().max(MAX_DELEGATION_STEP_LENGTH * 2);

/**
 * Who a delegated or consult Session answers to now: `delegated` while the Agent that delegated it can follow it up,
 * `human` after the user took it over (it stays so until the user hands it back), and `handback_pending` from the
 * user's hand-back until that Agent's next follow-up uses it or something the hand-back was pinned to moves. Derived
 * from the newest task and the hand-back grants, never stored; `takenOverAt` keeps the history.
 */
const delegationControlSchema = z.enum(['human', 'handback_pending', 'delegated']);
export type DelegationControl = z.infer<typeof delegationControlSchema>;

/**
 * The most control changes one feed entry carries, newest kept: a Session handed back and taken over again this many
 * times already says what the timeline needs.
 */
export const MAX_DELEGATION_CONTROL_CHANGES = 20;

/**
 * One moment the Session changed hands, for the child timeline's dividers: `taken_over` when the user first acted in a
 * task, `handed_back` when a hand-back gave the Session to the Agent that delegated it. `trigger` says who handed it
 * back: the user, or Caxri after the user left it alone (`auto`). A hand-back that something invalidated before the
 * Agent used it is not a change: the user kept the Session.
 */
const delegationControlChangeSchema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('taken_over'), at: z.number().int().positive() }),
    z.strictObject({
        kind: z.literal('handed_back'),
        at: z.number().int().positive(),
        trigger: z.enum(['auto', 'user']),
    }),
]);
export type DelegationControlChange = z.infer<typeof delegationControlChangeSchema>;

const agentDelegationResultSummarySchema = z.strictObject({
    summary: z.string().max(MAX_DELEGATION_RESULT_SUMMARY_LENGTH * 2),
    source: delegationResultSourceSchema,
    /**
     * The task that produced the summary. A Client compares it with the Session's `delegationId` (the newest task) to
     * tell whether the result belongs to that task or to an earlier completed one.
     */
    delegationId: identifierSchema,
    /**
     * When that task completed, in epoch milliseconds.
     */
    completedAt: z.number().int().positive(),
});

/**
 * One Session another Session created (see `sessionRelationSchema`) with what the delegation that runs in it shows.
 * Every field after `relation` is optional because a Session can exist with no delegation (a hand-off Session whose
 * task was pruned, or one an older build created).
 */
const agentDelegationSessionSchema = z.strictObject({
    sessionId: identifierSchema,
    createdBySessionId: identifierSchema,
    relation: sessionRelationSchema,
    delegationId: identifierSchema.optional(),
    provider: delegationProviderSchema.optional(),
    /**
     * The provider, model, effort and preset the task was admitted with, frozen at admission. It stays the label of a
     * preset removed from Settings since, and it is absent for a task started without a preset.
     */
    selection: delegationSelectionSchema.optional(),
    status: agentDelegationStatusSchema.optional(),
    failure: agentDelegationFailureSchema.optional(),
    failureResetsAt: z.number().int().positive().optional(),
    /**
     * The failed task this one retries, and the task a retry of this failed one runs as; see
     * `agentDelegationReceiptSchema`. Either may name a task pruned since.
     */
    retryOf: identifierSchema.optional(),
    retriedAs: identifierSchema.optional(),
    /**
     * Present while a scheduled retry of this failed task is pending; `retriedAs` is then the reserved successor, not a
     * started task. See `agentDelegationReceiptSchema`.
     */
    retryScheduledFor: z.number().int().positive().optional(),
    retryScheduleOutcome: delegationRetryScheduleOutcomeSchema.optional(),
    createdAt: z.number().int().positive().optional(),
    settledAt: z.number().int().positive().optional(),
    /**
     * When the user first acted in this Session (sent input, Stop, or Rewind), taking it over from the Session that
     * created it; from then on its replies no longer go back. Set once, and it survives a completed task. Absent until
     * a takeover.
     */
    takenOverAt: z.number().int().positive().optional(),
    /**
     * Who the Session answers to now; see {@link delegationControlSchema}. Present for a `delegated` or `consult`
     * Session that has a task. A Client words the takeover state from it, not from `takenOverAt`, which stays set after
     * a hand-back.
     */
    control: delegationControlSchema.optional(),
    /**
     * Every time the Session changed hands, oldest first and at most {@link MAX_DELEGATION_CONTROL_CHANGES} (the
     * newest). Absent for a Session never taken over.
     */
    controlChanges: z
        .array(delegationControlChangeSchema)
        .max(MAX_DELEGATION_CONTROL_CHANGES)
        .optional(),
    /**
     * What an active Agent Chat Session is doing now, as one short label. Absent for a Terminal Session, a settled
     * task, and a Chat that is between steps.
     */
    step: stepSchema.optional(),
    /**
     * The newest completed task's result, which outlives the 1024-record pruning of delegations and the Session's
     * archival. It names its own task (`result.delegationId`), which differs from `delegationId` while a later task
     * runs or after one failed. Absent when the newest completed task yielded no summary.
     */
    result: agentDelegationResultSummarySchema.optional(),
    /**
     * The open question this Session's Agent asked the Agent that delegated it, without its text. See
     * `agent-delegation-question.ts`.
     */
    question: delegationQuestionSummarySchema.optional(),
    /**
     * Who the open `question` waits on. Derived from the question, never stored: `parent` until it escalates, then
     * `user`. Absent without an open question.
     */
    waitingOn: delegationWaitingOnSchema.optional(),
    /**
     * The pending permission request of this Session's Chat, without its content. Chat Sessions only; `waitingOn` is
     * derived from the questions and the approvals together. See `agent-delegation-approval.ts`.
     */
    approval: delegationApprovalSummarySchema.optional(),
});

export type AgentDelegationSession = z.infer<typeof agentDelegationSessionSchema>;

/**
 * Most items one `agent.delegation.attention` read returns. The roll-up lists what needs the user, so a longer list is
 * cut after ranking and `isPartial` says so.
 */
export const MAX_DELEGATION_ATTENTION_ITEMS = 64;

/**
 * One Session below the root's direct children that needs the user (see `delegationAttentionKind`): the feed entry
 * without `step` and `result`, which a row that needs the user does not draw, plus the direct child of the root whose
 * subtree it sits in. Ids and closed values only; it carries no text.
 */
export type AgentDelegationAttentionItem = Omit<AgentDelegationSession, 'result' | 'step'> & {
    branchSessionId: string;
};

/**
 * The reply of `agent.delegation.attention`. `isPartial` is true when the walk below the root stopped at its depth or
 * size bound, or when more than {@link MAX_DELEGATION_ATTENTION_ITEMS} items needed the user, so the list may omit
 * some.
 */
export interface AgentDelegationAttentionReply {
    items: AgentDelegationAttentionItem[];
    isPartial: boolean;
}

/**
 * Annotated rather than inferred: the method registry's inferred type is at the compiler's serialization limit.
 */
const agentDelegationAttentionItemSchema: z.ZodType<AgentDelegationAttentionItem> =
    agentDelegationSessionSchema
        .omit({ result: true, step: true })
        .extend({ branchSessionId: identifierSchema });

/**
 * `agent.delegation.attention` as a named type; annotated for the same reason as {@link CancelScheduledRetrySpec}.
 *
 * @public
 */
export interface DelegationAttentionSpec extends ReturnType<
    typeof ownerOnlyCommandPolicy<'server', 'read'>
> {
    params: z.ZodType<{ sessionId: string }>;
    result: z.ZodType<AgentDelegationAttentionReply>;
}

const delegationAttention: DelegationAttentionSpec = {
    ...ownerOnlyCommandPolicy('server', 'read'),
    params: z.strictObject({ sessionId: identifierSchema }),
    result: z.strictObject({
        items: z.array(agentDelegationAttentionItemSchema).max(MAX_DELEGATION_ATTENTION_ITEMS),
        isPartial: z.boolean(),
    }),
};

/**
 * Payload of the transient `agent.delegation.progress` event: the step an active Chat Session is on, or none once it is
 * between steps. It carries no task text, only the short label; it is never logged.
 */
export const agentDelegationProgressSchema = z.strictObject({
    sessionId: identifierSchema,
    delegationId: identifierSchema,
    step: stepSchema.optional(),
});

export type AgentDelegationProgress = z.infer<typeof agentDelegationProgressSchema>;

/**
 * Most task IDs one `agent.delegation.statuses` read names.
 */
export const MAX_DELEGATION_STATUS_IDS = 64;

/**
 * One named task's state, with no answer text. `failureResetsAt` and `provider` let a Client word a limit failure;
 * `result` is present only when the Session's stored result summary was produced by this exact `delegationId`.
 */
const agentDelegationStatusEntrySchema = z.strictObject({
    delegationId: identifierSchema,
    sessionId: identifierSchema,
    provider: delegationProviderSchema,
    /**
     * The task's type (`selection.type` on its receipt), so a timeline record can say what was asked.
     */
    type: delegationTypeSchema.optional(),
    status: agentDelegationStatusSchema,
    failure: agentDelegationFailureSchema.optional(),
    failureResetsAt: z.number().int().positive().optional(),
    settledAt: z.number().int().positive().optional(),
    retryOf: identifierSchema.optional(),
    retriedAs: identifierSchema.optional(),
    /**
     * Pending scheduled retry and last refusal; see `agentDelegationReceiptSchema`.
     */
    retryScheduledFor: z.number().int().positive().optional(),
    retryScheduleOutcome: delegationRetryScheduleOutcomeSchema.optional(),
    /**
     * The open question and who it waits on; see `agentDelegationSessionSchema`.
     */
    question: delegationQuestionSummarySchema.optional(),
    waitingOn: delegationWaitingOnSchema.optional(),
    approval: delegationApprovalSummarySchema.optional(),
    /**
     * The stored result summary of this exact task (`result.delegationId === delegationId`), absent when another task
     * superseded it or when the task produced no summary.
     */
    result: agentDelegationResultSummarySchema.optional(),
});

export type AgentDelegationStatusEntry = z.infer<typeof agentDelegationStatusEntrySchema>;

/**
 * How a failed task can be retried. `resume` continues the same Session's native conversation; `fresh` starts the task
 * again in a new Session on the same workbench root.
 */
export const delegationRetryModeSchema = z.enum(['resume', 'fresh']);
export type DelegationRetryMode = z.infer<typeof delegationRetryModeSchema>;

const RETRY_UNAVAILABLE_REASONS = [
    'human_input',
    'target_changed',
    'session_changed',
    'target_busy',
    'no_provider_session',
    'resume_unsupported',
    'caller_gone',
    'worktree_gone',
    'already_retried',
    'not_retryable',
    'no_reset_time',
    'schedule_pending',
] as const;
export type DelegationRetryUnavailableReason = (typeof RETRY_UNAVAILABLE_REASONS)[number];

/**
 * Why a retry mode cannot run now, as a closed enum a Client words itself. Annotated rather than inferred: the method
 * registry's inferred type is at the compiler's serialization limit, and a long inline enum is what it spends it on.
 */
const delegationRetryUnavailableReasonSchema: z.ZodType<DelegationRetryUnavailableReason> =
    z.enum(RETRY_UNAVAILABLE_REASONS);

const delegationRetryOptionSchema = z.strictObject({
    mode: delegationRetryModeSchema,
    /**
     * Always the failed task's provider; a switch to another Agent is listed in `switchTargets`.
     */
    provider: delegationProviderSchema,
    available: z.boolean(),
    unavailableReason: delegationRetryUnavailableReasonSchema.optional(),
});

export type DelegationRetryOption = z.infer<typeof delegationRetryOptionSchema>;

/**
 * Whether a retry can be scheduled for the provider's reset, apart from the two immediate modes. `scheduledFor` is the
 * time it would run (reset plus margin), or the time it runs while one is pending (`schedule_pending`).
 */
export interface DelegationRetrySchedule {
    available: boolean;
    scheduledFor?: number;
    unavailableReason?: DelegationRetryUnavailableReason;
}

/**
 * Annotated rather than inferred, like the reply below: the method registry's inferred type is at the compiler's
 * serialization limit.
 */
const delegationRetryScheduleSchema: z.ZodType<DelegationRetrySchedule> = z.strictObject({
    available: z.boolean(),
    scheduledFor: z.number().int().positive().optional(),
    unavailableReason: delegationRetryUnavailableReasonSchema.optional(),
});

/**
 * The reply of `agent.delegation.retry`: `started` names the new task, `scheduled` the time a pending retry will run. A
 * scheduled reply carries no `sessionId`: no successor Session exists yet.
 */
export type DelegationRetryReply =
    | { status: 'started'; delegationId: string; sessionId: string }
    | { status: 'scheduled'; delegationId: string; scheduledFor: number };

/**
 * Annotated rather than inferred: the method registry's inferred type is at the compiler's serialization limit.
 */
const delegationRetryReplySchema: z.ZodType<DelegationRetryReply> = z.discriminatedUnion('status', [
    z.strictObject({
        status: z.literal('started'),
        delegationId: identifierSchema,
        sessionId: identifierSchema,
    }),
    z.strictObject({
        status: z.literal('scheduled'),
        delegationId: identifierSchema,
        scheduledFor: z.number().int().positive(),
    }),
]);

/**
 * `agent.delegation.cancelScheduledRetry` as a named type. Annotated rather than inferred: the method registry's
 * inferred type is at the compiler's serialization limit, and one more inferred method pushes it over. The literal
 * `owner`, `effect`, and `principal` stay, because the method-type helpers read them. Exported only so the registry's
 * declaration can name it.
 *
 * @public
 */
export interface CancelScheduledRetrySpec extends ReturnType<
    typeof ownerOnlyCommandPolicy<'server', 'control'>
> {
    params: z.ZodType<{ delegationId: string }>;
    result: z.ZodType<{ cancelled: boolean }>;
}

const cancelScheduledRetry: CancelScheduledRetrySpec = {
    ...ownerOnlyCommandPolicy('server', 'control'),
    params: z.strictObject({ delegationId: identifierSchema }),
    result: z.strictObject({ cancelled: z.boolean() }),
};

/**
 * Why the Server refused a hand-back (`agent.delegation.handBack`), carried as `details.reason` of the error so a
 * Client words it itself. `not_taken_over`: the Session is not under the user's control. `child_busy`: the Session's
 * Agent is in a turn, waits on a request, or has queued input. `draft_active`: a Terminal Agent's prompt holds text the
 * user typed and did not submit. `child_changed`: its Terminal, launch, or conversation is gone or moved.
 * `parent_gone`: the Agent that delegated it is no longer running. `parent_changed`: that Agent is another launch or
 * Endpoint generation than the one that delegated.
 */
export const delegationHandBackRefusalSchema = z.enum([
    'not_taken_over',
    'child_busy',
    'draft_active',
    'child_changed',
    'parent_gone',
    'parent_changed',
]);
export type DelegationHandBackRefusal = z.infer<typeof delegationHandBackRefusalSchema>;

/**
 * The reply of `agent.delegation.handBack`. `delegationId` is the task the delegating Agent continues with `create
 * --follow-up`: the Session's newest task that ran, which can differ from the one named. `duplicate` means a hand-back
 * was already pending and nothing changed.
 */
export interface DelegationHandBackReply {
    grantId: string;
    delegationId: string;
    status: 'granted' | 'duplicate';
}

/**
 * `agent.delegation.handBack` as a named type; annotated for the same reason as {@link CancelScheduledRetrySpec}.
 *
 * @public
 */
export interface HandBackSpec extends ReturnType<
    typeof ownerOnlyCommandPolicy<'server', 'control'>
> {
    params: z.ZodType<{ delegationId: string }>;
    result: z.ZodType<DelegationHandBackReply>;
}

const handBack: HandBackSpec = {
    ...ownerOnlyCommandPolicy('server', 'control'),
    params: z.strictObject({ delegationId: identifierSchema }),
    result: z.strictObject({
        grantId: identifierSchema,
        delegationId: identifierSchema,
        status: z.enum(['granted', 'duplicate']),
    }),
};

/**
 * `agent.delegation.statuses` as a named type; annotated for the same reason as {@link CancelScheduledRetrySpec}.
 *
 * @public
 */
export interface DelegationStatusesSpec extends ReturnType<
    typeof ownerOnlyCommandPolicy<'server', 'read'>
> {
    params: z.ZodType<{ delegationIds: string[] }>;
    result: z.ZodType<{ statuses: Array<z.infer<typeof agentDelegationStatusEntrySchema>> }>;
}

const delegationStatuses: DelegationStatusesSpec = {
    ...ownerOnlyCommandPolicy('server', 'read'),
    params: z.strictObject({
        delegationIds: z.array(identifierSchema).min(1).max(MAX_DELEGATION_STATUS_IDS),
    }),
    result: z.strictObject({
        statuses: z.array(agentDelegationStatusEntrySchema).max(MAX_DELEGATION_STATUS_IDS),
    }),
};

export const agentDelegationSessionsMethods = {
    ...agentDelegationQuestionMethods,
    ...agentDelegationApprovalMethods,
    ...agentDelegationQuestionOwnerMethods,
    ...agentDelegationControlOwnerMethods,
    /**
     * The Sessions the named Sessions created, each with its newest delegation's state and stored result, for the
     * Delegated Sessions feed. Owner-only: an Agent Endpoint grant carries the same capability but must not read other
     * Sessions' results. It never claims an unread answer (`markCollected`), so reading the feed does not make a
     * caller's answer evictable before the caller has read it.
     */
    'agent.delegation.sessions': {
        ...ownerOnlyCommandPolicy('server', 'read'),
        params: z.strictObject({
            createdBySessionIds: z.array(identifierSchema).min(1).max(MAX_DELEGATION_CREATORS),
        }),
        result: z.strictObject({
            sessions: z.array(agentDelegationSessionSchema).max(MAX_DELEGATION_SESSIONS),
        }),
    },
    /**
     * What needs the user in the delegation tree below a Session's direct children, for the parent strip: the Sessions
     * at depth two and deeper whose newest task waits on the user (an approval, an escalated question, or a blocked
     * prompt) or really failed, with retried failures folded away on the Server before anything is ranked or cut.
     * Direct children are the Delegated Sessions feed's job and never repeat here. Follows `delegated` and `consult`
     * edges only, so a hand-off Session is not rolled up. Owner-only and non-claiming like the feed.
     */
    'agent.delegation.attention': delegationAttention,
    /**
     * The state of each named task, by task ID, for the records a Chat timeline draws where its Agent delegated work.
     * Unlike `agent.delegation.sessions`, which reports the newest task of a Session, this names the exact task, so a
     * record keeps showing the outcome of the task it stands for after a follow-up replaced the Session's newest.
     * Owner-only and non-claiming like the feed; a pruned or unknown ID is absent from the result.
     */
    'agent.delegation.statuses': delegationStatuses,
    /**
     * Which retry modes the owner may use for one failed task now, for the Retry action's menu. Owner-only and
     * read-only: it changes nothing and claims nothing.
     */
    'agent.delegation.retryOptions': {
        ...ownerOnlyCommandPolicy('server', 'read'),
        params: z.strictObject({ delegationId: identifierSchema }),
        result: z.strictObject({
            options: z.array(delegationRetryOptionSchema).max(2),
            schedule: delegationRetryScheduleSchema,
            /**
             * The Agents a fresh retry could switch to instead of the failed task's own: installed, not at their weekly
             * usage guard, in the static order Claude Code, Codex, then the others. Empty whenever a fresh retry is not
             * available now.
             */
            switchTargets: z.array(delegationProviderSchema).max(agentProviderIds.length),
        }),
    },
    /**
     * Retries one failed task, now or at the provider's reset, as the Agent that delegated it: the new task keeps that
     * Agent's ownership, so it can still `wait` on and read the result. Owner-only (an Agent cannot retry for itself)
     * and idempotent per failed task and operation: the same request again returns the same task or schedule, a
     * different one is a conflict. Without `provider` the failed task's provider is used. `provider` switches a `fresh`
     * retry to another Agent, which launches with that Agent's current delegation settings (no model, effort, or preset
     * carries over); it is allowed only with mode `fresh` and without `scheduleAt`.
     *
     * `scheduleAt: "reset"` holds the claim and runs the retry when the receipt's `failureResetsAt` plus a margin has
     * passed; the Server reads that time itself, so a Client never names one. The reply is then `scheduled`.
     */
    'agent.delegation.retry': {
        ...ownerOnlyCommandPolicy('server', 'control'),
        params: z
            .strictObject({
                delegationId: identifierSchema,
                mode: delegationRetryModeSchema,
                scheduleAt: z.literal('reset').optional(),
                provider: delegationProviderSchema.optional(),
            })
            .refine(
                ({ provider, mode, scheduleAt }) =>
                    provider === undefined || (mode === 'fresh' && scheduleAt === undefined),
                { error: 'provider requires mode fresh and no scheduleAt', path: ['provider'] },
            ),
        result: delegationRetryReplySchema,
    },
    /**
     * Cancels a pending scheduled retry and releases its claim. Idempotent: `cancelled` is false when nothing is
     * pending, including a retry that already started.
     */
    'agent.delegation.cancelScheduledRetry': cancelScheduledRetry,
    /**
     * Gives a taken-over delegated or consult Session back to the Agent that delegated it: the user's explicit "you may
     * continue this". Owner-only, so an Agent can never hand a Session back to itself. It sends nothing to the
     * Session's Agent and restores nothing on the old tasks, whose takeover mark and history stay. It stores one
     * single-use grant pinned to the Session's Agent (launch, conversation, finished turn, input epoch) and to the
     * delegating Agent (Terminal, launch), and notifies the delegating Agent, whose next `create --follow-up` of the
     * named task uses the grant and gets a new task in the same Terminal and conversation. Any new input, turn, launch,
     * or conversation change in the Session first drops the grant. Idempotent: while a grant is pending the same
     * request answers `duplicate`. Refused with a {@link delegationHandBackRefusalSchema} reason in `details.reason`.
     */
    'agent.delegation.handBack': handBack,
} as const satisfies Record<string, MethodSpec>;
