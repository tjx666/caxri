import type { WorkbenchComposedReadDiagnostic } from '@caxri/protocol';

/**
 * A composed Workbench read at or above this duration is always reported. It is the point where the refresh stops
 * feeling instant: a read is this Mac's `app.bootstrap` plus any SSH Host's re-read, so a quarter second means a
 * `state.changed` burst from a Host is already holding the side bar behind a network round trip.
 */
export const COMPOSED_READ_SLOW_BUDGET_MS = 250;

/**
 * A read at or above this is a stall rather than ordinary slowness, so it is reported every time.
 */
export const COMPOSED_READ_SEVERE_MS = 1_000;

/**
 * Minimum gap between two reports of ordinary slow reads. Production wrote ~13,800 warn records in 17 days, nearly all
 * a steady 260 to 275 ms read of one machine; each already carried the cumulative `slowReadCount`, so the repeats only
 * rotated real incidents out of the log. The counters keep the true volume.
 */
export const COMPOSED_READ_SLOW_REPORT_INTERVAL_MS = 10 * 60_000;

/**
 * Every Nth Host-triggered read is reported even when fast, so the rate of Host `state.changed` amplification stays
 * visible in a log where every read is cheap. Fast local-only reads are never sampled; they are not the question.
 */
export const COMPOSED_READ_SAMPLE_EVERY = 50;

/**
 * What one composed read observed. Durations are milliseconds; `remoteReadMs` is the slowest Host read actually
 * performed (`0` when none ran).
 */
export interface ComposedReadSample {
    connectedHostCount: number;
    /**
     * Connected Hosts that were marked changed when the read began.
     */
    dirtyHostCount: number;
    localBootstrapMs: number;
    remoteReadCount: number;
    remoteReadMs: number;
    totalMs: number;
}

export interface ComposedReadMeterDependencies {
    createDiagnosticId?: () => string;
    now?: () => number;
    reportDiagnostic: (diagnostic: WorkbenchComposedReadDiagnostic) => void;
}

/**
 * Counts this window's composed Workbench reads and reports the first slow one, stalls, a slow one per interval, plus a
 * periodic sample of Host-triggered ones. The record carries only durations and counts: no Project, Session, path, or
 * Host name.
 */
export class ComposedReadMeter {
    private composedReadCount = 0;
    private hostChangeReadCount = 0;
    private slowReadCount = 0;
    private lastSlowReportAt?: number;

    constructor(private readonly dependencies: ComposedReadMeterDependencies) {}

    record(sample: ComposedReadSample): void {
        const trigger = sample.dirtyHostCount > 0 ? 'host-change' : 'local';
        const isSlow = sample.totalMs >= COMPOSED_READ_SLOW_BUDGET_MS;
        this.composedReadCount += 1;
        if (trigger === 'host-change') this.hostChangeReadCount += 1;
        if (isSlow) this.slowReadCount += 1;

        const isSampled =
            trigger === 'host-change' &&
            sample.connectedHostCount > 0 &&
            this.hostChangeReadCount % COMPOSED_READ_SAMPLE_EVERY === 0;
        const now = (this.dependencies.now ?? Date.now)();
        const isSlowReported =
            isSlow &&
            (sample.totalMs >= COMPOSED_READ_SEVERE_MS ||
                this.lastSlowReportAt === undefined ||
                now - this.lastSlowReportAt >= COMPOSED_READ_SLOW_REPORT_INTERVAL_MS);
        if (!isSlowReported && !isSampled) return;
        if (isSlowReported) this.lastSlowReportAt = now;

        const createDiagnosticId =
            this.dependencies.createDiagnosticId ?? (() => crypto.randomUUID());
        this.dependencies.reportDiagnostic({
            kind: 'workbench-composed-read',
            diagnosticId: createDiagnosticId(),
            trigger,
            slow: isSlow,
            totalMs: Math.round(sample.totalMs),
            localBootstrapMs: Math.round(sample.localBootstrapMs),
            remoteReadMs: Math.round(sample.remoteReadMs),
            connectedHostCount: sample.connectedHostCount,
            remoteReadCount: sample.remoteReadCount,
            composedReadCount: this.composedReadCount,
            hostChangeReadCount: this.hostChangeReadCount,
            slowReadCount: this.slowReadCount,
        });
    }
}

/**
 * The window's meter, reporting through the secure Preload bridge.
 */
export const composedReadMeter = new ComposedReadMeter({
    reportDiagnostic: (diagnostic) => globalThis.caxri.reportDiagnostic(diagnostic),
});
