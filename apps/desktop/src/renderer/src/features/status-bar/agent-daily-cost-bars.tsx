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
import {
    dailyCostSeries,
    dailyWeeklyLimitSeries,
    formatWeeklyTodayPercent,
} from './agent-usage-label';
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
            // Reserve both height and approximate width with quiet static stubs so first hover does not pop sideways.
            <span
                aria-hidden="true"
                className="inline-flex h-6 min-w-44 items-end gap-1.5"
                data-chart-loading=""
            >
                <span className="flex flex-none items-end gap-0.5">
                    {Array.from({ length: 7 }, (_, index) => (
                        <span
                            key={index}
                            className="w-2 rounded-sm bg-elevated"
                            style={{ height: 4 + (index % 3) * 4 }}
                        />
                    ))}
                </span>
            </span>
        );
    }
    if (weeklyWindow) {
        const { days, isEstimated } = dailyWeeklyLimitSeries({
            weeklyLimitActivity: report.weeklyLimitActivity,
            provider,
            window: weeklyWindow,
            today: report.today,
            now,
        });
        const dailyTarget = weeklyLimitDailyTargetPercent(weeklyWindow.windowMinutes);
        const dailyTargetLabel = formatWeeklyDailyTargetPercent(dailyTarget);
        const todayUsed = days.at(-1)?.usedPercent ?? 0;
        const todayLabel = formatWeeklyTodayPercent(todayUsed, dailyTarget);
        const qualifiers = [
            ...(todayUsed > 100 ? [t('statusBar.usage.dailyWeeklyLimitIncludesReset')] : []),
            ...(isEstimated ? [t('statusBar.usage.dailyWeeklyLimitEstimated')] : []),
        ];
        return (
            <StatusBars
                barWidth={DAY_BAR_WIDTH}
                bars={days.map((day, index) => {
                    const isToday = index === days.length - 1;
                    const usedLabel = isToday
                        ? todayLabel
                        : formatWeeklyLimitPercent(day.usedPercent);
                    return {
                        key: day.date,
                        label: isToday
                            ? t('statusBar.usage.dailyWeeklyLimitTodayBarLabel', {
                                  used: usedLabel,
                              })
                            : t('statusBar.usage.dailyWeeklyLimitBarLabel', {
                                  date: day.date,
                                  used: usedLabel,
                              }),
                        tone: isToday && day.usedPercent > dailyTarget ? 'warning' : undefined,
                        value: day.usedPercent,
                    };
                })}
                caption={() => {
                    const base = t('statusBar.usage.dailyWeeklyLimitCaption', {
                        today: todayLabel,
                        daily: dailyTargetLabel,
                    });
                    return qualifiers.length > 0
                        ? t('statusBar.usage.dailyWeeklyLimitCaptionWithNotes', {
                              caption: base,
                              notes: qualifiers.join(t('statusBar.usage.listSeparator')),
                          })
                        : base;
                }}
                captionPlacement="below"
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
            bars={days.map((day, index) => ({
                key: day.date,
                label:
                    index === days.length - 1
                        ? t('statusBar.usage.dailyCostTodayBarLabel', {
                              cost: formatUsd(day.costUsd),
                          })
                        : t('statusBar.usage.dailyCostBarLabel', {
                              date: day.date,
                              cost: formatUsd(day.costUsd),
                          }),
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
