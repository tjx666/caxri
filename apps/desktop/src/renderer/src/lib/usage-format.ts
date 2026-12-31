import type { LimitPaceShortfall, UsageLimit } from '@caxri/protocol';

import type { Translate } from '../i18n';
import { formatCount, formatTime } from './locale-format';

/**
 * Worded usage formatters (durations, rate-limit window names, reset times) whose unit words follow the interface
 * language. They have no `@caxri/protocol` counterpart. Number-only formatters (`formatTokens`, `formatUsd`,
 * `formatPercent`) stay in the protocol: their `k`/`M`/`B` and `$` suffixes read the same in every supported language.
 */

/**
 * Active time rounded to minutes (`45m`, `3h 20m`, `120h`).
 */
export function localizedDuration(ms: number, t: Translate): string {
    const minutes = Math.round(ms / 60_000);
    if (minutes < 1)
        return ms > 0
            ? t('core.usageFormat.lessThanMinute')
            : t('core.usageFormat.minutes', { minutes: 0 });
    if (minutes < 60) return t('core.usageFormat.minutes', { minutes });
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours < 100)
        return rest > 0
            ? t('core.usageFormat.hoursMinutes', { hours, minutes: rest })
            : t('core.usageFormat.hours', { hours });
    // Grouped in the app locale, like every other count on the usage surfaces.
    return t('core.usageFormat.hours', { hours: formatCount(hours, t.locale) });
}

/**
 * A provider rate-limit window's name (`Weekly`, `5-hour`).
 */
export function localizedLimitWindowName(minutes: number, t: Translate): string {
    if (minutes === 10_080) return t('core.usageFormat.window.weekly');
    if (minutes % 1_440 === 0) return t('core.usageFormat.window.days', { count: minutes / 1_440 });
    if (minutes % 60 === 0) return t('core.usageFormat.window.hours', { count: minutes / 60 });
    return t('core.usageFormat.window.minutes', { count: minutes });
}

/**
 * A rate-limit window's compact name for the status bar chip (`5h`, `wk`; `5 小时`, `本周`). The weekly window is a word
 * rather than `7d`, which reads as "7 days until reset" beside a remaining share; Orca's usage chip and the Codex CLI's
 * status line name it the same way.
 */
export function localizedShortLimitWindowName(minutes: number, t: Translate): string {
    if (minutes === 10_080) return t('core.usageFormat.shortWindow.weekly');
    if (minutes % 1_440 === 0)
        return t('core.usageFormat.shortWindow.days', { count: minutes / 1_440 });
    if (minutes % 60 === 0) return t('core.usageFormat.shortWindow.hours', { count: minutes / 60 });
    return t('core.usageFormat.shortWindow.minutes', { count: minutes });
}

type NamedLimitWindow = Pick<UsageLimit['windows'][number], 'group' | 'windowMinutes'>;

/**
 * A rate-limit window's name with the model group it measures, when it measures one (`Gemini Weekly`); see
 * {@link localizedLimitWindowName}.
 */
export function localizedLimitWindowLabel(window: NamedLimitWindow, t: Translate): string {
    const name = localizedLimitWindowName(window.windowMinutes, t);
    return window.group ? `${window.group} ${name}` : name;
}

/**
 * {@link localizedShortLimitWindowName} with the window's model group, when it has one (`Gemini wk`).
 */
export function localizedShortLimitWindowLabel(window: NamedLimitWindow, t: Translate): string {
    const name = localizedShortLimitWindowName(window.windowMinutes, t);
    return window.group ? `${window.group} ${name}` : name;
}

/**
 * A stable key for one window of a provider's limit: its length, and its model group when it has one.
 */
export function limitWindowKey(window: NamedLimitWindow): string {
    return window.group ? `${window.group}:${window.windowMinutes}` : `${window.windowMinutes}`;
}

/**
 * When a rate-limit window resets, relative to `now` (`resets in 3h 20m`, `resets in 4d 2h`).
 */
export function localizedLimitReset(at: number, now: number, t: Translate): string {
    const ms = at - now;
    if (ms <= 0) return t('core.usageFormat.resetsNow');
    const hours = Math.floor(ms / 3_600_000);
    // A weekly or multi-day window reads better in days than as `26h 12m`.
    if (hours >= 24)
        return t('core.usageFormat.resetsInDays', {
            days: Math.floor(hours / 24),
            hours: hours % 24,
        });
    return t('core.usageFormat.resetsIn', { duration: localizedDuration(ms, t) });
}

/**
 * {@link localizedLimitReset} when the window resets in fewer than 60 rounded minutes (`59m` down to `<1m`), matching
 * {@link localizedDuration}'s minute rounding so the chip never shows `resets in 1h` and stays synchronized with
 * `agentUsageClockSignature`. Undefined once an hour or more remains, when already reset, or when `at` is absent.
 */
export function localizedImminentLimitReset(
    at: number | undefined,
    now: number,
    t: Translate,
): string | undefined {
    if (at === undefined) return undefined;
    const ms = at - now;
    if (ms <= 0 || Math.round(ms / 60_000) >= 60) return undefined;
    return localizedLimitReset(at, now, t);
}

/**
 * When a banked reset expires, relative to `now` (`expires in 11h 20m`, `expires in 3d 4h`).
 */
export function localizedResetCreditExpiry(at: number, now: number, t: Translate): string {
    const ms = at - now;
    if (ms <= 0) return t('core.usageFormat.expiresNow');
    const hours = Math.floor(ms / 3_600_000);
    if (hours >= 24)
        return t('core.usageFormat.expiresInDays', {
            days: Math.floor(hours / 24),
            hours: hours % 24,
        });
    return t('core.usageFormat.expiresIn', { duration: localizedDuration(ms, t) });
}

const DAY_MS = 24 * 3_600_000;

/**
 * A multi-day or sub-day span for pace projections (`2d 22h`, `2d`, `2h 30m`, `45m`). Rounds to whole hours once it
 * reaches a day so multi-day projections never imply minute precision.
 */
export function localizedPaceSpan(ms: number, t: Translate): string {
    if (ms < DAY_MS) return localizedDuration(ms, t);
    const totalHours = Math.round(ms / 3_600_000);
    const days = Math.floor(totalHours / 24);
    const hours = totalHours % 24;
    if (hours === 0) return t('core.usageFormat.days', { days });
    return t('core.usageFormat.daysHours', { days, hours });
}

/**
 * Quantified exhaustion forecast for a pace shortfall (`runs out in ~2h 30m (3:27 AM), 1d 18h before reset`; `runs out
 * in ~2d 22h, 1d 23h before reset`). Includes the projected clock time only when exhaustion is under 24 hours away,
 * because multi-day linear projections are too coarse for an exact clock time.
 */
export function localizedPaceForecast(shortfall: LimitPaceShortfall, t: Translate): string {
    const early = localizedPaceSpan(shortfall.earlyByMs, t);
    if (shortfall.timeToExhaustMs <= 0) return t('core.usageFormat.paceAlreadySpent', { early });
    const duration = localizedPaceSpan(shortfall.timeToExhaustMs, t);
    if (shortfall.timeToExhaustMs < DAY_MS) {
        return t('core.usageFormat.paceRunsOutInAt', {
            duration,
            time: formatTime(shortfall.exhaustsAt, {}, t.locale),
            early,
        });
    }
    return t('core.usageFormat.paceRunsOutIn', { duration, early });
}

/**
 * Full pace shortfall summary pairing how many percentage points ahead of an even pace the window is with its projected
 * exhaustion time (`12pp ahead of pace · runs out in ~2d 22h, 1d 23h before reset`). Drops the ahead clause when
 * rounding yields 0pp so the message never reads `0pp ahead`.
 */
export function localizedPaceSummary(shortfall: LimitPaceShortfall, t: Translate): string {
    const forecast = localizedPaceForecast(shortfall, t);
    if (shortfall.aheadPercent < 1) return forecast;
    const ahead = t('core.usageFormat.paceAhead', { ahead: shortfall.aheadPercent });
    return t('core.usageFormat.paceSummary', { ahead, forecast });
}
