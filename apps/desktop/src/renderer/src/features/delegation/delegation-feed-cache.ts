import type { MethodResult } from '@caxri/protocol';
import type { QueryClient } from '@tanstack/react-query';

import { isQueryMethod, queryClient } from '../../queries/client';
import { humanControlledSessionIds } from './delegation-feed';

/**
 * The taken-over delegated Sessions (`humanControlledSessionIds`) across every Delegated Sessions feed read in the
 * cache, for commands that order Sessions outside React (previous/next Session, selecting a Project). The Project tree
 * keeps these reads mounted, so the answer matches the rows on screen.
 */
export function cachedHumanControlledSessionIds(
    client: QueryClient = queryClient,
): ReadonlySet<string> {
    const cached = client.getQueriesData<MethodResult<'agent.delegation.sessions'>>({
        predicate: ({ queryKey }) => isQueryMethod(queryKey, 'agent.delegation.sessions'),
    });
    return new Set(humanControlledSessionIds(cached.flatMap(([, data]) => data?.sessions ?? [])));
}

/**
 * Stable sorted key for {@link cachedHumanControlledSessionIds}, suitable as a `useSyncExternalStore` snapshot so
 * subscribers re-render only when the set of taken-over delegated Sessions actually changes.
 */
export function cachedHumanControlledSessionKey(client: QueryClient = queryClient): string {
    // `cachedHumanControlledSessionIds` deduplicates while keeping `humanControlledSessionIds`'s code-point sort order.
    return [...cachedHumanControlledSessionIds(client)].join('\n');
}

/**
 * Subscribes to cache updates for `agent.delegation.sessions` queries so consumers outside `useDelegationFeed` (such as
 * the Activity badge) react when a delegated Session is taken over or handed back.
 */
export function subscribeDelegationFeedCache(
    onStoreChange: () => void,
    client: QueryClient = queryClient,
): () => void {
    return client.getQueryCache().subscribe((event) => {
        if (
            (event.type === 'updated' || event.type === 'removed') &&
            isQueryMethod(event.query.queryKey as readonly unknown[], 'agent.delegation.sessions')
        )
            onStoreChange();
    });
}
