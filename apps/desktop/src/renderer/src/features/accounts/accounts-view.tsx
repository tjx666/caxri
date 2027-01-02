import { useState } from 'react';

import { RefreshCw } from 'lucide-react';

import { SurfaceErrorBoundary } from '../../components/surface-error-boundary';
import { Button } from '../../components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '../../components/ui/toggle-group';
import { Tooltip } from '../../components/ui/tooltip';
import { useTranslation } from '../../i18n';
import { cn } from '../../lib/utilities';
import { useIsFullScreen } from '../../stores/selectors';
import { UsageWorkbenchPage } from '../usage/usage-workbench-page';
import { refreshAccountsView } from './accounts-client';
import { AccountsOverview } from './accounts-overview';
import type { AccountsViewTab } from './view-store';
import { setAccountsViewTab, useAccountsViewStore } from './view-store';

/**
 * The Accounts & Usage view's single 36px top chrome strip and drag region, spanning from `x = 0` across the
 * traffic-light inset while the persistent 48px Navigation Rail starts directly beneath it.
 */
function AccountsHeader({
    activeTab,
    hasNavigationRail,
    isRefreshing,
    onRefresh,
    onTabChange,
}: {
    activeTab: AccountsViewTab;
    hasNavigationRail: boolean;
    isRefreshing: boolean;
    onRefresh: () => void;
    onTabChange: (tab: AccountsViewTab) => void;
}) {
    const { t } = useTranslation();
    const isFullScreen = useIsFullScreen();
    const leadingPadding = isFullScreen
        ? hasNavigationRail
            ? 'pl-(--navigation-rail-inset)'
            : 'pl-3'
        : 'pl-(--traffic-light-clearance)';

    return (
        <header
            className={cn(
                'accounts-header flex h-9 flex-none items-center gap-3 bg-title-bar-active-background pr-3 text-title-bar-active-foreground [-webkit-app-region:drag] window-inactive:bg-title-bar-inactive-background window-inactive:text-title-bar-inactive-foreground',
                leadingPadding,
            )}
        >
            <h1 className="m-0 flex-none text-[13px] font-semibold">{t('accounts.title')}</h1>
            <div className="[-webkit-app-region:no-drag]">
                <ToggleGroup
                    aria-label={t('accounts.tabs.label')}
                    value={[activeTab]}
                    onValueChange={(next: AccountsViewTab[]) => {
                        // Base UI emits an empty array when the already-pressed item is clicked again; ignore it so one
                        // sub-view always stays active.
                        if (next.length > 0) onTabChange(next[0]);
                    }}
                >
                    <ToggleGroupItem value="accounts">
                        {t('accounts.tabs.accounts')}
                    </ToggleGroupItem>
                    <ToggleGroupItem value="usage">{t('accounts.tabs.usage')}</ToggleGroupItem>
                </ToggleGroup>
            </div>
            <div className="ml-auto flex items-center [-webkit-app-region:no-drag]">
                <Tooltip
                    content={t(
                        activeTab === 'usage'
                            ? 'accounts.refreshUsageTooltip'
                            : 'accounts.refreshTooltip',
                    )}
                >
                    <Button
                        aria-label={t('accounts.refresh')}
                        className="size-6 rounded-md text-muted hover:text-foreground"
                        disabled={isRefreshing}
                        size="icon"
                        variant="ghost"
                        onClick={onRefresh}
                    >
                        <RefreshCw
                            aria-hidden="true"
                            className={cn(
                                isRefreshing && 'animate-spin motion-reduce:animate-none',
                            )}
                            size={13}
                        />
                    </Button>
                </Tooltip>
            </div>
        </header>
    );
}

/**
 * Top-level Accounts & Usage Navigation Rail view (`navigation.showAccounts`, `Ctrl+Alt+3`). Unmounts its inner queries
 * and active sub-view whenever hidden so `usage.report` and `agentAvailability.get` never poll in the background, while
 * preserving the selected sub-tab (`Accounts` vs `Usage`) and returning immediately from the shared query cache.
 */
export function AccountsView({
    hasNavigationRail,
    isActive,
}: {
    hasNavigationRail: boolean;
    isActive: boolean;
}) {
    const activeTab = useAccountsViewStore((state) => state.activeTab);
    const [isRefreshing, setIsRefreshing] = useState(false);

    if (!isActive) return null;

    const handleRefresh = () => {
        setIsRefreshing(true);
        void refreshAccountsView(activeTab).finally(() => setIsRefreshing(false));
    };

    return (
        <div
            className="accounts-view navigation-view-host absolute inset-0 z-10 flex flex-col bg-background text-foreground"
            data-navigation-view="accounts"
        >
            <SurfaceErrorBoundary resetKey="accounts" scope="accounts">
                <AccountsHeader
                    activeTab={activeTab}
                    hasNavigationRail={hasNavigationRail}
                    isRefreshing={isRefreshing}
                    onRefresh={handleRefresh}
                    onTabChange={setAccountsViewTab}
                />
                <div
                    className={cn(
                        'relative flex min-h-0 flex-1 flex-col',
                        hasNavigationRail && 'pl-(--navigation-rail-width)',
                    )}
                >
                    {activeTab === 'accounts' ? (
                        <AccountsOverview />
                    ) : (
                        <div className="min-h-0 flex-1">
                            <UsageWorkbenchPage embedded />
                        </div>
                    )}
                </div>
            </SurfaceErrorBoundary>
        </div>
    );
}
