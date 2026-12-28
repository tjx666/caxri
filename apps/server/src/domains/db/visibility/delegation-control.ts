import type { DelegationControl } from '@caxri/protocol';

import type { CaxriDatabaseConnection } from '../database-connection';
import type { StoredDelegationHandBack } from '../models/delegation-handbacks';

/**
 * The grants of the named Sessions in any state, oldest first, grouped by Session.
 */
export function sessionGrants(
    database: Pick<CaxriDatabaseConnection, 'agentDelegations'>,
    sessionIds: readonly string[],
): Map<string, StoredDelegationHandBack[]> {
    return Map.groupBy(
        database.agentDelegations.handBacks.forSessions(sessionIds),
        (grant) => grant.sessionId,
    );
}

/**
 * Who each named Session answers to now, for the Sessions that have ever been taken over or handed back; any other
 * Session is absent and reads as `delegated`.
 *
 * - `handback_pending` while a grant is pending.
 * - `human` after a takeover, until a hand-back's follow-up created a newer task that the user has not taken over again.
 *   The old tasks keep their takeover mark for good, so the answer comes from the task that used the latest grant: if
 *   it is gone (pruned) or marked, the user is in control.
 *
 * `takeovers` and `grants` are the Sessions' takeovers and hand-back grants when the caller already read them (see
 * `AgentDelegationsModel.receiptsAndTakeoversForSessions` and {@link sessionGrants}), so nothing is read twice.
 */
export function sessionControls(
    database: Pick<CaxriDatabaseConnection, 'agentDelegations'>,
    sessionIds: readonly string[],
    takeovers?: ReadonlyMap<string, number>,
    grants: ReadonlyMap<string, StoredDelegationHandBack[]> = sessionGrants(database, sessionIds),
): Map<string, DelegationControl> {
    const controls = new Map<string, DelegationControl>();
    if (sessionIds.length === 0) return controls;
    const { agentDelegations } = database;
    for (const sessionId of sessionIds) {
        const mine = grants.get(sessionId) ?? [];
        if (mine.some((grant) => grant.state === 'pending')) {
            controls.set(sessionId, 'handback_pending');
            continue;
        }
        const used = mine.findLast((grant) => grant.state === 'consumed');
        const successor = used?.consumedBy && agentDelegations.get(used.consumedBy);
        if (successor && !successor.hasHumanIntervention) controls.set(sessionId, 'delegated');
    }
    // A Session never taken over has no mark on any task, so it is not `human`.
    const taken = takeovers ?? agentDelegations.takeoversForSessions(sessionIds);
    for (const sessionId of sessionIds) {
        const known = controls.get(sessionId);
        if (known === undefined && taken.has(sessionId)) controls.set(sessionId, 'human');
    }
    return controls;
}
