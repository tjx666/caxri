interface ChartPoint {
    x: number;
    y: number;
    value: number | null;
    isTimeout: boolean;
}

export interface LineSeriesGeometry {
    linePath: string;
    areaPath: string;
    points: ChartPoint[];
    maxY: number;
    midY: number;
    plotBottom: number;
    plotTop: number;
}

export interface DualSeriesGeometry {
    primaryLinePath: string;
    primaryAreaPath: string;
    secondaryLinePath: string;
    secondaryAreaPath: string;
    maxY: number;
    midY: number;
    plotBottom: number;
    plotTop: number;
}

export interface GeometryOptions {
    paddingTop?: number;
    paddingBottom?: number;
    paddingX?: number;
    minMax?: number;
}

const finiteMax = (values: ReadonlyArray<number | null>, fallback: number): number => {
    let best = 0;
    for (const value of values) {
        if (value !== null && Number.isFinite(value) && value > best) best = value;
    }
    return best > 0 ? best : fallback;
};

const roundCoord = (value: number): number => {
    if (!Number.isFinite(value)) return 0;
    return Math.round(value * 10) / 10;
};

const buildPathsFromPoints = (
    points: readonly ChartPoint[],
    plotBottom: number,
): { linePath: string; areaPath: string } => {
    const lineSegments: string[] = [];
    const areaSegments: string[] = [];
    let currentSegment: ChartPoint[] = [];

    const flush = (): void => {
        if (currentSegment.length === 0) return;
        const first = currentSegment[0];
        const last = currentSegment.at(-1)!;
        if (currentSegment.length >= 2) {
            const line = currentSegment
                .map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x} ${point.y}`)
                .join(' ');
            lineSegments.push(line);
            areaSegments.push(
                `${line} L ${last.x} ${roundCoord(plotBottom)} L ${first.x} ${roundCoord(plotBottom)} Z`,
            );
        }
        currentSegment = [];
    };

    for (const point of points) {
        if (point.isTimeout) flush();
        else currentSegment.push(point);
    }
    flush();

    return {
        linePath: lineSegments.join(' '),
        areaPath: areaSegments.join(' '),
    };
};

const mapPoints = (
    values: ReadonlyArray<number | null>,
    width: number,
    height: number,
    maxY: number,
    options: GeometryOptions,
): { points: ChartPoint[]; plotTop: number; plotBottom: number } => {
    const safeWidth = Math.max(1, Number.isFinite(width) ? width : 1);
    const safeHeight = Math.max(1, Number.isFinite(height) ? height : 1);
    const paddingTop = options.paddingTop ?? 10;
    const paddingBottom = options.paddingBottom ?? 16;
    const paddingX = options.paddingX ?? 4;
    const plotTop = paddingTop;
    const plotBottom = Math.max(plotTop + 1, safeHeight - paddingBottom);
    const plotHeight = plotBottom - plotTop;
    const plotWidth = Math.max(1, safeWidth - paddingX * 2);
    const safeMax = Math.max(1, Number.isFinite(maxY) ? maxY : 1);

    const points: ChartPoint[] = values.map((raw, index) => {
        const x =
            paddingX +
            (values.length <= 1 ? plotWidth / 2 : (index / (values.length - 1)) * plotWidth);
        if (raw === null || !Number.isFinite(raw)) {
            return { x: roundCoord(x), y: roundCoord(plotBottom), value: null, isTimeout: true };
        }
        const clamped = Math.max(0, Math.min(raw, safeMax));
        const ratio = clamped / safeMax;
        const y = plotBottom - ratio * plotHeight;
        return { x: roundCoord(x), y: roundCoord(y), value: raw, isTimeout: false };
    });

    return { points, plotTop, plotBottom };
};

/**
 * Computes responsive SVG line/area geometry for a single series with `null` timeout gaps.
 */
export function buildLineSeriesGeometry(
    values: ReadonlyArray<number | null>,
    width: number,
    height: number,
    options: GeometryOptions = {},
): LineSeriesGeometry {
    const minMax = options.minMax ?? 100;
    const rawMax = finiteMax(values, minMax);
    const maxY = Math.max(minMax, Math.ceil(rawMax * 1.15));
    const { points, plotTop, plotBottom } = mapPoints(values, width, height, maxY, options);
    const { linePath, areaPath } = buildPathsFromPoints(points, plotBottom);
    return { linePath, areaPath, points, maxY, midY: Math.round(maxY / 2), plotBottom, plotTop };
}

/**
 * Computes responsive SVG line/area geometry for two series sharing a single Y scale (Download and Upload).
 */
export function buildDualSeriesGeometry(
    primary: readonly number[],
    secondary: readonly number[],
    width: number,
    height: number,
    options: GeometryOptions = {},
): DualSeriesGeometry {
    const minMax = options.minMax ?? 1_024;
    const rawMax = Math.max(finiteMax(primary, 0), finiteMax(secondary, 0), minMax);
    const maxY = Math.max(minMax, Math.ceil(rawMax * 1.15));
    const primaryMapped = mapPoints(primary, width, height, maxY, options);
    const secondaryMapped = mapPoints(secondary, width, height, maxY, options);
    const primaryPaths = buildPathsFromPoints(primaryMapped.points, primaryMapped.plotBottom);
    const secondaryPaths = buildPathsFromPoints(secondaryMapped.points, secondaryMapped.plotBottom);
    return {
        primaryLinePath: primaryPaths.linePath,
        primaryAreaPath: primaryPaths.areaPath,
        secondaryLinePath: secondaryPaths.linePath,
        secondaryAreaPath: secondaryPaths.areaPath,
        maxY,
        midY: Math.round(maxY / 2),
        plotBottom: primaryMapped.plotBottom,
        plotTop: primaryMapped.plotTop,
    };
}

export interface RttStats {
    currentMs: number | null;
    minMs: number | null;
    medianMs: number | null;
    p95Ms: number | null;
    maxMs: number | null;
    jitterMs: number | null;
    lossRatio: number;
    validCount: number;
    totalCount: number;
}

export function computeRttStats(samples: ReadonlyArray<{ rttMs: number | null }>): RttStats {
    const totalCount = samples.length;
    if (totalCount === 0) {
        return {
            currentMs: null,
            minMs: null,
            medianMs: null,
            p95Ms: null,
            maxMs: null,
            jitterMs: null,
            lossRatio: 0,
            validCount: 0,
            totalCount: 0,
        };
    }
    const valid: number[] = [];
    for (const sample of samples) {
        if (sample.rttMs !== null && Number.isFinite(sample.rttMs)) valid.push(sample.rttMs);
    }
    const validCount = valid.length;
    const lossRatio = (totalCount - validCount) / totalCount;
    if (validCount === 0) {
        return {
            currentMs: null,
            minMs: null,
            medianMs: null,
            p95Ms: null,
            maxMs: null,
            jitterMs: null,
            lossRatio,
            validCount: 0,
            totalCount,
        };
    }
    // eslint-disable-next-line unicorn/no-array-sort -- The mobile Hermes target does not support ES2023 toSorted.
    const sorted = valid.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const medianMs =
        sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
    const p95Index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
    let jitterSum = 0;
    for (let index = 1; index < valid.length; index += 1)
        jitterSum += Math.abs(valid[index] - valid[index - 1]);
    const lastSample = samples.at(-1);
    return {
        currentMs: lastSample?.rttMs ?? valid.at(-1) ?? null,
        minMs: sorted[0],
        medianMs,
        p95Ms: sorted[p95Index],
        maxMs: sorted.at(-1)!,
        jitterMs: valid.length >= 2 ? Math.round(jitterSum / (valid.length - 1)) : 0,
        lossRatio,
        validCount,
        totalCount,
    };
}

export function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    if (bytes < 1_024) return `${Math.round(bytes)} B`;
    if (bytes < 1_048_576) return `${(bytes / 1_024).toFixed(bytes < 10_240 ? 1 : 0)} KB`;
    if (bytes < 1_073_741_824) return `${(bytes / 1_048_576).toFixed(1)} MB`;
    return `${(bytes / 1_073_741_824).toFixed(2)} GB`;
}

export function formatRate(bytesPerSec: number): string {
    if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 B/s';
    return `${formatBytes(bytesPerSec)}/s`;
}

export function formatMbps(bytesPerSec: number): string {
    if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 Mbps';
    const mbps = (bytesPerSec * 8) / 1_000_000;
    if (mbps < 1) return `${mbps.toFixed(2)} Mbps`;
    return `${mbps.toFixed(1)} Mbps`;
}

export function formatLatency(ms: number | null | undefined): string {
    if (ms === null || ms === undefined || !Number.isFinite(ms)) return '--';
    return `${Math.round(Math.max(0, ms))} ms`;
}

export function formatDurationShort(ms: number | null | undefined): string {
    if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '--';
    const totalSeconds = Math.floor(ms / 1_000);
    if (totalSeconds < 60) return `${totalSeconds}s`;
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    if (minutes < 60) return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
    const hours = Math.floor(minutes / 60);
    const remMinutes = minutes % 60;
    if (hours < 24) return `${hours}h ${String(remMinutes).padStart(2, '0')}m`;
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return `${days}d ${remHours}h`;
}
