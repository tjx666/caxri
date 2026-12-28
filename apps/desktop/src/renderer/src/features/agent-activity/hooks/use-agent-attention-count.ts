import { useSyncExternalStore } from 'react';

import { useWorkbenchStore } from '../../../stores/workbench';
import {
    cachedHumanControlledSessionKey,
    subscribeDelegationFeedCache,
} from '../../delegation/delegation-feed-cache';
import { topLevelProjects } from '../../primary-sidebar/project-visibility';
import { agentAttentionCount } from '../agent-activity-rows';

const NO_RECORDS: never[] = [];

function subscribeNothing(): () => void {
    return () => {};
}

function emptyKey(): string {
    return '';
}

/**
 * How many Sessions need the user, counted by the rule that fills Activity's "Needs attention" group: the side bar's
 * Activity badge and the Zen Mode attention dot both read this, so the two never disagree.
 *
 * The count is computed inside the store selector and compared as a number, so a bootstrap update that changes any
 * other Session or Project field re-renders neither consumer. When an unarchived pending delegated Session exists, it
 * also subscribes to `agent.delegation.sessions` cache updates keyed by the sorted taken-over id set so takeover and
 * hand-back refresh the badge without refetching.
 */
export function useAgentAttentionCount(): number {
    const hasPendingDelegated = useWorkbenchStore(
        (state) =>
            state.bootstrap?.sessions.some(
                (session) =>
                    session.hasPendingAttention &&
                    session.archivedAt === undefined &&
                    session.createdByRelation === 'delegated',
            ) ?? false,
    );
    const humanControlledKey = useSyncExternalStore(
        hasPendingDelegated ? subscribeDelegationFeedCache : subscribeNothing,
        hasPendingDelegated ? cachedHumanControlledSessionKey : emptyKey,
    );
    return useWorkbenchStore((state) => {
        const sessions = state.bootstrap?.sessions ?? NO_RECORDS;
        return agentAttentionCount({
            ...(humanControlledKey !== '' && {
                humanControlledSessionIds: new Set(humanControlledKey.split('\n')),
            }),
            projects: topLevelProjects(state.bootstrap?.projects ?? NO_RECORDS),
            selectedSessionId: state.bootstrap?.selectedSessionId,
            sessions,
            terminals: state.bootstrap?.terminals ?? NO_RECORDS,
        });
    });
}
