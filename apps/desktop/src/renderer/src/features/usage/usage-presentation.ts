import type {
    AgentUsageGuardSettings,
    UsageCacheTtl,
    UsageLimit,
    UsageModelUnitPrice,
    UsageReport,
    UsageSessionRow,
} from '@caxri/protocol';
import {
    formatPercent,
    LIMIT_WARNING_PERCENT,
    remainingLimitPercent,
    usageGuardThresholdForWindow,
    windowEvenPacePercent,
    windowPaceShortfall,
} from '@caxri/protocol';

import type { Translate } from '../../i18n';
import { formatCount } from '../../lib/locale-format';
import {
    localizedDuration,
    localizedLimitWindowLabel,
    localizedPaceSummary,
} from '../../lib/usage-format';
import { sessionTitleForDisplay } from '../session/session-title';
import {
    customWindowThresholdPercent,
    usageWindowGuardScope,
    windowCapMarkerPercent,
} from './usage-guard/usage-guard-values';
import { limitWindowState } from './usage-metrics';

/**
 * Presentation rules shared by the Usage page's cards: bar tones and bases, tile detail facts, and the text twins of
 * muted rows. Kept apart from `usage-metrics.ts`, which owns the report's derived figures and wording.
 */
/**
 * The fill role of a plan-limit bar. A limit bar is a quantity (`--chart`), not the screen's focus (`--accent`), and it
 * turns `--warning` at `LIMIT_WARNING_PERCENT` or at the user's configured `thresholdPercent`, close enough to the cap
 * that the next long turn may hit it.
 */
export function limitBarTone(
    usedPercent: number,
    thresholdPercent?: number | null,
): 'chart' | 'warning' {
    if (usedPercent >= LIMIT_WARNING_PERCENT) return 'warning';
    if (thresholdPercent != null && usedPercent >= thresholdPercent) return 'warning';
    return 'chart';
}

/**
 * Presentation fields shared by the Usage page and single-Session Usage quota rows: label, remaining percentage,
 * reset/cap captions, optional guard marker, optional even-pace marker, and optional ahead-of-pace summary.
 */
export function describeLimitWindowDisplay({
    generatedAt,
    provider,
    t,
    usageGuard,
    window,
}: {
    generatedAt: number;
    provider: UsageLimit['provider'];
    t: Translate;
    usageGuard: AgentUsageGuardSettings;
    window: UsageLimit['windows'][number];
}): {
    barVariant: 'meter' | 'meterWarning';
    customThreshold: number | undefined;
    evenPace: { evenPercent: number } | undefined;
    isReset: boolean;
    marker: { percent: number } | undefined;
    name: string;
    paceSummary: string | undefined;
    remaining: number;
    resetLabel: string | undefined;
} {
    const name = localizedLimitWindowLabel(window, t);
    const state = limitWindowState(window, generatedAt, t);
    const isReset = state.kind === 'reset';
    const scope = usageWindowGuardScope(window);
    const threshold = scope ? usageGuardThresholdForWindow(usageGuard, scope) : null;
    const customThreshold = scope
        ? customWindowThresholdPercent(provider, scope, usageGuard)
        : undefined;
    const markerPercent = scope ? windowCapMarkerPercent(provider, scope, usageGuard) : undefined;
    const evenPacePercent = isReset ? undefined : windowEvenPacePercent(window, generatedAt);
    const shortfall = isReset ? undefined : windowPaceShortfall(window, generatedAt);
    return {
        barVariant:
            limitBarTone(window.usedPercent, threshold) === 'warning' ? 'meterWarning' : 'meter',
        customThreshold,
        evenPace: evenPacePercent === undefined ? undefined : { evenPercent: evenPacePercent },
        isReset,
        marker: markerPercent === undefined ? undefined : { percent: markerPercent },
        name,
        paceSummary: shortfall ? localizedPaceSummary(shortfall, t) : undefined,
        remaining: remainingLimitPercent(window.usedPercent),
        resetLabel: state.kind === 'reset' ? undefined : state.resetLabel,
    };
}

/**
 * What the Agents and Projects share bars are drawn from. Cost is the page's headline figure, so it wins whenever every
 * model in the range has a price; with any unpriced usage a cost share would draw an unpriced row as a zero-width bar
 * beside real tokens, so the bars fall back to tokens, which every row has.
 */
export type UsageShareBasis = 'cost' | 'tokens';

export function usageShareBasis(
    report: Pick<UsageReport, 'coverage'> & { totals: Pick<UsageReport['totals'], 'costUsd'> },
): UsageShareBasis {
    return report.totals.costUsd > 0 && report.coverage.unpricedModels.length === 0
        ? 'cost'
        : 'tokens';
}

/**
 * One row's share of the card total on the chosen basis, 0 when the total is empty.
 */
export function usageShare(
    row: { costUsd: number; tokens: number },
    total: { costUsd: number; tokens: number },
    basis: UsageShareBasis,
): number {
    const part = basis === 'cost' ? row.costUsd : row.tokens;
    const whole = basis === 'cost' ? total.costUsd : total.tokens;
    return whole > 0 ? part / whole : 0;
}

/**
 * The caption of a card whose share bars follow {@link usageShareBasis}, so a switch from cost to tokens (when a model
 * in the range has no price) is said rather than silently changing what every bar measures.
 */
export function usageShareCaption(t: Translate, basis: UsageShareBasis): string {
    return t(basis === 'cost' ? 'usage.share.cost' : 'usage.share.tokens');
}

/**
 * A share bar's text twin, `42% of cost`, for its Tooltip and accessible name.
 */
export function usageShareLabel(t: Translate, share: number, basis: UsageShareBasis): string {
    return t(basis === 'cost' ? 'usage.share.percentCost' : 'usage.share.percentTokens', {
        percent: formatPercent(share),
    });
}

/**
 * The Pull requests tile's detail facts, each kept whole on one line by the caller. The line count is left out while no
 * merged pull request changed a line, since `+0 -0 lines` says nothing and wrapped awkwardly beside the opened count.
 */
export function pullRequestTileDetail(
    t: Translate,
    totals: Pick<UsageReport['totals'], 'linesAdded' | 'linesDeleted' | 'pullRequestsCreated'>,
    formatLines: (count: number) => string,
): string[] {
    const opened = t('usage.pullRequests.opened', {
        count: formatCount(totals.pullRequestsCreated, t.locale),
    });
    if (totals.linesAdded === 0 && totals.linesDeleted === 0) return [opened];
    return [
        t('usage.pullRequests.lines', {
            added: formatLines(totals.linesAdded),
            deleted: formatLines(totals.linesDeleted),
        }),
        opened,
    ];
}

/**
 * The text twin of a row's muted color: a removed Project, a deleted Session, or a Session run outside Caxri (titled by
 * its folder, so its title alone does not say so). Undefined for an ordinary row and for the `Outside Caxri` Project
 * row, whose title already names the state.
 */
export function usageRowStatusLabel(
    t: Translate,
    row: {
        isDeleted?: boolean;
        isOutsideCaxri: boolean;
        isRemoved?: boolean;
        kind: 'project' | 'session';
    },
): string | undefined {
    if (row.isRemoved) return t('usage.rowStatus.removed');
    if (row.isDeleted) return t('usage.rowStatus.deleted');
    if (row.isOutsideCaxri && row.kind === 'session') return t('usage.rowStatus.outsideCaxri');
    return undefined;
}

/**
 * The title a Most expensive Sessions row shows. The Server fills a deleted Session's title with an English constant
 * and an unnamed Session's with the stored `Untitled` placeholder; both are translated here, as the PrimarySidebar
 * does. A Session run outside Caxri is titled by its folder, which is the user's own text even when it reads
 * `Untitled`.
 */
export function usageSessionTitle(
    t: Translate,
    row: Pick<UsageSessionRow, 'isDeleted' | 'isOutsideCaxri' | 'title'>,
): string {
    if (row.isOutsideCaxri) return row.title;
    if (row.isDeleted) return t('usage.sessions.deletedTitle');
    return sessionTitleForDisplay(row.title, t);
}

/**
 * Returns the canonical resolved model name when an alias mapping exists, otherwise the raw transcript model name.
 */
export function displayModelName(model: string, resolvedModel?: string): string {
    return resolvedModel ?? model;
}

/**
 * Formats a per-1M-token USD unit price without stripping meaningful sub-cent precision (for example `$0.075`).
 */
export function formatPerMillionUsd(value: number): string {
    if (!Number.isFinite(value) || value < 0) return '—';
    if (value === 0) return '$0';
    if (value < 0.001) return '<$0.001';
    return `$${Number(value.toFixed(4))}`;
}

/**
 * Compact input/output unit price sub-line shown under a model name (`$1.5 / $7.5 /1M`).
 */
export function formatModelUnitPriceCompact(t: Translate, price: UsageModelUnitPrice): string {
    return t('usage.models.unitPriceCompact', {
        input: formatPerMillionUsd(price.inputPerMillionUsd),
        output: formatPerMillionUsd(price.outputPerMillionUsd),
    });
}

/**
 * Full unit price breakdown tooltip including cache read and cache write tiers when known.
 */
export function formatModelUnitPriceTooltip(t: Translate, price: UsageModelUnitPrice): string {
    const parts = [
        t('usage.models.unitPriceInput', { price: formatPerMillionUsd(price.inputPerMillionUsd) }),
        t('usage.models.unitPriceOutput', {
            price: formatPerMillionUsd(price.outputPerMillionUsd),
        }),
    ];
    if (price.cacheReadPerMillionUsd !== undefined)
        parts.push(
            t('usage.models.unitPriceCacheRead', {
                price: formatPerMillionUsd(price.cacheReadPerMillionUsd),
            }),
        );
    if (price.cacheWritePerMillionUsd !== undefined)
        parts.push(
            t('usage.models.unitPriceCacheWrite', {
                price: formatPerMillionUsd(price.cacheWritePerMillionUsd),
            }),
        );
    if (price.cacheWrite1hPerMillionUsd !== undefined)
        parts.push(
            t('usage.models.unitPriceCacheWrite1h', {
                price: formatPerMillionUsd(price.cacheWrite1hPerMillionUsd),
            }),
        );
    return parts.join(' · ');
}

/**
 * Formats a prompt-cache TTL label while distinguishing `estimated` and `unlimited` windows from `exact` records.
 */
export function formatCacheTtl(t: Translate, ttl: UsageCacheTtl): string {
    if (ttl.kind === 'unlimited') return t('usage.session.cacheTtl.unlimited');
    const duration = localizedDuration(ttl.minutes * 60_000, t);
    return ttl.kind === 'estimated'
        ? t('usage.session.cacheTtl.estimated', { duration })
        : duration;
}

/**
 * Tooltip explaining whether a displayed prompt-cache TTL is exact, estimated, or unlimited.
 */
export function formatCacheTtlTooltip(t: Translate, ttl: UsageCacheTtl): string {
    if (ttl.kind === 'unlimited') return t('usage.session.cacheTtl.unlimitedTooltip');
    const duration = localizedDuration(ttl.minutes * 60_000, t);
    return t(
        ttl.kind === 'exact'
            ? 'usage.session.cacheTtl.exactTooltip'
            : 'usage.session.cacheTtl.estimatedTooltip',
        { duration },
    );
}
