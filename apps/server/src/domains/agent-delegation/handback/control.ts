import type { DelegationControlChange } from '@caxri/protocol';
import { MAX_DELEGATION_CONTROL_CHANGES } from '@caxri/protocol';

import type { CaxriDatabase, StoredAgentDelegation, StoredDelegationHandBack } from '../../db';

export { sessionControls, sessionGrants } from '../../db';

/**
 * The task a hand-back continues: the Session's newest task that ran in a Terminal launch. A refused follow-up is also
 * stored, as a failed task with no launch, and must not be mistaken for the task the child actually ran.
 */
export function handBackAnchor(
    database: Pick<CaxriDatabase, 'agentDelegations'>,
    sessionId: string,
): StoredAgentDelegation | undefined {
    return database.agentDelegations
        .forSession(sessionId)
        .filter((task) => task.receipt.terminalId && task.launchId && task.providerSessionId)
        .toSorted((a, b) => b.receipt.createdAt - a.receipt.createdAt)[0];
}

/**
 * When one Session changed hands, oldest first and capped to the newest {@link MAX_DELEGATION_CONTROL_CHANGES}: each
 * task's takeover and each hand-back the user did not take back. An `invalidated` grant is left out, since the user
 * kept the Session; a `pending` one is in, since the Session already waits on the delegating Agent. `undefined` when
 * nothing changed hands.
 */
export function controlChanges(
    takeoverTimes: readonly number[] | undefined,
    grants: readonly StoredDelegationHandBack[] | undefined,
): DelegationControlChange[] | undefined {
    const changes: DelegationControlChange[] = [
        ...(takeoverTimes ?? []).map((at) => ({ kind: 'taken_over' as const, at })),
        ...(grants ?? [])
            .filter((grant) => grant.state !== 'invalidated')
            .map((grant) => ({
                kind: 'handed_back' as const,
                at: grant.createdAt,
                trigger: grant.trigger,
            })),
    ];
    if (changes.length === 0) return undefined;
    return changes.toSorted((a, b) => a.at - b.at).slice(-MAX_DELEGATION_CONTROL_CHANGES);
}
