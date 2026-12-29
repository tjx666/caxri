import { ScreenState } from '../../../components/screen-state';
import { useTranslation } from '../../../i18n';
import type { MobileTheme } from '../../../theme/tokens';
import type { NewSessionViewState } from '../hooks/use-new-session';

export const NewSessionStatus = ({
    state,
    theme,
}: {
    state: NewSessionViewState;
    theme: MobileTheme;
}) => {
    const { t } = useTranslation();
    if (state.dashboardError)
        return (
            <ScreenState
                actionLabel={t('common.retry')}
                kind="error"
                onAction={state.refreshDashboard}
                testID="new-session-projects-error"
                theme={theme}
                title={t('sessions.new.projectsFailed')}
            />
        );
    if (!state.isDashboardLoaded)
        // The Project list only loads while connected; offline, a spinner would never end, so it offers Reconnect now.
        return state.status === 'connected' ? (
            <ScreenState
                kind="loading"
                testID="new-session-projects-pending"
                theme={theme}
                title={t('sessions.new.projectsLoading')}
            />
        ) : (
            <ScreenState
                actionLabel={t('sessions.banner.reconnectNow')}
                isActionBusy={state.status === 'connecting'}
                kind="offline"
                onAction={state.retryConnection}
                testID="new-session-projects-pending"
                theme={theme}
                title={t('sessions.new.projectsReconnect')}
            />
        );
    if (state.projects.length === 0)
        return (
            <ScreenState
                detail={t('sessions.new.noProjectsBody')}
                kind="empty"
                testID="new-session-no-projects"
                theme={theme}
                title={t('sessions.new.noProjectsTitle')}
            />
        );
    return null;
};
