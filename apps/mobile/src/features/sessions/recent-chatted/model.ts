import { selectRecentChattedSessions } from '@caxri/protocol';

import type { Translate } from '../../../i18n';
import { translate } from '../../../i18n';
import type { QueryScreenKind } from '../../connection/query-screen-kind';
import { queryScreenKind } from '../../connection/query-screen-kind';
import type { MobileSession, MobileSessionItem } from '../session-model';
import { toMobileSessionItem } from '../session-model';

export interface RecentChattedView {
    /**
     * True when showing locally cached Sessions while offline rather than a fresh `mobile.session.recent` response.
     */
    isSaved: boolean;
    kind: QueryScreenKind;
    sessions: MobileSessionItem[];
}

/**
 * Resolves the state of the Mobile "Recently Chatted" sheet. Live Server reads take precedence when connected and
 * healthy, spanning every granted Project; while disconnected, locally cached Sessions with `lastUserMessageAt` remain
 * jumpable with `isSaved: true` instead of claiming live Server state from a stale query cache.
 */
export const resolveRecentChattedView = ({
    cachedEntries,
    fetchStatus,
    isConnected = true,
    isError,
    now,
    serverSessions,
    t = translate,
}: {
    cachedEntries: readonly MobileSessionItem[];
    fetchStatus: 'fetching' | 'idle' | 'paused';
    isConnected?: boolean;
    isError: boolean;
    now: number;
    serverSessions?: readonly MobileSession[];
    t?: Translate;
}): RecentChattedView => {
    if (isError) {
        return { isSaved: false, kind: 'error', sessions: [] };
    }
    if (isConnected && fetchStatus !== 'paused' && serverSessions !== undefined) {
        const sessions = serverSessions.map((session) => toMobileSessionItem(session, t, now));
        return {
            isSaved: false,
            kind: sessions.length > 0 ? 'ready' : 'empty',
            sessions,
        };
    }
    if (!isConnected || fetchStatus !== 'fetching') {
        const cached = selectRecentChattedSessions(cachedEntries);
        if (cached.length > 0)
            return {
                isSaved: true,
                kind: 'ready',
                sessions: cached,
            };
    }
    return {
        isSaved: false,
        kind: queryScreenKind({
            fetchStatus: isConnected ? fetchStatus : 'idle',
            hasData: false,
            isError: false,
            itemCount: 0,
        }),
        sessions: [],
    };
};
