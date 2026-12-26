import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { useQuery } from '@tanstack/react-query';
import * as Network from 'expo-network';
import { useIsFocused } from 'expo-router';

import { useMobileClient } from '../connection/mobile-client-provider';
import { computeRttStats } from './chart-geometry';
import { buildStabilitySegments, diagnoseConnection } from './diagnosis';
import { probeRelayHealth } from './relay-health-probe';
import type { SpeedTestProgress } from './speed-test';
import { runConnectionSpeedTest } from './speed-test';

const HEALTH_POLL_INTERVAL_MS = 3_000;
const DIAGNOSTICS_POLL_INTERVAL_MS = 3_000;
const LATENCY_PROBE_INTERVAL_MS = 2_000;
const TRAFFIC_WINDOW_SECONDS = 60;

const initialSpeedTestProgress: SpeedTestProgress = {
    phase: 'idle',
    progress: 0,
    liveDownloadBps: 0,
    liveUploadBps: 0,
    idleMedianRttMs: null,
    jitterMs: null,
    samples: [],
    result: null,
};

const runningSpeedTestPhases = new Set<SpeedTestProgress['phase']>(['ping', 'download', 'upload']);

const networkTypeKey = (state: { isConnected?: boolean; type?: string } | null) => {
    if (!state || state.isConnected === false) return 'connectionStatus.network.offline' as const;
    switch (state.type) {
        case 'WIFI':
            return 'connectionStatus.network.wifi' as const;
        case 'CELLULAR':
            return 'connectionStatus.network.cellular' as const;
        case 'ETHERNET':
            return 'connectionStatus.network.ethernet' as const;
        case 'VPN':
            return 'connectionStatus.network.vpn' as const;
        default:
            return 'connectionStatus.network.other' as const;
    }
};

const computeTrafficWindow = (
    trafficBuckets: ReadonlyArray<{ second: number; bytesDown: number; bytesUp: number }>,
    nowTick: number,
) => {
    const nowSecond = Math.floor(nowTick / 1_000);
    const bySecond = new Map(trafficBuckets.map((bucket) => [bucket.second, bucket]));
    const down: number[] = [];
    const up: number[] = [];
    for (let offset = TRAFFIC_WINDOW_SECONDS - 1; offset >= 0; offset -= 1) {
        const bucket = bySecond.get(nowSecond - offset);
        down.push(bucket?.bytesDown ?? 0);
        up.push(bucket?.bytesUp ?? 0);
    }
    return {
        currentDownBps: Math.max(down.at(-1) ?? 0, down.at(-2) ?? 0),
        currentUpBps: Math.max(up.at(-1) ?? 0, up.at(-2) ?? 0),
        downSeries: down,
        upSeries: up,
    };
};

const useNetworkTypeKey = () => {
    const [networkKey, setNetworkKey] = useState<ReturnType<typeof networkTypeKey>>(
        'connectionStatus.network.other',
    );
    useEffect(() => {
        let isActive = true;
        void Network.getNetworkStateAsync()
            .then((state) => {
                if (isActive) setNetworkKey(networkTypeKey(state));
            })
            .catch(() => {});
        const subscription = Network.addNetworkStateListener((state) => {
            if (isActive) setNetworkKey(networkTypeKey(state));
        });
        return () => {
            isActive = false;
            subscription.remove();
        };
    }, []);
    return networkKey;
};

const useSpeedTestController = (
    isConnected: boolean,
    request: ReturnType<typeof useMobileClient>['request'],
) => {
    const [speedTest, setSpeedTest] = useState<SpeedTestProgress>(initialSpeedTestProgress);
    const speedAbort = useRef<AbortController | null>(null);

    useEffect(() => {
        if (isConnected || !speedAbort.current) return;
        speedAbort.current.abort();
        speedAbort.current = null;
    }, [isConnected]);

    useEffect(
        () => () => {
            speedAbort.current?.abort();
            speedAbort.current = null;
        },
        [],
    );

    const startSpeedTest = useCallback(() => {
        if (!isConnected || speedAbort.current) return;
        const controller = new AbortController();
        speedAbort.current = controller;
        setSpeedTest({ ...initialSpeedTestProgress, phase: 'ping' });
        void runConnectionSpeedTest({
            invoke: (parameters) => request('mobile.connection.speedTest', parameters),
            signal: controller.signal,
            onProgress: (progress) => {
                if (speedAbort.current === controller) setSpeedTest(progress);
            },
        })
            .catch((error: unknown) => {
                if (speedAbort.current !== null && speedAbort.current !== controller) return;
                if (controller.signal.aborted) {
                    setSpeedTest((current) => ({ ...current, phase: 'cancelled' }));
                    return;
                }
                const message = error instanceof Error ? error.message : 'Speed test failed';
                setSpeedTest((current) => ({ ...current, phase: 'error', error: message }));
            })
            .finally(() => {
                if (speedAbort.current === controller) speedAbort.current = null;
            });
    }, [isConnected, request]);

    const stopSpeedTest = useCallback(() => {
        speedAbort.current?.abort();
    }, []);

    return {
        isRunningSpeedTest: runningSpeedTestPhases.has(speedTest.phase),
        speedTest,
        startSpeedTest,
        stopSpeedTest,
    };
};

const useNowTick = (isActive: boolean) => {
    const [nowTick, setNowTick] = useState(() => Date.now());
    useEffect(() => {
        if (!isActive) return;
        const timer = setInterval(() => setNowTick(Date.now()), 1_000);
        return () => clearInterval(timer);
    }, [isActive]);
    return nowTick;
};

const resolveEndpointLabel = (activeEndpoint: string | null, relayUrl: string | null) =>
    activeEndpoint ?? (relayUrl ? relayUrl.replace(/^wss?:\/\//u, '') : null);

export const useConnectionStatus = () => {
    const client = useMobileClient();
    const {
        connectionScopeKey,
        isForeground,
        probeLatency,
        relayFailure,
        relayTarget,
        request,
        retryConnection,
        route,
        status,
        telemetry,
    } = client;
    const subscribeTelemetry = useCallback(
        (listener: () => void) => telemetry.subscribe(listener),
        [telemetry],
    );
    const getTelemetrySnapshot = useCallback(() => telemetry.getSnapshot(), [telemetry]);
    const snapshot = useSyncExternalStore(
        subscribeTelemetry,
        getTelemetrySnapshot,
        getTelemetrySnapshot,
    );

    const isFocused = useIsFocused();
    const isActive = isFocused && isForeground;
    const nowTick = useNowTick(isActive);
    const [isProbing, setIsProbing] = useState(false);
    const networkKey = useNetworkTypeKey();
    const isConnected = status === 'connected';
    const { isRunningSpeedTest, speedTest, startSpeedTest, stopSpeedTest } = useSpeedTestController(
        isConnected,
        request,
    );
    const relayUrl = relayTarget?.url ?? null;
    const scope = connectionScopeKey ?? 'unpaired';

    const healthQueryKey = useMemo(
        () => ['mobile', 'connection-relay-health', relayUrl ?? 'none'] as const,
        [relayUrl],
    );
    const diagnosticsQueryKey = useMemo(
        () => ['mobile', 'connection-diagnostics', scope] as const,
        [scope],
    );

    // Poll Relay /health even while disconnected so users can distinguish Relay outage from Mac offline.
    const healthQuery = useQuery({
        enabled: relayUrl !== null && isActive,
        gcTime: 60_000,
        networkMode: 'always',
        queryFn: ({ signal }) => probeRelayHealth(relayUrl!, { signal }),
        queryKey: healthQueryKey,
        refetchInterval: relayUrl !== null && isActive ? HEALTH_POLL_INTERVAL_MS : false,
        refetchIntervalInBackground: false,
        refetchOnReconnect: false,
        refetchOnWindowFocus: false,
        retry: false,
        staleTime: 0,
    });

    // Poll Server-side diagnostics when connected, focused, and in foreground.
    const diagnosticsQuery = useQuery({
        enabled: isConnected && isActive,
        gcTime: 60_000,
        networkMode: 'always',
        queryFn: () => request('mobile.connection.diagnostics', {}),
        queryKey: diagnosticsQueryKey,
        refetchInterval: isConnected && isActive ? DIAGNOSTICS_POLL_INTERVAL_MS : false,
        refetchIntervalInBackground: false,
        refetchOnReconnect: false,
        refetchOnWindowFocus: false,
        retry: false,
        staleTime: 0,
    });

    const relayHealth = relayUrl ? (healthQuery.data ?? null) : null;
    const diagnostics = diagnosticsQuery.data ?? null;
    const { refetch: refetchHealth } = healthQuery;
    const { refetch: refetchDiagnostics } = diagnosticsQuery;

    const runManualProbe = useCallback(async () => {
        if (!isConnected) return;
        setIsProbing(true);
        try {
            await probeLatency();
        } finally {
            setIsProbing(false);
        }
    }, [isConnected, probeLatency]);

    // Sample E2E RTT periodically while idle so the chart fills smoothly on screen.
    useEffect(() => {
        if (!isConnected || !isActive || isRunningSpeedTest) return;
        void probeLatency();
        const timer = setInterval(() => {
            void probeLatency();
        }, LATENCY_PROBE_INTERVAL_MS);
        return () => clearInterval(timer);
    }, [isConnected, isActive, isRunningSpeedTest, probeLatency]);

    const refreshAll = useCallback(async () => {
        const tasks: Array<Promise<unknown>> = [];
        if (relayUrl) tasks.push(refetchHealth());
        if (isConnected) tasks.push(refetchDiagnostics(), runManualProbe());
        await Promise.all(tasks);
    }, [isConnected, refetchDiagnostics, refetchHealth, relayUrl, runManualProbe]);

    const rttStats = useMemo(() => computeRttStats(snapshot.rttSamples), [snapshot.rttSamples]);
    const rttSeries = useMemo(
        () => snapshot.rttSamples.map((sample) => sample.rttMs),
        [snapshot.rttSamples],
    );

    const { downSeries, upSeries, currentDownBps, currentUpBps } = useMemo(
        () => computeTrafficWindow(snapshot.trafficBuckets, nowTick),
        [nowTick, snapshot.trafficBuckets],
    );

    const diagnosis = useMemo(
        () =>
            diagnoseConnection({
                status,
                route,
                relayConfigured: relayUrl !== null,
                relayFailure,
                relayHealth,
                diagnostics,
                rttStats,
                events: snapshot.events,
                reconnectCount: snapshot.reconnectCount,
                speedTestResult: speedTest.result,
            }),
        [
            diagnostics,
            relayFailure,
            relayHealth,
            relayUrl,
            route,
            rttStats,
            snapshot.events,
            snapshot.reconnectCount,
            speedTest.result,
            status,
        ],
    );

    const stabilitySegments = useMemo(
        () => buildStabilitySegments(snapshot.events, nowTick),
        [nowTick, snapshot.events],
    );

    const uptimeMs =
        snapshot.connectionStartedAt !== null
            ? Math.max(0, nowTick - snapshot.connectionStartedAt)
            : null;

    return {
        clientHandshake: snapshot.lastHandshake,
        currentDownBps,
        currentUpBps,
        diagnosis,
        diagnostics,
        downSeries,
        endpoint: resolveEndpointLabel(snapshot.activeEndpoint, relayUrl),
        events: snapshot.events,
        isConnected,
        isProbing,
        networkKey,
        phoneRelayRttMs: relayHealth?.kind === 'ok' ? relayHealth.rttMs : null,
        reconnectCount: snapshot.reconnectCount,
        refreshAll,
        relayConfigured: relayUrl !== null,
        relayHealth,
        retryConnection,
        route,
        rttSeries,
        rttStats,
        runManualProbe,
        sessionBytesDown: snapshot.sessionBytesDown,
        sessionBytesUp: snapshot.sessionBytesUp,
        speedTest,
        stabilitySegments,
        startSpeedTest,
        status,
        stopSpeedTest,
        upSeries,
        uptimeMs,
    };
};
