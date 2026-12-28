import type { AgentProvider, UsageLimit, WeeklyLimitActivity } from '@caxri/protocol';
import { isWeeklyLimitWindow, shiftLocalDate } from '@caxri/protocol';

import type { AppStateValue, CaxriDatabase } from '../../db';
import { LocalClock } from '../local-clock';
import type { ModelPriceLookup } from '../summary';
import type { UsageRecordContribution, WeeklyLimitDelta } from './allocate';
import {
    allocateDeltasToLocalDays,
    buildHourlyGroupWeights,
    WEEKLY_HISTORY_REPORT_DAYS,
    WEEKLY_HISTORY_RETENTION_DAYS,
} from './allocate';

type StoredSeries = AppStateValue<'weeklyLimitHistory'>[number];

const HOUR_SECONDS = 3_600;
const SAME_WINDOW_TOLERANCE_MS = 60 * 60_000;
const JITTER_DROP_TOLERANCE_PERCENT = 2;
const RETENTION_SECONDS = WEEKLY_HISTORY_RETENTION_DAYS * 86_400;
const MAX_DELTAS_PER_SERIES = 512;
const MAX_SERIES = 16;

function seriesKey(provider: AgentProvider, group: string | undefined): string {
    return group === undefined ? provider : `${provider}\n${group}`;
}

function floorHourSeconds(epochMs: number): number {
    return Math.floor(Math.max(0, epochMs) / 3_600_000) * HOUR_SECONDS;
}

function pruneSeries(series: StoredSeries, nowMs: number): StoredSeries {
    const cutoffHour = floorHourSeconds(nowMs) - RETENTION_SECONDS;
    const retained = series.deltas.filter(([, toHour]) => toHour >= cutoffHour);
    const trimmed =
        retained.length > MAX_DELTAS_PER_SERIES
            ? retained.slice(retained.length - MAX_DELTAS_PER_SERIES)
            : retained;
    return { ...series, deltas: trimmed };
}

function appendDelta(
    deltas: readonly WeeklyLimitDelta[],
    fromHour: number,
    toHour: number,
    delta: number,
): Array<[number, number, number]> {
    const next: Array<[number, number, number]> = deltas.map(([a, b, c]) => [a, b, c]);
    const clamped = Math.min(100, delta);
    if (!(clamped > 0)) return next;
    const last = next.at(-1);
    if (
        last &&
        fromHour === toHour &&
        last[0] === toHour &&
        last[1] === toHour &&
        last[2] + clamped <= 100
    ) {
        last[2] += clamped;
        return next;
    }
    next.push([fromHour, toHour, clamped]);
    return next.length > MAX_DELTAS_PER_SERIES
        ? next.slice(next.length - MAX_DELTAS_PER_SERIES)
        : next;
}

/**
 * Tracks observed weekly plan-limit consumption deltas per provider (and optional quota group) in `app_state`, so the
 * status bar hover card can render trailing 7-day percentages across restarts without changing SQLite schema.
 */
export class WeeklyLimitHistory {
    private readonly series = new Map<string, StoredSeries>();

    constructor(
        private readonly database: Partial<Pick<CaxriDatabase, 'getAppState' | 'setAppState'>>,
        private readonly now: () => number = Date.now,
    ) {
        for (const item of this.load()) this.series.set(seriesKey(item.provider, item.group), item);
    }

    private load(): StoredSeries[] {
        if (typeof this.database.getAppState !== 'function') return [];
        try {
            const value: unknown = this.database.getAppState('weeklyLimitHistory');
            return Array.isArray(value)
                ? value.filter(
                      (item: unknown): item is StoredSeries =>
                          item !== null &&
                          typeof item === 'object' &&
                          'deltas' in item &&
                          Array.isArray(item.deltas),
                  )
                : [];
        } catch {
            // Corrupt history is dropped cleanly and rebuilds from subsequent readings.
            return [];
        }
    }

    private save(): void {
        if (typeof this.database.setAppState !== 'function') return;
        const nowMs = this.now();
        const items = this.series
            .values()
            .map((item) => pruneSeries(item, nowMs))
            .toArray()
            .toSorted((a, b) => b.observedAt - a.observedAt)
            .slice(0, MAX_SERIES);
        this.series.clear();
        for (const item of items) this.series.set(seriesKey(item.provider, item.group), item);
        this.database.setAppState('weeklyLimitHistory', items);
    }

    private observeWindow(
        provider: AgentProvider,
        observedAt: number,
        window: UsageLimit['windows'][number],
    ): boolean {
        const key = seriesKey(provider, window.group);
        const existing = this.series.get(key);
        const observedHour = floorHourSeconds(observedAt);
        const nextPercent = Math.min(100, Math.max(0, window.usedPercent));

        if (!existing) {
            const deltas: Array<[number, number, number]> = [];
            if (nextPercent > 0) {
                const startMs =
                    window.resetsAt !== undefined
                        ? Math.max(0, window.resetsAt - window.windowMinutes * 60_000)
                        : observedAt;
                deltas.push([
                    Math.min(observedHour, floorHourSeconds(startMs)),
                    observedHour,
                    nextPercent,
                ]);
            }
            this.series.set(key, {
                provider,
                ...(window.group !== undefined && { group: window.group }),
                windowMinutes: Math.max(1, window.windowMinutes),
                observedAt,
                ...(window.resetsAt !== undefined && { resetsAt: window.resetsAt }),
                usedPercent: nextPercent,
                deltas,
            });
            return true;
        }

        if (observedAt <= existing.observedAt) return false;
        const previousHour = floorHourSeconds(existing.observedAt);
        const isBothHaveReset = existing.resetsAt !== undefined && window.resetsAt !== undefined;
        const isSameWindow = isBothHaveReset
            ? Math.abs(window.resetsAt! - existing.resetsAt!) < SAME_WINDOW_TOLERANCE_MS
            : nextPercent >= existing.usedPercent;

        if (isSameWindow) {
            if (nextPercent > existing.usedPercent) {
                const deltas = appendDelta(
                    existing.deltas,
                    Math.min(previousHour, observedHour),
                    observedHour,
                    nextPercent - existing.usedPercent,
                );
                this.series.set(key, {
                    ...existing,
                    windowMinutes: Math.max(1, window.windowMinutes),
                    observedAt,
                    ...(window.resetsAt !== undefined
                        ? { resetsAt: window.resetsAt }
                        : existing.resetsAt !== undefined && { resetsAt: existing.resetsAt }),
                    usedPercent: nextPercent,
                    deltas,
                });
                return true;
            }
            const drop = existing.usedPercent - nextPercent;
            const shouldLower = drop >= JITTER_DROP_TOLERANCE_PERCENT;
            const isAdvancedHour = observedHour > previousHour;
            if (!shouldLower && !isAdvancedHour) return false;
            this.series.set(key, {
                ...existing,
                observedAt,
                ...(window.resetsAt !== undefined && { resetsAt: window.resetsAt }),
                ...(shouldLower && { usedPercent: nextPercent }),
            });
            return true;
        }

        const isNewerWindow = isBothHaveReset
            ? window.resetsAt! >= existing.resetsAt! + SAME_WINDOW_TOLERANCE_MS
            : true;
        let deltas = existing.deltas.map(([a, b, c]): [number, number, number] => [a, b, c]);
        if (isNewerWindow && nextPercent > 0) {
            const startMs =
                window.resetsAt !== undefined
                    ? Math.max(existing.observedAt, window.resetsAt - window.windowMinutes * 60_000)
                    : existing.observedAt;
            deltas = appendDelta(
                deltas,
                Math.min(observedHour, floorHourSeconds(startMs)),
                observedHour,
                nextPercent,
            );
        }
        this.series.set(key, {
            provider,
            ...(window.group !== undefined && { group: window.group }),
            windowMinutes: Math.max(1, window.windowMinutes),
            observedAt,
            ...(window.resetsAt !== undefined && { resetsAt: window.resetsAt }),
            usedPercent: nextPercent,
            deltas,
        });
        return true;
    }

    observe(limit: UsageLimit): void {
        if (!(limit.observedAt > 0)) return;
        let isDirty = false;
        for (const window of limit.windows) {
            if (!isWeeklyLimitWindow(window)) continue;
            if (window.resetsAt !== undefined && window.resetsAt <= limit.observedAt) continue;
            if (this.observeWindow(limit.provider, limit.observedAt, window)) isDirty = true;
        }
        if (isDirty) this.save();
    }

    buildActivity({
        today,
        timeZone,
        provider,
        entries,
        outsideEntries,
        extraExternalEntries,
        priceOf,
    }: {
        today: string;
        timeZone: string;
        provider?: AgentProvider;
        entries: readonly UsageRecordContribution[];
        outsideEntries?: readonly UsageRecordContribution[];
        extraExternalEntries?: () => readonly UsageRecordContribution[];
        priceOf: ModelPriceLookup;
    }): WeeklyLimitActivity[] {
        const items = this.series
            .values()
            .filter((item) => provider === undefined || item.provider === provider)
            .toArray();
        if (items.length === 0) return [];
        const clock = new LocalClock(timeZone);
        const firstDate = shiftLocalDate(today, 1 - WEEKLY_HISTORY_REPORT_DAYS);
        const localDate = (hourSeconds: number) => {
            const date = clock.at(hourSeconds * 1_000).date;
            if (date > today) return today;
            return date;
        };

        let cachedContributions: readonly UsageRecordContribution[] | undefined;
        const getContributions = () => {
            if (cachedContributions) return cachedContributions;
            const external = outsideEntries ?? extraExternalEntries?.() ?? [];
            cachedContributions = [...entries, ...external];
            return cachedContributions;
        };

        return items.map((item) => {
            let minCrossDayHour = Infinity;
            let maxCrossDayHour = -Infinity;
            for (const [start, end] of item.deltas) {
                const endDate = localDate(end);
                if (endDate < firstDate) continue;
                const startDate = localDate(start);
                if (startDate !== endDate) {
                    minCrossDayHour = Math.min(minCrossDayHour, start);
                    maxCrossDayHour = Math.max(maxCrossDayHour, end);
                }
            }
            const hourlyWeights = Number.isFinite(minCrossDayHour)
                ? buildHourlyGroupWeights(
                      getContributions(),
                      priceOf,
                      item.provider,
                      item.group,
                      Math.max(
                          minCrossDayHour,
                          maxCrossDayHour - WEEKLY_HISTORY_RETENTION_DAYS * 24 * HOUR_SECONDS,
                      ),
                      maxCrossDayHour,
                  )
                : new Map();
            return {
                provider: item.provider,
                ...(item.group !== undefined && { group: item.group }),
                windowMinutes: item.windowMinutes,
                observedAt: item.observedAt,
                ...(item.resetsAt !== undefined && { resetsAt: item.resetsAt }),
                usedPercent: item.usedPercent,
                ...(Number.isFinite(minCrossDayHour) && { isEstimated: true }),
                days: allocateDeltasToLocalDays({
                    deltas: item.deltas,
                    hourlyWeights,
                    timeZone,
                    today,
                    days: WEEKLY_HISTORY_REPORT_DAYS,
                }),
            };
        });
    }
}
