import type { RefObject } from 'react';
import { useEffect, useState } from 'react';
import type { HostInstance, LayoutChangeEvent } from 'react-native';
import { View } from 'react-native';

import { useRouter } from 'expo-router';

import { NoticeBanner } from '../../../components/notice-banner';
import { useTranslation } from '../../../i18n';
import type { MobileTheme } from '../../../theme/tokens';
import { useMobileClient } from '../../connection/mobile-client-provider';
import type { MobileUpdateNotice } from '../../update/use-mobile-update-notice';
import type { selectHomeNotice } from '../session-notices';
import {
    connectionBannerModel,
    connectionIslandLabel,
    connectionNoticeMessage,
    noticeIslandTopOffset,
    PINNED_RECONNECT_PERSIST_MS,
    pinnedRouteOf,
} from '../session-notices';
import { useHostSessions } from './host-sessions-provider';
import { NoticeIsland } from './notice-island';

/**
 * A notice kind `selectHomeNotice` can pick.
 */
export type HomeNoticeKind = NonNullable<ReturnType<typeof selectHomeNotice>>;

/**
 * Whether a pinned connection has kept reconnecting for {@link PINNED_RECONNECT_PERSIST_MS} since the notice mounted.
 * The notice only mounts while the connection is stale, so its lifetime is the outage's.
 */
const useHasPinnedReconnectPersisted = (isPinned: boolean): boolean => {
    const [hasPersisted, setHasPersisted] = useState(false);
    useEffect(() => {
        if (!isPinned) return;
        const timer = setTimeout(() => setHasPersisted(true), PINNED_RECONNECT_PERSIST_MS);
        return () => clearTimeout(timer);
    }, [isPinned]);
    return isPinned && hasPersisted;
};

/**
 * The update notice with its Install or Retry and Later actions; split out of `SessionHomeNotice` to keep its control
 * flow flat (react-doctor/no-high-complexity-react-function).
 */
export const UpdateBanner = ({
    bannerRef,
    onBannerLayout,
    onBannerMountChange,
    onDismissPress,
    theme,
    update,
}: {
    bannerRef?: RefObject<HostInstance | null>;
    onBannerLayout?: (event: LayoutChangeEvent) => void;
    onBannerMountChange?: (isMounted: boolean) => void;
    onDismissPress?: () => void;
    theme: MobileTheme;
    update: MobileUpdateNotice;
}) => {
    useEffect(() => {
        onBannerMountChange?.(true);
        return () => {
            onBannerMountChange?.(false);
        };
    }, [onBannerMountChange]);
    return (
        <NoticeBanner
            actionLabel={update.action ? update.actionLabel : undefined}
            actionTestID={
                update.action === 'retry-check' ? 'mobile-update-retry' : 'mobile-update-install'
            }
            bannerRef={bannerRef}
            isBusy={update.isBusy}
            message={update.message}
            onAction={update.run}
            onLayout={onBannerLayout}
            onSecondaryAction={
                update.canDismiss
                    ? () => {
                          onDismissPress?.();
                          update.dismiss();
                      }
                    : undefined
            }
            secondaryActionLabel={update.canDismiss ? update.dismissLabel : undefined}
            secondaryActionTestID="mobile-update-later"
            testID={update.testID}
            theme={theme}
            tone={update.tone}
        />
    );
};

/**
 * The stale or unverified connection notice; split out of `SessionHomeNotice` like `UpdateBanner`. An automatic
 * reconnect floats as `NoticeIsland` and takes no height; a notice the user must act on stays a banner.
 */
export const ConnectionBanner = ({
    isListVisible,
    isSessionCovered,
    onRetry,
    saved,
    status,
    theme,
}: {
    isListVisible: boolean;
    /**
     * The side panel's drawer covers the Session. The island then hides as it does under a sheet: floating over the
     * drawer's tab row, it hid the middle tabs and took their taps. Each drawer view says it is offline itself, and the
     * island returns when the drawer closes. A banner stays, since it pushes the drawer down instead of covering it.
     */
    isSessionCovered: boolean;
    onRetry: () => void;
    saved: string | null;
    status: 'stale' | 'unverified';
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    const { relayFailure, routePreference } = useMobileClient();
    const pinnedRoute = pinnedRouteOf(routePreference);
    const hasReconnectPersisted = useHasPinnedReconnectPersisted(pinnedRoute !== null);
    const { hostId } = useHostSessions();
    const router = useRouter();
    const model = connectionBannerModel(status, relayFailure, pinnedRoute, hasReconnectPersisted);
    const actionLabels = {
        reconnect: t('sessions.banner.reconnectNow'),
        retry: t('common.retry'),
        settings: t('sessions.banner.openSettings'),
    };
    const openSettings = (): void => {
        router.navigate(`/h/${encodeURIComponent(hostId)}/settings`);
    };
    const onAction = model.action === 'settings' ? openSettings : onRetry;
    const isSavedCopyShown = status === 'stale' && isListVisible && saved !== null;
    const message = connectionNoticeMessage(
        status,
        isSavedCopyShown ? saved : null,
        t,
        relayFailure,
    );
    if (model.presentation === 'island')
        return isSessionCovered ? null : (
            <NoticeIsland
                accessibilityLabel={message}
                action={{
                    label: actionLabels[model.action],
                    onPress: onAction,
                    testID: 'connection-retry-button',
                }}
                isBusy
                label={connectionIslandLabel(
                    isSavedCopyShown ? saved : null,
                    t,
                    relayFailure,
                    pinnedRoute,
                )}
                testID="connection-stale-banner"
                theme={theme}
                topOffset={noticeIslandTopOffset(isListVisible)}
                wrapperTestID={isSavedCopyShown ? 'session-list-saved' : undefined}
            />
        );
    const banner = (
        <NoticeBanner
            actionLabel={actionLabels[model.action]}
            actionTestID="connection-retry-button"
            message={message}
            onAction={onAction}
            testID="connection-stale-banner"
            theme={theme}
            tone={model.tone}
        />
    );
    // The saved copy is a fact this message now carries; the wrapper keeps its own id for the Android scenarios.
    return isSavedCopyShown ? (
        <View collapsable={false} testID="session-list-saved">
            {banner}
        </View>
    ) : (
        banner
    );
};

/**
 * The Session list's own notices. A failed refresh with Retry stays a banner because it needs the user; the saved-copy
 * age needs nothing, so it floats as an island and never move the list.
 */
export const ListNotice = ({
    kind,
    saved,
    theme,
}: {
    kind: HomeNoticeKind;
    saved: string | null;
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    const { sessions } = useHostSessions();
    const { error, isLoading, refresh } = sessions;
    switch (kind) {
        case 'list-error':
            return (
                <NoticeBanner
                    actionLabel={t('common.retry')}
                    isBusy={isLoading}
                    message={t('sessions.home.listError', { error: error ?? '' })}
                    onAction={() => {
                        void refresh();
                    }}
                    testID="session-list-error-notice"
                    actionTestID="session-list-retry"
                    theme={theme}
                    tone="danger"
                />
            );
        case 'saved-copy': {
            const message = t('sessions.home.savedCopy', { saved: saved ?? '' });
            return (
                <NoticeIsland
                    accessibilityLabel={message}
                    isBusy
                    label={message}
                    testID="session-list-saved"
                    theme={theme}
                    topOffset={noticeIslandTopOffset(true)}
                />
            );
        }
        default:
            return null;
    }
};
