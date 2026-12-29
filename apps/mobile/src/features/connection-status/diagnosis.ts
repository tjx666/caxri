import type { MobileConnectionDiagnostics } from '@caxri/protocol';

import type { MobileConnectionStatus } from '../connection/connection-state';
import { manualRetryAction } from '../connection/reconnect-lifecycle';
import type { MobileRelayFailureKind } from '../connection/relay-failure';
import type { MobileConnectionEvent } from '../connection/telemetry';
import type { RttStats } from './chart-geometry';
import type { RelayHealthProbeResult } from './relay-health-probe';
import type { SpeedTestResult } from './speed-test';

type DiagnosisCode =
    | 'bufferbloat'
    | 'direct-healthy'
    | 'high-latency'
    | 'host-offline'
    | 'mac-leg-slow'
    | 'offline'
    | 'phone-leg-slow'
    | 'relay-healthy'
    | 'relay-overloaded'
    | 'relay-unauthorized'
    | 'relay-unreachable'
    | 'slow-throughput'
    | 'unstable-heartbeat';

type DiagnosisSeverity = 'error' | 'ok' | 'warn';

export interface ConnectionDiagnosis {
    severity: DiagnosisSeverity;
    code: DiagnosisCode;
    titleKey: `connectionStatus.diag.${DiagnosisCode}.title`;
    detailKey: `connectionStatus.diag.${DiagnosisCode}.detail`;
    tipKey: `connectionStatus.diag.${DiagnosisCode}.tip`;
    params?: Record<string, number | string>;
}

export interface DiagnoseConnectionInput {
    status: MobileConnectionStatus;
    route: 'direct' | 'relay' | null;
    relayConfigured: boolean;
    relayFailure: MobileRelayFailureKind | null;
    relayHealth: RelayHealthProbeResult | null;
    diagnostics: MobileConnectionDiagnostics | null;
    rttStats: RttStats;
    events: readonly MobileConnectionEvent[];
    reconnectCount: number;
    speedTestResult: SpeedTestResult | null;
}

const makeDiagnosis = (
    code: DiagnosisCode,
    severity: DiagnosisSeverity,
    parameters?: Record<string, number | string>,
): ConnectionDiagnosis => ({
    code,
    severity,
    titleKey: `connectionStatus.diag.${code}.title`,
    detailKey: `connectionStatus.diag.${code}.detail`,
    tipKey: `connectionStatus.diag.${code}.tip`,
    ...(parameters && { params: parameters }),
});

/**
 * Classifies the most likely root cause of instability or slow throughput from live Relay, handshake, heartbeat, and
 * speed-test evidence.
 */
export function diagnoseConnection(input: DiagnoseConnectionInput): ConnectionDiagnosis {
    const isConnected = input.status === 'connected';
    const relayOk = input.relayHealth?.kind === 'ok' ? input.relayHealth : null;
    const heartbeatTimeouts = input.events.filter(
        (event) => event.kind === 'disconnected' && event.reason === 'heartbeat-timeout',
    ).length;

    if (!isConnected) {
        if (input.relayFailure === 'unauthorized')
            return makeDiagnosis('relay-unauthorized', 'error');
        if (input.relayFailure === 'host-offline') return makeDiagnosis('host-offline', 'error');
        if (input.relayConfigured && input.relayHealth?.kind === 'unreachable')
            return makeDiagnosis('relay-unreachable', 'error');
        if (relayOk && input.diagnostics?.relay?.state === 'offline')
            return makeDiagnosis('host-offline', 'error');
        return makeDiagnosis('offline', 'error');
    }

    if (
        relayOk &&
        input.route === 'relay' &&
        ((relayOk.bufferedBytes ?? 0) >=
            Math.min(4_194_304, Math.floor((relayOk.maxBufferedBytes ?? 67_108_864) * 0.5)) ||
            (relayOk.pending ?? 0) >= 10)
    ) {
        return makeDiagnosis('relay-overloaded', 'warn', {
            connections: relayOk.connections,
            pending: relayOk.pending ?? 0,
        });
    }

    if (
        heartbeatTimeouts >= 2 ||
        input.reconnectCount >= 3 ||
        (input.rttStats.totalCount >= 5 && input.rttStats.lossRatio >= 0.15)
    ) {
        return makeDiagnosis('unstable-heartbeat', 'warn', {
            reconnects: input.reconnectCount,
            lossPercent: Math.round(input.rttStats.lossRatio * 100),
        });
    }

    if (input.route === 'relay') {
        const phoneRtt = relayOk?.rttMs ?? null;
        const macRtt =
            input.diagnostics?.relay?.state === 'online'
                ? (input.diagnostics.relay.pingRttMs ?? null)
                : null;
        if (phoneRtt !== null && phoneRtt >= 200 && (macRtt === null || phoneRtt >= macRtt * 1.5))
            return makeDiagnosis('phone-leg-slow', 'warn', { rttMs: Math.round(phoneRtt) });
        if (macRtt !== null && phoneRtt !== null && macRtt >= 200 && macRtt >= phoneRtt * 1.5)
            return makeDiagnosis('mac-leg-slow', 'warn', { rttMs: Math.round(macRtt) });
    }

    if (input.speedTestResult) {
        const idle = input.speedTestResult.idleMedianRttMs;
        const loaded = Math.max(
            input.speedTestResult.downloadLoadedRttMs ?? 0,
            input.speedTestResult.uploadLoadedRttMs ?? 0,
        );
        if (idle !== null && idle > 0 && loaded >= idle * 2.5 && loaded - idle >= 120) {
            return makeDiagnosis('bufferbloat', 'warn', {
                idleMs: Math.round(idle),
                loadedMs: Math.round(loaded),
            });
        }
        if (
            input.speedTestResult.downloadBytesPerSec < 128 * 1_024 ||
            input.speedTestResult.uploadBytesPerSec < 64 * 1_024
        ) {
            return makeDiagnosis('slow-throughput', 'warn');
        }
    }

    if (input.rttStats.medianMs !== null && input.rttStats.medianMs >= 350) {
        return makeDiagnosis('high-latency', 'warn', {
            rttMs: Math.round(input.rttStats.medianMs),
        });
    }

    return makeDiagnosis(input.route === 'direct' ? 'direct-healthy' : 'relay-healthy', 'ok');
}

export type StabilitySegmentKind = 'connected' | 'degraded' | 'empty' | 'offline';

/**
 * Projects connection lifecycle events onto a fixed number of equal time slices across the trailing window.
 */
export function buildStabilitySegments(
    events: readonly MobileConnectionEvent[],
    now: number,
    windowMs = 600_000,
    bucketCount = 30,
): StabilitySegmentKind[] {
    const safeBuckets = Math.max(1, bucketCount);
    const start = now - windowMs;
    const step = windowMs / safeBuckets;
    // eslint-disable-next-line unicorn/no-array-sort -- The mobile Hermes target does not support ES2023 toSorted.
    const sorted = events.slice().sort((a, b) => a.at - b.at);

    let stateBeforeWindow: StabilitySegmentKind = 'empty';
    for (const event of sorted) {
        if (event.at > start) break;
        if (event.kind === 'connected') stateBeforeWindow = 'connected';
        else if (event.kind === 'route-upgrade' || event.kind === 'reconnecting')
            stateBeforeWindow = 'degraded';
        else stateBeforeWindow = 'offline';
    }

    const segments: StabilitySegmentKind[] = [];
    let runningState = stateBeforeWindow;
    let eventIndex = 0;
    while (eventIndex < sorted.length && sorted[eventIndex].at <= start) eventIndex += 1;

    for (let index = 0; index < safeBuckets; index += 1) {
        const bucketEnd = start + (index + 1) * step;
        let isSawFailure = false;
        let isSawReconnect = false;
        let isSawConnected = false;

        while (eventIndex < sorted.length && sorted[eventIndex].at <= bucketEnd) {
            const kind = sorted[eventIndex].kind;
            if (kind === 'connected') {
                isSawConnected = true;
                runningState = 'connected';
            } else if (kind === 'route-upgrade' || kind === 'reconnecting') {
                isSawReconnect = true;
                runningState = 'degraded';
            } else {
                isSawFailure = true;
                runningState = 'offline';
            }
            eventIndex += 1;
        }

        if (isSawFailure) segments.push('offline');
        else if (isSawReconnect) segments.push('degraded');
        else if (isSawConnected) segments.push('connected');
        else segments.push(runningState);
    }
    return segments;
}

const eventReasonKeys = {
    'busy': 'connectionStatus.events.reason.busy',
    'foreground-reconnect': 'connectionStatus.events.reason.foregroundReconnect',
    'forgotten': 'connectionStatus.events.reason.forgotten',
    'heartbeat-timeout': 'connectionStatus.events.reason.heartbeatTimeout',
    'host-offline': 'connectionStatus.events.reason.hostOffline',
    'inbox-overflow': 'connectionStatus.events.reason.inboxOverflow',
    'network-reconnect': 'connectionStatus.events.reason.networkReconnect',
    'probe-failed': 'connectionStatus.events.reason.probeFailed',
    'protocol-error': 'connectionStatus.events.reason.protocolError',
    'ready-timeout': 'connectionStatus.events.reason.readyTimeout',
    'request-failed': 'connectionStatus.events.reason.requestFailed',
    'request-timeout': 'connectionStatus.events.reason.requestTimeout',
    'route-preference': 'connectionStatus.events.reason.routePreference',
    'route-upgrade': 'connectionStatus.events.reason.routeUpgrade',
    'send-failed': 'connectionStatus.events.reason.sendFailed',
    'superseded': 'connectionStatus.events.reason.superseded',
    'unauthorized': 'connectionStatus.events.reason.unauthorized',
    'unmounted': 'connectionStatus.events.reason.unmounted',
    'unreachable': 'connectionStatus.events.reason.unreachable',
    'unverified': 'connectionStatus.events.reason.unverified',
    'version-mismatch': 'connectionStatus.events.reason.versionMismatch',
} as const;

type EventReasonKey = (typeof eventReasonKeys)[keyof typeof eventReasonKeys];

export type EventTagDescriptor =
    | { key: 'connectionStatus.route.direct' | 'connectionStatus.route.relay' | EventReasonKey }
    | { raw: string }
    | null;

/**
 * Maps known disconnect/reconnect reasons and route names to localized labels, keeping unknown reasons intact.
 */
export function connectionEventTag(
    event: Pick<MobileConnectionEvent, 'reason' | 'route'>,
): EventTagDescriptor {
    if (event.reason) {
        const reasonKey = (eventReasonKeys as Partial<Record<string, EventReasonKey>>)[
            event.reason
        ];
        return reasonKey ? { key: reasonKey } : { raw: event.reason };
    }
    if (event.route === 'direct') return { key: 'connectionStatus.route.direct' };
    if (event.route === 'relay') return { key: 'connectionStatus.route.relay' };
    return null;
}

/**
 * Whether tapping "Reconnect now" on the Connection Status screen will actually trigger a retry rather than being
 * ignored (`version-mismatch`, `unpaired`, `revoked`).
 */
export function canManualReconnect(status: MobileConnectionStatus, isPaired: boolean): boolean {
    return (
        manualRetryAction({
            hasConnection: status === 'connected',
            hasCredential: isPaired && status !== 'revoked' && status !== 'unpaired',
            hasOutstandingMutation: false,
            status,
        }) !== 'ignore'
    );
}

export function formatEventClock(timestamp: number): string {
    const date = new Date(timestamp);
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;
}
