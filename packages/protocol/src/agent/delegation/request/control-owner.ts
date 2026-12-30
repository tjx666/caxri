import { z } from 'zod';

import { identifierSchema } from '../../../domain/identifiers.js';
import { ownerOnlyCommandPolicy } from '../../../transport/method-spec.js';
import { MAX_DELEGATION_REDIRECT_TEXT } from './redirect.js';

/**
 * The reply of `agent.delegation.detach`: permanently promotes a delegated or consult Session to a top-level Session
 * while preserving `createdBySessionId` and `createdByRelation` for history and cost attribution.
 */
export interface DelegationDetachReply {
    status: 'detached' | 'already_detached';
    detachedAt: number;
}

/**
 * `agent.delegation.steer` as a named type; annotated so the method registry's inferred type stays within the
 * compiler's serialization limit.
 *
 * @public
 */
export interface DelegationSteerSpec extends ReturnType<
    typeof ownerOnlyCommandPolicy<'server', 'control'>
> {
    params: z.ZodType<{ delegationId: string; text: string }>;
    result: z.ZodType<{ status: 'steered' }>;
}

/**
 * `agent.delegation.detach` as a named type; annotated for the same reason as {@link DelegationSteerSpec}.
 *
 * @public
 */
export interface DelegationDetachSpec extends ReturnType<
    typeof ownerOnlyCommandPolicy<'server', 'control'>
> {
    params: z.ZodType<{ sessionId: string }>;
    result: z.ZodType<DelegationDetachReply>;
}

const steerTextSchema = z
    .string()
    .trim()
    .min(1)
    .max(MAX_DELEGATION_REDIRECT_TEXT)
    .refine(
        (value) =>
            [...value].every((character) => {
                const code = character.codePointAt(0)!;
                return code === 9 || code === 10 || (code >= 32 && (code < 127 || code > 159));
            }),
        'Steered input cannot contain terminal control characters',
    );

const steer: DelegationSteerSpec = {
    ...ownerOnlyCommandPolicy('server', 'control'),
    params: z.strictObject({
        delegationId: identifierSchema,
        text: steerTextSchema,
    }),
    result: z.strictObject({
        status: z.literal('steered'),
    }),
};

const detach: DelegationDetachSpec = {
    ...ownerOnlyCommandPolicy('server', 'control'),
    params: z.strictObject({
        sessionId: identifierSchema,
    }),
    result: z.strictObject({
        status: z.enum(['detached', 'already_detached']),
        detachedAt: z.number().int().nonnegative(),
    }),
};

/**
 * Owner-only control operations on a delegated child Session: steering a running turn without taking over
 * (`agent.delegation.steer`), and permanently detaching the Session to top-level (`agent.delegation.detach`).
 */
export const agentDelegationControlOwnerMethods = {
    /**
     * Steers a running delegated Chat turn on behalf of the owner without triggering takeover (`human_intervened`),
     * leaving the parent Agent waiting for the child's result. Strictly refused (never queued) when the turn is not
     * running, waiting on a question or approval, already taken over, detached, or not steerable.
     */
    'agent.delegation.steer': steer,
    /**
     * Permanently detaches a delegated or consult Session to a top-level Session. One-way: ends parent waiting and
     * active delegation control, invalidates pending hand-back grants, disables automatic hand-back, and preserves
     * `createdBySessionId` and `createdByRelation` for history and cost attribution.
     */
    'agent.delegation.detach': detach,
} as const;
