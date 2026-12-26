import { notifyListeners } from '../../../lib/notify-listeners';
import type { MobileClientHandshakeTiming } from '../mobile-gateway-session';

type MobileTelemetryRttSource = 'heartbeat' | 'probe' | 'speed-test';
type MobileTelemetryRoute = 'direct' | 'relay';

interface MobileRttSample {
    at: number;
    rttMs: number | null;
    source: MobileTelemetryRttSource;
    route: MobileTelemetryRoute;
}

interface MobileTrafficBucket {
    second: number;
    bytesUp: number;
    bytesDown: number;
}

type MobileConnectionEventKind =
    'connected' | 'disconnected' | 'failed' | 'reconnecting' | 'route-upgrade';

export interface MobileConnectionEvent {
    at: number;
    kind: MobileConnectionEventKind;
    route?: MobileTelemetryRoute;
    reason?: string;
}

interface MobileConnectionTelemetrySnapshot {
    rttSamples: readonly MobileRttSample[];
    trafficBuckets: readonly MobileTrafficBucket[];
    events: readonly MobileConnectionEvent[];
    sessionBytesUp: number;
    sessionBytesDown: number;
    connectionStartedAt: number | null;
    lastDisconnectedAt: number | null;
    reconnectCount: number;
    lastHandshake: MobileClientHandshakeTiming | null;
    activeEndpoint: string | null;
    activeRoute: MobileTelemetryRoute | null;
}

export interface MobileConnectionTelemetryObserver {
    recordRtt(rttMs: number, source: MobileTelemetryRttSource, route: MobileTelemetryRoute): void;
    recordTimeout(source: 'heartbeat' | 'probe', route: MobileTelemetryRoute): void;
    recordBytesSent(bytes: number): void;
    recordBytesReceived(bytes: number): void;
    recordDisconnected(reason?: string, kind?: 'disconnected' | 'route-upgrade'): void;
}

export interface MobileConnectionTelemetryStore extends MobileConnectionTelemetryObserver {
    getSnapshot(): MobileConnectionTelemetrySnapshot;
    subscribe(listener: () => void): () => void;
    recordConnected(input: {
        route: MobileTelemetryRoute;
        endpoint?: string | null;
        handshake?: MobileClientHandshakeTiming | null;
    }): void;
    recordFailed(reason?: string): void;
    recordReconnecting(reason?: string): void;
    flushTraffic(): void;
    reset(): void;
}

const MAX_RTT_SAMPLES = 60;
const MAX_TRAFFIC_SECONDS = 60;
const MAX_EVENTS = 40;
const DEFAULT_TRAFFIC_NOTIFY_INTERVAL_MS = 500;

const emptyMobileConnectionTelemetrySnapshot = (): MobileConnectionTelemetrySnapshot => ({
    rttSamples: [],
    trafficBuckets: [],
    events: [],
    sessionBytesUp: 0,
    sessionBytesDown: 0,
    connectionStartedAt: null,
    lastDisconnectedAt: null,
    reconnectCount: 0,
    lastHandshake: null,
    activeEndpoint: null,
    activeRoute: null,
});

const appendCapped = <T>(items: T[], item: T, max: number): void => {
    items.push(item);
    if (items.length > max) items.splice(0, items.length - max);
};

export interface MobileConnectionTelemetryStoreOptions {
    now?: () => number;
    trafficNotifyIntervalMs?: number;
}

/**
 * Stores bounded in-memory link telemetry (RTT samples, 1-second traffic buckets, handshake timings, and lifecycle
 * events) for the Connection Status screen. No payloads, addresses beyond the active endpoint host, or credentials are
 * retained.
 */
export function createMobileConnectionTelemetryStore(
    options: MobileConnectionTelemetryStoreOptions = {},
): MobileConnectionTelemetryStore {
    const now = options.now ?? Date.now;
    const trafficNotifyIntervalMs =
        options.trafficNotifyIntervalMs ?? DEFAULT_TRAFFIC_NOTIFY_INTERVAL_MS;

    const listeners = new Set<(_value: undefined) => void>();
    let rttSamples: MobileRttSample[] = [];
    let trafficBuckets: MobileTrafficBucket[] = [];
    let events: MobileConnectionEvent[] = [];
    let sessionBytesUp = 0;
    let sessionBytesDown = 0;
    let connectionStartedAt: number | null = null;
    let lastDisconnectedAt: number | null = null;
    let reconnectCount = 0;
    let hasConnectedOnce = false;
    let lastHandshake: MobileClientHandshakeTiming | null = null;
    let activeEndpoint: string | null = null;
    let activeRoute: MobileTelemetryRoute | null = null;
    let lastTrafficNotifyAt = 0;
    let isTrafficDirty = false;
    let trafficTimer: ReturnType<typeof setTimeout> | undefined;

    const buildSnapshot = (): MobileConnectionTelemetrySnapshot => ({
        rttSamples: [...rttSamples],
        trafficBuckets: trafficBuckets.map((bucket) => ({ ...bucket })),
        events: [...events],
        sessionBytesUp,
        sessionBytesDown,
        connectionStartedAt,
        lastDisconnectedAt,
        reconnectCount,
        lastHandshake: lastHandshake ? { ...lastHandshake } : null,
        activeEndpoint,
        activeRoute,
    });

    let snapshot: MobileConnectionTelemetrySnapshot = emptyMobileConnectionTelemetrySnapshot();

    const emit = (): void => {
        if (trafficTimer !== undefined) {
            clearTimeout(trafficTimer);
            trafficTimer = undefined;
        }
        isTrafficDirty = false;
        lastTrafficNotifyAt = now();
        snapshot = buildSnapshot();
        notifyListeners(listeners, undefined);
    };

    const scheduleTrafficEmit = (): void => {
        isTrafficDirty = true;
        const elapsed = now() - lastTrafficNotifyAt;
        if (elapsed >= trafficNotifyIntervalMs) {
            emit();
            return;
        }
        if (trafficTimer !== undefined) return;
        trafficTimer = setTimeout(() => {
            trafficTimer = undefined;
            if (isTrafficDirty) emit();
        }, trafficNotifyIntervalMs - elapsed);
    };

    const addTraffic = (direction: 'down' | 'up', bytes: number): void => {
        if (!Number.isFinite(bytes) || bytes <= 0) return;
        const rounded = Math.round(bytes);
        const second = Math.floor(now() / 1_000);
        if (direction === 'up') sessionBytesUp += rounded;
        else sessionBytesDown += rounded;

        const last = trafficBuckets.at(-1);
        if (last?.second === second) {
            if (direction === 'up') last.bytesUp += rounded;
            else last.bytesDown += rounded;
        } else {
            trafficBuckets.push({
                second,
                bytesUp: direction === 'up' ? rounded : 0,
                bytesDown: direction === 'down' ? rounded : 0,
            });
            const minSecond = second - (MAX_TRAFFIC_SECONDS - 1);
            while (trafficBuckets.length > 0 && trafficBuckets[0].second < minSecond)
                trafficBuckets.shift();
        }
        scheduleTrafficEmit();
    };

    return {
        getSnapshot: () => snapshot,
        subscribe: (listener) => {
            const wrapped = (): void => listener();
            listeners.add(wrapped);
            return () => {
                listeners.delete(wrapped);
            };
        },
        recordConnected: (input) => {
            const at = now();
            if (hasConnectedOnce) reconnectCount += 1;
            hasConnectedOnce = true;
            connectionStartedAt = at;
            activeRoute = input.route;
            activeEndpoint = input.endpoint ?? null;
            lastHandshake = input.handshake ? { ...input.handshake } : null;
            appendCapped(events, { at, kind: 'connected', route: input.route }, MAX_EVENTS);
            emit();
        },
        recordDisconnected: (reason, kind = 'disconnected') => {
            const at = now();
            lastDisconnectedAt = at;
            connectionStartedAt = null;
            const route = activeRoute ?? undefined;
            activeRoute = null;
            activeEndpoint = null;
            appendCapped(
                events,
                {
                    at,
                    kind,
                    ...(route && { route }),
                    ...(reason && { reason }),
                },
                MAX_EVENTS,
            );
            emit();
        },
        recordFailed: (reason) => {
            const at = now();
            appendCapped(
                events,
                {
                    at,
                    kind: 'failed',
                    ...(reason && { reason }),
                },
                MAX_EVENTS,
            );
            emit();
        },
        recordReconnecting: (reason) => {
            const at = now();
            connectionStartedAt = null;
            activeRoute = null;
            activeEndpoint = null;
            appendCapped(
                events,
                {
                    at,
                    kind: 'reconnecting',
                    ...(reason && { reason }),
                },
                MAX_EVENTS,
            );
            emit();
        },
        recordRtt: (rttMs, source, route) => {
            if (!Number.isFinite(rttMs) || rttMs < 0) return;
            appendCapped(
                rttSamples,
                { at: now(), rttMs: Math.round(rttMs), source, route },
                MAX_RTT_SAMPLES,
            );
            emit();
        },
        recordTimeout: (source, route) => {
            appendCapped(rttSamples, { at: now(), rttMs: null, source, route }, MAX_RTT_SAMPLES);
            emit();
        },
        recordBytesSent: (bytes) => {
            addTraffic('up', bytes);
        },
        recordBytesReceived: (bytes) => {
            addTraffic('down', bytes);
        },
        flushTraffic: () => {
            if (isTrafficDirty) emit();
        },
        reset: () => {
            if (trafficTimer !== undefined) {
                clearTimeout(trafficTimer);
                trafficTimer = undefined;
            }
            isTrafficDirty = false;
            lastTrafficNotifyAt = 0;
            rttSamples = [];
            trafficBuckets = [];
            events = [];
            sessionBytesUp = 0;
            sessionBytesDown = 0;
            connectionStartedAt = null;
            lastDisconnectedAt = null;
            reconnectCount = 0;
            hasConnectedOnce = false;
            lastHandshake = null;
            activeEndpoint = null;
            activeRoute = null;
            emit();
        },
    };
}
