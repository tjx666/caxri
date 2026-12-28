import { useTranslation } from '../../../i18n';
import type { MobileTheme } from '../../../theme/tokens';
import { useHomeNoticeDiagnostics } from '../../diagnostics/use-home-notice-diagnostics';
import type { MobileUpdateNotice } from '../../update/use-mobile-update-notice';
import { useSettledHomeNotice } from '../hooks/use-settled-home-notice';
import { homeNoticeCandidates, isSessionListErrorShown } from '../session-notices';
import { savedAgeLabel } from '../session-row-model';
import { useHostSessions } from './host-sessions-provider';
import type { HomeNoticeKind } from './session-home-notice-banners';
import { ConnectionBanner, ListNotice, UpdateBanner } from './session-home-notice-banners';

/**
 * Which banner renders each notice kind, so `SessionHomeNotice` branches on three families rather than seven kinds
 * (react-doctor/no-high-complexity-react-function).
 */
const homeNoticeFamily: Record<HomeNoticeKind, 'connection' | 'list' | 'update'> = {
    'connection-stale': 'connection',
    'connection-unverified': 'connection',
    'list-error': 'list',
    'saved-copy': 'list',
    'update-available': 'update',
    'update-mismatch': 'update',
    'update-required': 'update',
};

/**
 * The one notice across the top of Session home. Connection, update, list failure, and saved copy can all be true at
 * once; `homeNoticeCandidates` orders them and Session home keeps only the most severe so the bars never stack above
 * the list. Notices that need nothing from the user float as a `NoticeIsland` and take no height; only those the user
 * must act on push the list down as a banner. The saved copy's age rides inside the stale connection message. A notice
 * that usually clears within a moment waits `useSettledHomeNotice`'s delay first, so a quick startup does not push the
 * list down and back up.
 */
export const SessionHomeNotice = ({
    connection,
    isFresh,
    isListVisible,
    isSessionCovered,
    now,
    onRetryConnection,
    theme,
    update,
}: {
    /**
     * The connection state that interrupts the screen, or `null` while the connection is fresh or a version mismatch
     * (which the update notice explains).
     */
    connection: 'stale' | 'unverified' | null;
    isFresh: boolean;
    /**
     * Whether the Session list itself is on screen, as opposed to a Session detail on a phone.
     */
    isListVisible: boolean;
    /**
     * Whether the side panel's drawer covers the Session on screen (`isSessionUnderSideDrawer`).
     */
    isSessionCovered: boolean;
    now: number;
    onRetryConnection: () => void;
    theme: MobileTheme;
    update: MobileUpdateNotice | null;
}) => {
    const { t } = useTranslation();
    const { sessions } = useHostSessions();
    const { error, hasLoaded, savedAt } = sessions;
    const isListError = isSessionListErrorShown({
        error,
        hasLoaded,
        isConnectionNoticeShown: connection !== null,
    });
    const isSavedCopy = savedAt !== null;
    const candidates = homeNoticeCandidates({
        connection,
        isListErrorShown: isListError,
        isListVisible,
        isSavedCopy,
        update: update?.kind ?? null,
    });
    const kind = useSettledHomeNotice(candidates);
    const updateDiagnostics = useHomeNoticeDiagnostics({
        connection,
        hasLoaded,
        isFresh,
        isListErrorShown: isListError,
        isListVisible,
        isSavedCopy,
        kind,
        topCandidate: candidates.at(0) ?? null,
    });
    if (kind === null) return null;
    const saved = savedAt === null ? null : savedAgeLabel(savedAt, now, t);
    switch (homeNoticeFamily[kind]) {
        case 'update':
            return update ? (
                <UpdateBanner
                    {...(kind === 'update-available' && updateDiagnostics)}
                    theme={theme}
                    update={update}
                />
            ) : null;
        case 'connection':
            return (
                <ConnectionBanner
                    isListVisible={isListVisible}
                    isSessionCovered={isSessionCovered}
                    onRetry={onRetryConnection}
                    saved={saved}
                    status={kind === 'connection-stale' ? 'stale' : 'unverified'}
                    theme={theme}
                />
            );
        case 'list':
            return <ListNotice kind={kind} saved={saved} theme={theme} />;
    }
};
