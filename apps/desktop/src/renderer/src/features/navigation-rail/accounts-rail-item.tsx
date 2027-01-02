import { useState } from 'react';

import { agentProviderCatalog } from '@caxri/protocol';
import { ChartColumn } from 'lucide-react';

import { Tooltip } from '../../components/ui/tooltip';
import { useTranslation } from '../../i18n';
import { useCommandShortcut } from '../../lib/keybindings';
import { cn } from '../../lib/utilities';
import { useCaxriQuery } from '../../queries/client';
import { useSettings } from '../../stores/selectors';
import { accountsQuotaWarning } from '../accounts/status';
import { activateAccountsRailItem } from './navigation-commands';

const RAIL_LIMITS_STALE_MS = 60_000;

const railButtonClassName =
    'relative flex size-9 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted transition-colors duration-(--motion-feedback) hover:bg-state-hover hover:text-foreground focus-visible:shadow-[0_0_0_2px_var(--state-focus-ring)] focus-visible:outline-none';

const railButtonActiveClassName = 'bg-elevated text-foreground hover:bg-elevated';

/**
 * Accounts & Usage Rail entry (`navigation.showAccounts`, `Ctrl+Alt+3`). While the user is in another view, observes
 * only cached `usage.limits` + local usage-guard settings (never triggering `agentAvailability.get` sign-in probes) and
 * shows a subtle warning dot only when a provider's active quota hits the warning/guard ceiling or a reset credit is
 * about to expire.
 */
export function AccountsRailItem({ isActive }: { isActive: boolean }) {
    const { t } = useTranslation();
    const shortcut = useCommandShortcut('navigation.showAccounts');
    const settings = useSettings();
    const [mountedAt] = useState(Date.now);
    const limitsQuery = useCaxriQuery(
        'usage.limits',
        {},
        { enabled: !isActive, retry: false, staleTime: RAIL_LIMITS_STALE_MS },
    );
    const warning = isActive
        ? undefined
        : accountsQuotaWarning(
              limitsQuery.data,
              settings?.['agents.providers'],
              Math.max(mountedAt, limitsQuery.dataUpdatedAt),
          );
    const label = warning
        ? t(
              warning.kind === 'limit'
                  ? 'workbench.navigationRail.accountsQuotaLow'
                  : 'workbench.navigationRail.accountsCreditExpiring',
              { provider: agentProviderCatalog[warning.provider].displayName },
          )
        : t('workbench.navigationRail.accounts');

    return (
        <Tooltip content={label} shortcut={shortcut} side="right">
            <button
                aria-current={isActive ? 'page' : undefined}
                aria-label={label}
                className={cn(railButtonClassName, isActive && railButtonActiveClassName)}
                data-navigation-rail-item="accounts"
                type="button"
                onClick={activateAccountsRailItem}
            >
                <ChartColumn aria-hidden="true" size={18} />
                {warning && (
                    <span
                        aria-hidden="true"
                        className="navigation-rail-accounts-warning-dot absolute top-1.5 right-1.5 size-1.5 rounded-full bg-warning ring-2 ring-surface"
                        data-accounts-warning-dot={warning.kind}
                    />
                )}
            </button>
        </Tooltip>
    );
}
