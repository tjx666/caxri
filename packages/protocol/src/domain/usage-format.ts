/**
 * Compact usage figures shared by every surface that shows Agent usage (the Usage page, and any future status line or
 * CLI readout), so the same number never renders two ways.
 */
import { compactCountParts, formatCompactCount } from './line-count-format.js';
import type { AgentUsageReadout, UsageCredits, UsageLimit } from './usage-contract.js';

/**
 * Estimated cost in US dollars: cents below $1,000, whole dollars below $100k, then thousands.
 */
export function formatUsd(value: number): string {
    if (value <= 0) return '$0';
    if (value < 0.005) return '<$0.01';
    if (value < 999.995) return `$${value.toFixed(2)}`;
    if (value < 99_999.5) return `$${groupThousands(Math.round(value))}`;
    return `$${groupThousands(Math.round(value / 1_000))}k`;
}

/**
 * What is left of an account's credits: money in its currency (`$12.40`, `12.40 EUR`) for Claude Code's extra usage, a
 * whole count (`1,250`) for Codex's own credits. Undefined when the provider names no balance.
 */
export function formatCreditsBalance(credits: UsageCredits): string | undefined {
    const { balance, currency } = credits;
    if (balance === undefined) return undefined;
    if (currency === 'USD') return formatUsd(balance);
    if (currency) return `${balance.toFixed(2)} ${currency}`;
    return groupThousands(Math.floor(balance));
}

/**
 * `12,345`. Hand-rolled like {@link formatCompactCount}: Hermes on Android does not implement locale-aware grouping.
 */
function groupThousands(value: number): string {
    return String(value).replaceAll(/\B(?=(\d{3})+(?!\d))/g, ',');
}

const TOKEN_SUFFIXES = ['k', 'M', 'B'] as const;

/**
 * Token count with a `k`/`M`/`B` suffix and at most one decimal (`1.2M`, `340k`).
 */
export function formatTokens(value: number): string {
    return formatCompactCount(Math.round(value), TOKEN_SUFFIXES);
}

/**
 * {@link formatTokens} split into the scaled figure and its suffix, for a surface that animates the figure.
 */
export function tokenCountParts(value: number): { value: number; suffix: string } {
    return compactCountParts(Math.round(value), TOKEN_SUFFIXES);
}

/**
 * A 0 to 1 ratio as a percentage with one decimal below 10%.
 */
export function formatPercent(ratio: number): string {
    if (!Number.isFinite(ratio) || ratio <= 0) return '0%';
    if (ratio < 0.001) return '<0.1%';
    return `${(ratio * 100).toFixed(ratio < 0.1 ? 1 : 0)}%`;
}

const DAY_MS = 86_400_000;

/**
 * Calendar arithmetic on the `YYYY-MM-DD` local dates usage reports use. Anchored at UTC midnight, so adding days never
 * crosses a daylight-saving boundary whatever zone the date was computed in.
 */
export function shiftLocalDate(date: string, days: number): string {
    return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Day of the week of a local date, 0 being Sunday.
 */
export function localDateWeekday(date: string): number {
    return new Date(Date.parse(`${date}T00:00:00Z`)).getUTCDay();
}

type UsageLimitWindow = UsageLimit['windows'][number];

/**
 * The product each provider sells its subscription plans under, so a bare `max` or `plus` reads as the plan the user
 * bought. Codex runs on a ChatGPT plan.
 */
const PLAN_BRANDS: Partial<Record<UsageLimit['provider'], string>> = {
    claude: 'Claude',
    codex: 'ChatGPT',
};

/**
 * The subscription plan as its vendor names it (`Claude Max 20x`, `Claude Pro`, `ChatGPT Plus`), so every surface names
 * one plan the same way. Claude Code reports Max 5x and Max 20x both as `max`; the rate-limit tier
 * (`default_claude_max_5x`) supplies the multiplier. Undefined when the provider names no plan.
 */
export function formatPlanName(
    provider: UsageLimit['provider'],
    planType: string | undefined,
    rateLimitTier?: string,
): string | undefined {
    if (!planType) return undefined;
    const words = planType
        .split(/[_\s-]+/u)
        .filter(Boolean)
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1));
    const multiplier =
        provider === 'claude' && planType === 'max'
            ? /_max_(\d+x)$/u.exec(rateLimitTier ?? '')?.[1]
            : undefined;
    if (multiplier) words.push(multiplier);
    const brand = PLAN_BRANDS[provider];
    return [...(brand ? [brand] : []), ...words].join(' ');
}

/**
 * Rate-limit windows that have not reset since the provider reported them, shortest first. A window whose reset time
 * has passed reports usage that no longer applies, so it is dropped rather than shown stale.
 */
export function currentLimitWindows(
    limit: UsageLimit | null | undefined,
    now: number,
): UsageLimitWindow[] {
    if (!limit) return [];
    // `filter` already copies, and the phone's Hermes runtime lacks ES2023 `toSorted`, so the copy sorts in place.
    return (
        limit.windows
            .filter((window) => window.resetsAt === undefined || window.resetsAt > now)
            // eslint-disable-next-line unicorn/no-array-sort -- Sorts the fresh copy `filter` returned; see above.
            .sort((a, b) => a.windowMinutes - b.windowMinutes)
    );
}

/**
 * Orders rate-limit windows for multi-row displays (hover card, Usage pages): when a provider splits quota into model
 * groups (such as Antigravity's `Gemini` and `Claude & GPT`), windows stay clustered by group in first-seen group order
 * with longer windows first (Weekly above 5-hour) so each pool reads as one block. Ungrouped providers keep their input
 * order.
 */
export function orderLimitWindowsForDisplay<
    T extends Pick<UsageLimitWindow, 'group' | 'windowMinutes'>,
>(windows: readonly T[]): T[] {
    if (windows.every((window) => !window.group)) return [...windows];
    const groups: Array<{ items: T[] }> = [];
    const byGroup = new Map<string | undefined, T[]>();
    for (const window of windows) {
        let bucket = byGroup.get(window.group);
        if (!bucket) {
            bucket = [];
            byGroup.set(window.group, bucket);
            groups.push({ items: bucket });
        }
        bucket.push(window);
    }
    const ordered: T[] = [];
    for (const { items } of groups) {
        // Hermes on Android lacks ES2023 `toSorted`, so sort a fresh copy in place.
        // eslint-disable-next-line unicorn/no-array-sort -- Sorts the per-group bucket allocated above.
        ordered.push(...items.sort((a, b) => b.windowMinutes - a.windowMinutes));
    }
    return ordered;
}

/**
 * Share of a rate-limit window still available, whole percent. Every surface states what is left rather than what is
 * used, the way the Agent CLIs' own `/status` reads, since what is left is the figure a user plans the next turn by.
 */
export function remainingLimitPercent(usedPercent: number): number {
    return Math.round(Math.min(100, Math.max(0, 100 - usedPercent)));
}

/**
 * The share of a window that must have elapsed before {@link limitPaceShortfall} projects anything, as a fraction.
 * Extrapolating from the first hours of a 7-day window mistakes one long task (14% used after 12 hours) for a trend, so
 * the reminder waits until a tenth of the window, about 17 hours of a week, has passed.
 */
const LIMIT_PACE_MIN_ELAPSED = 0.1;

/**
 * Projection for a multi-day rate-limit window whose average consumption rate so far would exhaust it before reset.
 */
export interface LimitPaceShortfall {
    window: UsageLimitWindow & { resetsAt: number };
    /**
     * Share of the window (whole percent) an even pace would still have left at `now`.
     */
    evenPacePercent: number;
    /**
     * Whole percentage points spent ahead of an even pace (`usedPercent - elapsed * 100`).
     */
    aheadPercent: number;
    /**
     * Projected milliseconds from `now` until the window hits 100% at its average burn rate so far; `0` when already
     * exhausted.
     */
    timeToExhaustMs: number;
    /**
     * Projected Unix timestamp (ms) when the window runs out at its average burn rate so far.
     */
    exhaustsAt: number;
    /**
     * Milliseconds before `window.resetsAt` that the window is projected to run out.
     */
    earlyByMs: number;
}

/**
 * Share (whole percent, 0..100) an even pace would still have left at `now` for an active multi-day window, or
 * `undefined` for shorter windows (such as 5-hour), windows without a reset timestamp, or windows that already reset.
 * Used to position the even-pace marker on remaining-percent progress bars even while the window is on or behind pace.
 */
export function windowEvenPacePercent(
    window: Pick<UsageLimitWindow, 'resetsAt' | 'windowMinutes'>,
    now: number,
): number | undefined {
    if (window.windowMinutes < 1_440 || window.resetsAt === undefined || window.resetsAt <= now)
        return undefined;
    const remainingTime = Math.min(
        1,
        Math.max(0, (window.resetsAt - now) / (window.windowMinutes * 60_000)),
    );
    return Math.round(remainingTime * 100);
}

/**
 * Pace projection for a single multi-day window (`windowMinutes >= 1_440`), or `undefined` when it has not passed
 * {@link LIMIT_PACE_MIN_ELAPSED}, lacks a future `resetsAt`, or is on course to last until reset.
 */
export function windowPaceShortfall(
    window: UsageLimitWindow,
    now: number,
): LimitPaceShortfall | undefined {
    if (window.windowMinutes < 1_440 || window.resetsAt === undefined || window.resetsAt <= now)
        return undefined;
    const windowMs = window.windowMinutes * 60_000;
    const remainingMs = Math.min(windowMs, Math.max(0, window.resetsAt - now));
    const remainingTime = remainingMs / windowMs;
    const elapsed = 1 - remainingTime;
    if (elapsed < LIMIT_PACE_MIN_ELAPSED) return undefined;
    const projectedPercent = window.usedPercent / elapsed;
    if (projectedPercent <= 100) return undefined;
    const elapsedMs = windowMs - remainingMs;
    const remainingPercent = Math.max(0, 100 - window.usedPercent);
    const timeToExhaustMs =
        remainingPercent <= 0
            ? 0
            : Math.max(0, Math.round((remainingPercent / window.usedPercent) * elapsedMs));
    const exhaustsAt = now + timeToExhaustMs;
    const earlyByMs = Math.max(0, window.resetsAt - exhaustsAt);
    return {
        window: { ...window, resetsAt: window.resetsAt },
        evenPacePercent: Math.round(remainingTime * 100),
        aheadPercent: Math.max(0, Math.round(window.usedPercent - elapsed * 100)),
        timeToExhaustMs,
        exhaustsAt,
        earlyByMs,
    };
}

/**
 * A multi-day plan window (Claude Code's, Codex's, and Antigravity's weekly limits) that, at the rate it has been used
 * so far, reaches 100% before it resets: `usedPercent / elapsedFraction > 100`. A window with 60% used and 5 of 7 days
 * left has spent 60% in 2 days and projects 210%, so it runs out; one with 14% used after 12 hours is merely in a busy
 * first stretch. Windows are ignored until {@link LIMIT_PACE_MIN_ELAPSED} of them has elapsed. Shorter windows reset
 * within the working day and never need pacing. Reports the window projected to overshoot most, or `undefined` while
 * every window is on course or no window states its reset time.
 */
export function limitPaceShortfall(
    limit: UsageLimit | null | undefined,
    now: number,
): LimitPaceShortfall | undefined {
    let worst: LimitPaceShortfall | undefined;
    let worstProjection = 100;
    for (const window of currentLimitWindows(limit, now)) {
        const shortfall = windowPaceShortfall(window, now);
        if (!shortfall) continue;
        const windowMs = window.windowMinutes * 60_000;
        const elapsed = 1 - Math.min(1, Math.max(0, (shortfall.window.resetsAt - now) / windowMs));
        const projectedPercent = window.usedPercent / elapsed;
        if (projectedPercent <= worstProjection) continue;
        worstProjection = projectedPercent;
        worst = shortfall;
    }
    return worst;
}

/**
 * The share used at which a plan window reads in the warning tone (bar, status bar chip, phone limit row), whether or
 * not its pace reminder was dismissed.
 */
export const LIMIT_WARNING_PERCENT = 90;

/**
 * Whether the user dismissed the provider's pace reminder today: the Server keeps when it was dismissed
 * (`UsageLimit.paceDismissedAt`, set by `usage.dismissNotice` from any Client), and each device compares it with its
 * own local midnight, so the reminder comes back on the next local day and two devices in different time zones each
 * judge "today" by their own clock.
 */
export function isPlanPaceDismissed(
    limit: Pick<UsageLimit, 'paceDismissedAt'> | null | undefined,
    now: number,
): boolean {
    const dismissedAt = limit?.paceDismissedAt;
    if (dismissedAt === undefined) return false;
    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    return dismissedAt >= midnight.getTime();
}

/**
 * How the conversation's estimated cost reads: undefined while every model is unpriced (`$0.00` would read as free),
 * and the priced figure (`$3.40`) once at least one model has a price. Partial coverage is stated in surrounding detail
 * surfaces (the status bar hover card, the Usage page, and the phone's Session usage sheet) instead of prefixing `≥` on
 * the compact figure.
 */
export function agentUsageCostLabel(
    readout: Pick<AgentUsageReadout, 'costUsd' | 'models' | 'unpricedModels'>,
): string | undefined {
    if (readout.unpricedModels.length >= readout.models.length) return undefined;
    return formatUsd(readout.costUsd);
}

/**
 * How close to its expiry the soonest banked reset starts to warn: a credit unspent by then is lost.
 */
const RESET_CREDIT_EXPIRY_WARNING_MS = 24 * 3_600_000;

/**
 * The banked resets still worth showing at `now`: none when no credit is held, and none once the soonest expiry has
 * passed, because the count then still includes a credit that no longer works until the next reading replaces it.
 */
export function currentResetCredits(
    limit: UsageLimit | null | undefined,
    now: number,
): { availableCount: number; nextExpiresAt?: number } | undefined {
    const credits = limit?.resetCredits;
    if (!credits || credits.availableCount <= 0) return undefined;
    if (credits.nextExpiresAt !== undefined && credits.nextExpiresAt <= now) return undefined;
    return credits;
}

/**
 * A banked reset may be spent only while a plan window has this share or less left, so a credit is not burned on a
 * window with plenty of room (Synara's rule for Codex resets; Codex's backend answers `nothingToReset` itself when no
 * window qualifies).
 */
const RESET_CREDIT_MAX_REMAINING_PERCENT = 10;

/**
 * Whether spending a banked reset makes sense now: a credit is held and some current plan window has
 * {@link RESET_CREDIT_MAX_REMAINING_PERCENT} or less left. The Client enables its action from this and the Server
 * rechecks it on a fresh reading before spending.
 */
export function isResetCreditRedeemable(
    limit: UsageLimit | null | undefined,
    now: number,
): boolean {
    if (limit?.provider !== 'codex' || !currentResetCredits(limit, now)) return false;
    return currentLimitWindows(limit, now).some(
        (window) => remainingLimitPercent(window.usedPercent) <= RESET_CREDIT_MAX_REMAINING_PERCENT,
    );
}

/**
 * Whether the soonest banked reset expires within {@link RESET_CREDIT_EXPIRY_WARNING_MS}.
 */
export function isResetCreditExpiringSoon(
    limit: UsageLimit | null | undefined,
    now: number,
): boolean {
    const credits = currentResetCredits(limit, now);
    return (
        credits?.nextExpiresAt !== undefined &&
        credits.nextExpiresAt - now <= RESET_CREDIT_EXPIRY_WARNING_MS
    );
}
