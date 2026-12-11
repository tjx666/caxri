import { describe, expect, it } from 'vitest';

import type { ComposedReadSample } from './composed-read-diagnostics';
import {
    COMPOSED_READ_SAMPLE_EVERY,
    COMPOSED_READ_SEVERE_MS,
    COMPOSED_READ_SLOW_BUDGET_MS,
    COMPOSED_READ_SLOW_REPORT_INTERVAL_MS,
    ComposedReadMeter,
} from './composed-read-diagnostics';

function sample(overrides: Partial<ComposedReadSample> = {}): ComposedReadSample {
    return {
        connectedHostCount: 1,
        dirtyHostCount: 1,
        localBootstrapMs: 4,
        remoteReadCount: 1,
        remoteReadMs: 6,
        totalMs: 10,
        ...overrides,
    };
}

function meter() {
    const reported: unknown[] = [];
    const clock = { now: 0 };
    const instance = new ComposedReadMeter({
        createDiagnosticId: () => 'id',
        now: () => clock.now,
        reportDiagnostic: (diagnostic) => reported.push(diagnostic),
    });
    return { clock, instance, reported };
}

describe('ComposedReadMeter', () => {
    it('stays silent for fast reads', () => {
        const { instance, reported } = meter();
        instance.record(sample());
        instance.record(sample({ dirtyHostCount: 0, remoteReadCount: 0, remoteReadMs: 0 }));
        expect(reported).toEqual([]);
    });

    it('reports a slow read with the aggregates so far', () => {
        const { instance, reported } = meter();
        instance.record(sample());
        instance.record(sample({ totalMs: COMPOSED_READ_SLOW_BUDGET_MS + 0.4, remoteReadMs: 300 }));
        expect(reported).toEqual([
            {
                kind: 'workbench-composed-read',
                diagnosticId: 'id',
                trigger: 'host-change',
                slow: true,
                totalMs: 250,
                localBootstrapMs: 4,
                remoteReadMs: 300,
                connectedHostCount: 1,
                remoteReadCount: 1,
                composedReadCount: 2,
                hostChangeReadCount: 2,
                slowReadCount: 1,
            },
        ]);
    });

    it('reports a slow local-only read even with no connected Host', () => {
        const { instance, reported } = meter();
        instance.record(
            sample({
                connectedHostCount: 0,
                dirtyHostCount: 0,
                remoteReadCount: 0,
                remoteReadMs: 0,
                totalMs: 900,
            }),
        );
        expect(reported).toMatchObject([{ trigger: 'local', slow: true, slowReadCount: 1 }]);
    });

    it('samples every Nth Host-triggered read, counting local reads separately', () => {
        const { instance, reported } = meter();
        for (let index = 0; index < COMPOSED_READ_SAMPLE_EVERY - 1; index += 1) {
            instance.record(sample());
            instance.record(sample({ dirtyHostCount: 0 }));
        }
        expect(reported).toEqual([]);
        instance.record(sample());
        expect(reported).toMatchObject([
            {
                trigger: 'host-change',
                slow: false,
                hostChangeReadCount: COMPOSED_READ_SAMPLE_EVERY,
                composedReadCount: COMPOSED_READ_SAMPLE_EVERY * 2 - 1,
                slowReadCount: 0,
            },
        ]);
    });

    it('reports repeated ordinary slow reads once per interval and every stall, keeping the counters', () => {
        const { clock, instance, reported } = meter();
        const slow = sample({ totalMs: 270 });
        instance.record(slow);
        for (let index = 0; index < 20; index += 1) {
            clock.now += 1_000;
            instance.record(slow);
        }
        expect(reported).toHaveLength(1);

        clock.now += COMPOSED_READ_SLOW_REPORT_INTERVAL_MS;
        instance.record(slow);
        expect(reported).toHaveLength(2);
        expect(reported[1]).toMatchObject({ slowReadCount: 22 });

        instance.record(sample({ totalMs: COMPOSED_READ_SEVERE_MS }));
        instance.record(sample({ totalMs: COMPOSED_READ_SEVERE_MS }));
        expect(reported).toHaveLength(4);
    });
});
