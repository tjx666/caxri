import { z } from 'zod';

import { identifierSchema } from '../identifiers.js';

const count = z.number().int().nonnegative();
const usd = z.number().nonnegative();

export const sessionCostSchema = z.object({
    /**
     * What the Session's own Agent work cost. Absent, together with `isPartial`, when the ledger holds no usage for the
     * Session itself (it is unknown, not free); a Session whose only usage is its delegated Sessions' carries just the
     * `delegated*` fields.
     */
    costUsd: usd.optional(),
    /**
     * True when a model the Session used has no known price, so `costUsd` undercounts.
     */
    isPartial: z.boolean().optional(),
    /**
     * An estimate of what the Sessions this one delegated or consulted cost (transitively), present only when at least
     * one of them has ledger usage. Never a charge: it mixes provider-reported cost with API list-price estimates.
     */
    delegatedCostUsd: usd.optional(),
    delegatedSessions: count.optional(),
    delegatedIsPartial: z.boolean().optional(),
});
/**
 * Most direct children one summary lists; the same bound as the Delegated Sessions feed.
 */
const MAX_DELEGATION_COST_CHILDREN = 1000;

const delegationCostChildSchema = z.strictObject({
    sessionId: identifierSchema,
    /**
     * The child's whole subtree (itself and its delegated descendants), an estimate.
     */
    costUsd: usd,
    isPartial: z.boolean(),
    /**
     * True while any task in the subtree is still running, so the figure may grow.
     */
    isActive: z.boolean(),
    sessionCount: count,
});

export const delegationCostSummarySchema = z.strictObject({
    delegatedCostUsd: usd,
    delegatedSessions: count,
    /**
     * True when a model has no price, the walk hit its Session or depth bound, so the total is a lower bound.
     */
    isPartial: z.boolean(),
    /**
     * True while any descendant task is running, so the total may grow.
     */
    isActive: z.boolean(),
    /**
     * True while the ledger scan was still running when this answered, so ledger rows may be missing; ask again.
     */
    isScanPending: z.boolean(),
    children: z.array(delegationCostChildSchema).max(MAX_DELEGATION_COST_CHILDREN),
});
export type DelegationCostSummary = z.infer<typeof delegationCostSummarySchema>;

export type SessionCost = z.infer<typeof sessionCostSchema>;
