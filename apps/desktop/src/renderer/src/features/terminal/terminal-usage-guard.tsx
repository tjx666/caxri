import type { TerminalRecord } from '@caxri/protocol';
import { isCustomUsageGuardThreshold } from '@caxri/protocol';
import { Gauge, X } from 'lucide-react';

import { useClockTick } from '@/hooks/use-clock-tick';

import { Button } from '../../components/ui/button';
import { Tooltip } from '../../components/ui/tooltip';
import { useTranslation } from '../../i18n';
import { resolveAgentIcon } from '../../icons/agents/agent-icon-registry';
import { localizedLimitReset } from '../../lib/usage-format';
import {
    hideUsageGuardForADay,
    isUsageGuardHidden,
    useUsageGuardHiddenStore,
} from './terminal-usage-guard-hidden';

/**
 * The pane row telling a PTY Agent that its provider's account is at the weekly usage guard (issue #2608). It is
 * informational: Chats on the account are refused, but a running PTY is never interrupted and `--resume` is not
 * blocked, so the row only names the usage and the reset. It clears when Server Core drops `usageGuard` from the
 * record.
 */
export function TerminalUsageGuard({ terminal }: { terminal: TerminalRecord | undefined }) {
    const { t } = useTranslation();
    const now = useClockTick('minute');
    const hiddenUntil = useUsageGuardHiddenStore((state) => state.hiddenUntil);
    if (!terminal?.provider) return null;
    const { provider } = terminal;
    const guard = terminal.usageGuard;
    if (!guard || isUsageGuardHidden(hiddenUntil, terminal.provider, now)) return null;
    const guardWindow = guard.window ?? 'weekly';
    const isCustom = isCustomUsageGuardThreshold(provider, guardWindow, guard.thresholdPercent);
    const detail = t(isCustom ? 'terminal.usageGuard.customDetail' : 'terminal.usageGuard.detail', {
        reset: localizedLimitReset(guard.resetsAt, now, t),
        threshold: guard.thresholdPercent ?? 0,
    });
    const headline = t(
        guardWindow === 'session'
            ? 'terminal.usageGuard.sessionHeadline'
            : 'terminal.usageGuard.headline',
        {
            provider: resolveAgentIcon(terminal.provider).label,
            percent: Math.floor(guard.usedPercent),
        },
    );
    return (
        <div
            aria-live="polite"
            className="flex min-w-0 flex-none basis-7 items-center gap-2 border-t border-border bg-[color-mix(in_srgb,var(--surface)_65%,var(--background))] px-2 text-[11px] text-muted"
            data-terminal-usage-guard=""
            role="status"
        >
            <Gauge aria-hidden className="size-3.5 flex-none text-warning" />
            <span className="flex-none text-warning">{headline}</span>
            <Tooltip content={detail}>
                <span className="min-w-0 truncate">{detail}</span>
            </Tooltip>
            <Tooltip content={t('terminal.usageGuard.hide')}>
                <Button
                    aria-label={t('terminal.usageGuard.hide')}
                    className="ml-auto size-5 shrink-0 rounded-md text-muted enabled:hover:text-foreground"
                    size="icon"
                    variant="ghost"
                    onClick={() => hideUsageGuardForADay(provider, Date.now())}
                >
                    <X aria-hidden className="size-3" />
                </Button>
            </Tooltip>
        </div>
    );
}
