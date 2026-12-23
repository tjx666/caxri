import type { AgentProvider, UsageLimit } from '@caxri/protocol';
import {
    formatUsd,
    formatWeeklyDailyTargetPercent,
    formatWeeklyLimitPercent,
    weeklyLimitDailyTargetPercent,
} from '@caxri/protocol';

import { Button } from '@/components/ui/button';
import { usePolledQuery } from '@/hooks/use-polled-query';

import { useTranslation } from '../../i18n';
import { LOCAL_TIME_ZONE } from '../usage/usage-custom-range';
import { useUsageFilterStore } from '../usage/usage-filter-store';
import { dailyCostSeries, dailyWeeklyLimitSeries } from './agent-usage-label';
import { StatusBars } from './status-bars';

/**
 * Matches the Usage page: the report rescans only changed transcripts, and a day's spend moves slowly.
 */
const REFRESH_INTERVAL_MS = 60_000;

/**
 * Bars wide enough that a week of days does not read as a sparkline of samples.
 */
const DAY_BAR_WIDTH = 8;

/**
 * The Agent's trailing 7 local days in the usage hover card, today last. When the conversation has an active weekly
 * quota window, draws each day's share of that limit with a dashed horizontal line at the window's daily average (1/7,
 * ~14.3%), highlighting today in warning when it exceeds that pace. Otherwise charts estimated daily spend across the
 * Usage page's remembered scope. It lives inside the hover card so the report is only requested while the card is open;
 * the TanStack cache makes the next hover instant.
 */
export function AgentDailyCostBars({
    now,
    provider,
    weeklyWindow,
}: {
    now: number;
    provider: AgentProvider;
    weeklyWindow?: UsageLimit['windows'][number];
}) {
    const { t } = useTranslation();
    const scope = useUsageFilterStore((state) => state.scope);
    const {
        data: report,
        isError,
        refetch,
    } = usePolledQuery(
        'usage.report',
        { timeZone: LOCAL_TIME_ZONE, range: '7d', provider, scope },
        { label: 'Usage chip daily cost', intervalMs: REFRESH_INTERVAL_MS, retry: false },
    );
    if (!report) {
        // Reserve the chart's height while loading so the card does not grow under the pointer.
        return isError ? (
            <span className="flex items-center gap-2">
                {t('statusBar.usage.dailyCostUnavailable')}
                <Button
                    size="inline"
                    variant="link"
                    className="text-foreground underline hover:text-muted"
                    onClick={() => {
                        void refetch();
                    }}
                >
                    {t('common.retry')}
                </Button>
            </span>
        ) : (
            <span className="block h-6" />
        );
    }
    if (weeklyWindow) {
        const days = dailyWeeklyLimitSeries({
            weeklyLimitActivity: report.weeklyLimitActivity,
            provider,
            window: weeklyWindow,
            today: report.today,
            now,
        });
        const dailyTarget = weeklyLimitDailyTargetPercent(weeklyWindow.windowMinutes);
        const dailyTargetLabel = formatWeeklyDailyTargetPercent(dailyTarget);
        const todayUsed = days.at(-1)?.usedPercent ?? 0;
        return (
            <StatusBars
                barWidth={DAY_BAR_WIDTH}
                bars={days.map((day, index) => ({
                    key: day.date,
                    label: `${day.date}: ${formatWeeklyLimitPercent(day.usedPercent)}`,
                    tone:
                        index === days.length - 1 && day.usedPercent > dailyTarget
                            ? 'warning'
                            : undefined,
                    value: day.usedPercent,
                }))}
                caption={() =>
                    t('statusBar.usage.dailyWeeklyLimitCaption', {
                        today: formatWeeklyLimitPercent(todayUsed),
                        daily: dailyTargetLabel,
                    })
                }
                referenceLine={{
                    label: t('statusBar.usage.dailyWeeklyLimitReference', {
                        daily: dailyTargetLabel,
                    }),
                    value: dailyTarget,
                }}
            />
        );
    }
    const days = dailyCostSeries(report.activity, report.today);
    if (days.every((day) => day.costUsd === 0)) return t('statusBar.usage.dailyCostNone');
    return (
        <StatusBars
            barWidth={DAY_BAR_WIDTH}
            bars={days.map((day) => ({
                key: day.date,
                label: `${day.date}: ${formatUsd(day.costUsd)}`,
                value: day.costUsd,
            }))}
            caption={(max) =>
                t('statusBar.usage.dailyCostCaption', {
                    cost: formatUsd(days.at(-1)?.costUsd ?? 0),
                    max: formatUsd(max),
                })
            }
        />
    );
}
