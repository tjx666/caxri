import { describe, expect, it } from 'vitest';

import {
    buildDualSeriesGeometry,
    buildLineSeriesGeometry,
    computeRttStats,
    formatBytes,
    formatDurationShort,
    formatLatency,
    formatMbps,
    formatRate,
} from '../chart-geometry';

describe('chart-geometry', () => {
    it('returns safe geometry without NaN for empty, single, and timeout-gapped series', () => {
        const empty = buildLineSeriesGeometry([], 300, 140);
        expect(empty.linePath).toBe('');
        expect(empty.areaPath).toBe('');
        expect(empty.points).toEqual([]);

        const single = buildLineSeriesGeometry([80], 300, 140);
        expect(single.points).toHaveLength(1);
        expect(single.points[0]?.x).toBeCloseTo(150, 0);
        expect(single.linePath).toBe('');

        const gapped = buildLineSeriesGeometry([40, 60, null, 80, 100], 300, 140);
        expect(gapped.points).toHaveLength(5);
        expect(gapped.points[2]?.isTimeout).toBe(true);
        // Split into two separate M...L subpaths across the timeout gap.
        expect(gapped.linePath.match(/M /gu)).toHaveLength(2);
        expect(gapped.linePath).not.toContain('NaN');
        expect(gapped.areaPath).not.toContain('NaN');
    });

    it('shares one Y scale across dual throughput series', () => {
        const dual = buildDualSeriesGeometry([1_000, 10_000], [500, 2_000], 300, 140);
        expect(dual.maxY).toBe(11_500);
        expect(dual.primaryLinePath).toContain('M ');
        expect(dual.secondaryLinePath).toContain('M ');
        expect(dual.primaryAreaPath).not.toContain('NaN');
    });

    it('computes RTT summary statistics and loss ratio safely', () => {
        expect(computeRttStats([])).toEqual({
            currentMs: null,
            minMs: null,
            medianMs: null,
            p95Ms: null,
            maxMs: null,
            jitterMs: null,
            lossRatio: 0,
            validCount: 0,
            totalCount: 0,
        });

        const stats = computeRttStats([
            { rttMs: 40 },
            { rttMs: 60 },
            { rttMs: null },
            { rttMs: 100 },
            { rttMs: 80 },
        ]);
        expect(stats.totalCount).toBe(5);
        expect(stats.validCount).toBe(4);
        expect(stats.lossRatio).toBeCloseTo(0.2);
        expect(stats.minMs).toBe(40);
        expect(stats.maxMs).toBe(100);
        expect(stats.medianMs).toBe(70);
        expect(stats.p95Ms).toBe(100);
        expect(stats.jitterMs).toBe(27);
        expect(stats.currentMs).toBe(80);
    });

    it('formats bytes, rates, Mbps, latency, and duration consistently', () => {
        expect(formatBytes(0)).toBe('0 B');
        expect(formatBytes(512)).toBe('512 B');
        expect(formatBytes(1_536)).toBe('1.5 KB');
        expect(formatBytes(2_621_440)).toBe('2.5 MB');
        expect(formatRate(17_920)).toBe('18 KB/s');
        expect(formatRate(1_536)).toBe('1.5 KB/s');
        expect(formatMbps(125_000)).toBe('1.0 Mbps');
        expect(formatMbps(12_500)).toBe('0.10 Mbps');
        expect(formatLatency(null)).toBe('--');
        expect(formatLatency(42.4)).toBe('42 ms');
        expect(formatDurationShort(14_000)).toBe('14s');
        expect(formatDurationShort(192_000)).toBe('3m 12s');
        expect(formatDurationShort(7_500_000)).toBe('2h 05m');
    });
});
