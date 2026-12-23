import type { AgentProvider, WeeklyLimitDay } from '@caxri/protocol';
import { isUsageQuotaGroupForModel, shiftLocalDate } from '@caxri/protocol';

import { LocalClock } from '../local-clock';
import type { UsageRecord } from '../record';
import type { ModelPriceLookup } from '../summary';
import { pricedUsageBuckets } from '../summary';

export const WEEKLY_HISTORY_REPORT_DAYS = 7;
export const WEEKLY_HISTORY_RETENTION_DAYS = 14;
const HOUR_SECONDS = 3_600;
const MAX_SPAN_HOURS = WEEKLY_HISTORY_RETENTION_DAYS * 24;

/**
 * One observed jump in a weekly quota window: `[fromHourSeconds, toHourSeconds, deltaPercent]`.
 */
export type WeeklyLimitDelta = readonly [number, number, number];

export interface HourlyUsageWeight {
    costUsd: number;
    tokens: number;
    hasUnpriced: boolean;
}

export interface UsageRecordContribution {
    provider: AgentProvider;
    record?: UsageRecord;
}

function addRecordWeights(
    weights: Map<number, HourlyUsageWeight>,
    record: UsageRecord,
    priceOf: ModelPriceLookup,
    group: string | undefined,
    minHourSeconds: number,
    maxHourSeconds: number,
): void {
    for (const bucket of pricedUsageBuckets(record, priceOf)) {
        const hourSeconds = Math.floor(bucket.at / 3_600_000) * HOUR_SECONDS;
        if (hourSeconds < minHourSeconds || hourSeconds > maxHourSeconds) continue;
        if (group !== undefined && !isUsageQuotaGroupForModel(group, bucket.model)) continue;
        const current = weights.get(hourSeconds) ?? {
            costUsd: 0,
            tokens: 0,
            hasUnpriced: false,
        };
        current.costUsd += bucket.costUsd;
        current.tokens += bucket.total;
        if (!bucket.isPriced) current.hasUnpriced = true;
        weights.set(hourSeconds, current);
    }
}

/**
 * Aggregates priced cost, tokens, and unpriced presence per UTC hour for one provider (and optional quota group),
 * bounded to `[minHourSeconds, maxHourSeconds]`.
 */
export function buildHourlyGroupWeights(
    contributions: readonly UsageRecordContribution[],
    priceOf: ModelPriceLookup,
    provider: AgentProvider,
    group: string | undefined,
    minHourSeconds: number,
    maxHourSeconds: number,
): Map<number, HourlyUsageWeight> {
    const weights = new Map<number, HourlyUsageWeight>();
    for (const { provider: entryProvider, record } of contributions) {
        if (entryProvider !== provider || !record) continue;
        addRecordWeights(weights, record, priceOf, group, minHourSeconds, maxHourSeconds);
    }
    return weights;
}

function allocateSpan({
    startHour,
    endHour,
    delta,
    hourlyWeights,
    localDate,
    addShare,
}: {
    startHour: number;
    endHour: number;
    delta: number;
    hourlyWeights: ReadonlyMap<number, HourlyUsageWeight>;
    localDate: (hourSeconds: number) => string;
    addShare: (date: string, amount: number) => void;
}): void {
    let totalCost = 0;
    let totalTokens = 0;
    let isAnyUnpriced = false;
    let hourCount = 0;
    for (let hour = startHour; hour <= endHour; hour += HOUR_SECONDS) {
        hourCount += 1;
        const weight = hourlyWeights.get(hour);
        if (!weight) continue;
        totalCost += weight.costUsd;
        totalTokens += weight.tokens;
        if (weight.hasUnpriced) isAnyUnpriced = true;
    }
    const mode = !isAnyUnpriced && totalCost > 0 ? 'cost' : totalTokens > 0 ? 'tokens' : 'uniform';
    const totalWeight = mode === 'cost' ? totalCost : mode === 'tokens' ? totalTokens : hourCount;
    if (!(totalWeight > 0)) return;
    for (let hour = startHour; hour <= endHour; hour += HOUR_SECONDS) {
        const weight = hourlyWeights.get(hour);
        const share =
            mode === 'cost'
                ? (weight?.costUsd ?? 0)
                : mode === 'tokens'
                  ? (weight?.tokens ?? 0)
                  : 1;
        if (share > 0) addShare(localDate(hour), (delta * share) / totalWeight);
    }
}

/**
 * Distributes observed weekly-limit deltas across the trailing `days` local calendar dates. Single-day deltas stay on
 * that day directly; cross-day spans split proportionally by hourly `costUsd` (when fully priced), then `tokens`
 * (covering unpriced models such as newly launched tiers), and finally uniformly across hours.
 */
export function allocateDeltasToLocalDays({
    deltas,
    hourlyWeights,
    timeZone,
    today,
    days = WEEKLY_HISTORY_REPORT_DAYS,
}: {
    deltas: readonly WeeklyLimitDelta[];
    hourlyWeights: ReadonlyMap<number, HourlyUsageWeight>;
    timeZone: string;
    today: string;
    days?: number;
}): WeeklyLimitDay[] {
    const clock = new LocalClock(timeZone);
    const firstDate = shiftLocalDate(today, 1 - days);
    const localDate = (hourSeconds: number) => {
        const date = clock.at(hourSeconds * 1_000).date;
        if (date > today) return today;
        return date;
    };
    const byDate = new Map<string, number>();
    const addShare = (date: string, amount: number) => {
        if (amount <= 0 || date < firstDate) return;
        byDate.set(date, (byDate.get(date) ?? 0) + amount);
    };

    for (const [rawStart, rawEnd, delta] of deltas) {
        if (!(delta > 0)) continue;
        const endHour = Math.floor(rawEnd / HOUR_SECONDS) * HOUR_SECONDS;
        const rawStartHour = Math.floor(rawStart / HOUR_SECONDS) * HOUR_SECONDS;
        const startHour = Math.max(
            Math.min(rawStartHour, endHour),
            endHour - MAX_SPAN_HOURS * HOUR_SECONDS,
        );
        const startDate = localDate(startHour);
        const endDate = localDate(endHour);
        if (startDate === endDate) {
            addShare(endDate, delta);
            continue;
        }
        allocateSpan({ startHour, endHour, delta, hourlyWeights, localDate, addShare });
    }

    return byDate
        .entries()
        .map(([date, usedPercent]) => ({ date, usedPercent: Math.round(usedPercent * 100) / 100 }))
        .filter((entry) => entry.usedPercent > 0)
        .toArray()
        .toSorted((a, b) => a.date.localeCompare(b.date));
}
