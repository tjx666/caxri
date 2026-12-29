import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { useQuery } from '@tanstack/react-query';
import * as Network from 'expo-network';
import { useIsFocused } from 'expo-router';

import { useMobileClient } from '../connection/mobile-client-provider';
import { computeRttStats } from './chart-geometry';
import { buildStabilitySegments, canManualReconnect, diagnoseConnection } from './diagnosis';
import { probeRelayHealth } from './relay-health-probe';
import type { SpeedTestProgress } from './speed-test';
import { classifySpeedTestError, runConnectionSpeedTest } from './speed-test';

const LIVE_POLL_INTERVAL_MS = 3_000;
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
    const latestBucketSecond = trafficBuckets.at(-1)?.second ?? 0;
    const nowSecond = Math.max(Math.floor(nowTick / 1_000), latestBucketSecond);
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
    const abortedByDisconnect = useRef(false);

    useEffect(() => {
        if (isConnected || !speedAbort.current) return;
        abortedByDisconnect.current = true;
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
        abortedByDisconnect.current = false;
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
                const errorCode = classifySpeedTestError(error, controller.signal);
                if (errorCode === 'cancelled' && abortedByDisconnect.current) {
                    setSpeedTest((current) => ({
                        ...current,
                        phase: 'idle',
                        errorCode: undefined,
                    }));
                    return;
                }
                if (errorCode === 'cancelled') {
                    setSpeedTest((current) => ({ ...current, phase: 'cancelled', errorCode }));
                    return;
                }
                setSpeedTest((current) => ({ ...current, phase: 'error', errorCode }));
            })
            .finally(() => {
                if (speedAbort.current === controller) speedAbort.current = null;
            });
    }, [isConnected, request]);

    const stopSpeedTest = useCallback(() => {
        abortedByDisconnect.current = false;
        speedAbort.current?.abort();
    }, []);

    const visibleSpeedTest =
        !isConnected &&
        (speedTest.phase === 'cancelled' || runningSpeedTestPhases.has(speedTest.phase))
            ? { ...speedTest, phase: 'idle' as const, errorCode: undefined }
            : speedTest;

    return {
        isRunningSpeedTest: runningSpeedTestPhases.has(visibleSpeedTest.phase),
        speedTest: visibleSpeedTest,
        startSpeedTest,
        stopSpeedTest,
    };
};

const resolveEndpointLabel = (activeEndpoint: string | null, relayUrl: string | null) =>
    activeEndpoint ?? (relayUrl ? relayUrl.replace(/^wss?:\/\//u, '') : null);

export const useConnectionStatus = () => {
    const client = useMobileClient();
    const {
        connectionScopeKey,
        isForeground,
        paired,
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
    const [nowTick, setNowTick] = useState(() => Date.now());
    const [isProbing, setIsProbing] = useState(false);
    const [isReconnecting, setIsReconnecting] = useState(false);
    const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const networkKey = useNetworkTypeKey();
    const isConnected = status === 'connected';
    const canReconnect = canManualReconnect(status, paired);
    useEffect(
        () => () => {
            if (reconnectTimer.current !== null) clearTimeout(reconnectTimer.current);
        },
        [],
    );
    const handleReconnect = useCallback(() => {
        if (!canReconnect) return;
        setIsReconnecting(true);
        if (reconnectTimer.current !== null) clearTimeout(reconnectTimer.current);
        reconnectTimer.current = setTimeout(() => {
            reconnectTimer.current = null;
            setIsReconnecting(false);
        }, 1_200);
        retryConnection();
    }, [canReconnect, retryConnection]);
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
        refetchInterval: false,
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
        refetchInterval: false,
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

    // Synchronize clock ticks, Relay /health, Server diagnostics, and E2E probes onto one 3s cadence so the screen
    // settles cleanly between refreshes instead of re-rendering continuously.
    useEffect(() => {
        if (!isActive || isRunningSpeedTest) return;
        if (isConnected) void probeLatency();
        const timer = setInterval(() => {
            setNowTick(Date.now());
            if (relayUrl !== null) void refetchHealth();
            if (isConnected) {
                void refetchDiagnostics();
                void probeLatency();
            }
        }, LIVE_POLL_INTERVAL_MS);
        return () => clearInterval(timer);
    }, [
        isActive,
        isConnected,
        isRunningSpeedTest,
        probeLatency,
        refetchDiagnostics,
        refetchHealth,
        relayUrl,
    ]);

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
        canReconnect,
        clientHandshake: snapshot.lastHandshake,
        currentDownBps,
        currentUpBps,
        diagnosis,
        diagnostics,
        downSeries,
        endpoint: resolveEndpointLabel(snapshot.activeEndpoint, relayUrl),
        events: snapshot.events,
        handleReconnect,
        isConnected,
        isDiagnosticsError: diagnosticsQuery.isError,
        isHealthError: healthQuery.isError,
        isProbing,
        isReconnecting,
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
