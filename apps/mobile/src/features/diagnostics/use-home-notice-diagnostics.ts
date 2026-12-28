import type { RefObject } from 'react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { HostInstance, LayoutChangeEvent } from 'react-native';
import { Platform } from 'react-native';

import Constants from 'expo-constants';

import { useMobileClient } from '../connection/mobile-client-provider';
import type { HomeNoticeKind } from '../sessions/session-notices';
import { useMobileUpdate } from '../update/use-mobile-update';
import type {
    HomeNoticeBannerBox,
    HomeNoticeDiagnosticSnapshot,
    HomeNoticeDiagnosticsTracker,
} from './home-notice-diagnostics';
import {
    createHomeNoticeDiagnosticsQueue,
    createHomeNoticeDiagnosticsTracker,
} from './home-notice-diagnostics';

const SETTLED_AFTER_LIVE_MS = 600;
const SETTLED_FALLBACK_MS = 3_000;
const MEASURE_TIMEOUT_MS = 500;

const processBootedAt = Date.now();
const runtimeState: {
    noticeMountCount: number;
    tracker: HomeNoticeDiagnosticsTracker | null | undefined;
} = {
    noticeMountCount: 0,
    tracker: undefined,
};
const homeNoticeDiagnosticsQueue = createHomeNoticeDiagnosticsQueue();

const getTracker = (): HomeNoticeDiagnosticsTracker | null => {
    if (runtimeState.tracker !== undefined) return runtimeState.tracker;
    const appVersion = Constants.expoConfig?.version;
    const buildNumber = Constants.expoConfig?.android?.versionCode;
    if (!appVersion || !buildNumber) {
        runtimeState.tracker = null;
        return null;
    }
    const androidApiLevel =
        Platform.OS === 'android' && typeof Platform.Version === 'number'
            ? Platform.Version
            : undefined;
    runtimeState.tracker = createHomeNoticeDiagnosticsTracker({
        appVersion,
        bootedAt: processBootedAt,
        buildNumber,
        ...(androidApiLevel !== undefined && { androidApiLevel }),
    });
    return runtimeState.tracker;
};

const enqueueReport = (report: ReturnType<HomeNoticeDiagnosticsTracker['onSnapshot']>): void => {
    if (report) homeNoticeDiagnosticsQueue.enqueue(report);
};

const measureBanner = (
    banner: HostInstance | null,
    onMeasured: (box: HomeNoticeBannerBox | null) => void,
): (() => void) => {
    if (!banner) {
        onMeasured(null);
        return () => {};
    }
    let isDone = false;
    const timer: { id: ReturnType<typeof setTimeout> | undefined } = { id: undefined };
    const finish = (box: HomeNoticeBannerBox | null): void => {
        if (isDone) return;
        isDone = true;
        if (timer.id !== undefined) clearTimeout(timer.id);
        onMeasured(box);
    };
    timer.id = setTimeout(() => finish(null), MEASURE_TIMEOUT_MS);
    try {
        banner.measureInWindow((_x, y, width, height) => {
            finish(
                Number.isFinite(y) && Number.isFinite(width) && Number.isFinite(height)
                    ? { heightDp: height, widthDp: width, yDp: y }
                    : null,
            );
        });
    } catch {
        finish(null);
    }
    return () => {
        isDone = true;
        if (timer.id !== undefined) clearTimeout(timer.id);
    };
};

export interface HomeNoticeDiagnosticsHandlers {
    bannerRef: RefObject<HostInstance | null>;
    onBannerLayout: (event: LayoutChangeEvent) => void;
    onBannerMountChange: (isMounted: boolean) => void;
    onDismissPress: () => void;
}

/**
 * Observes `update-available` lifecycle transitions, unmounts, `[Later]` presses, and Yoga/window bounds on Session
 * home without adding any wrapper views or changing layout. Emits nothing when no optional update is shown.
 */
export const useHomeNoticeDiagnostics = (input: {
    connection: 'stale' | 'unverified' | null;
    hasLoaded: boolean;
    isFresh: boolean;
    isListErrorShown: boolean;
    isListVisible: boolean;
    isSavedCopy: boolean;
    kind: HomeNoticeKind | null;
    topCandidate: HomeNoticeKind | null;
}): HomeNoticeDiagnosticsHandlers => {
    const { connectionEpoch, isForeground, route, status } = useMobileClient();
    const { checkStatus, isDismissed, phase, update } = useMobileUpdate();
    const [noticeMountCount] = useState(() => {
        runtimeState.noticeMountCount += 1;
        return runtimeState.noticeMountCount;
    });
    const bannerReference = useRef<HostInstance | null>(null);
    const isBannerMountedReference = useRef(false);

    const {
        connection,
        hasLoaded,
        isFresh,
        isListErrorShown,
        isListVisible,
        isSavedCopy,
        kind,
        topCandidate,
    } = input;
    const updatePhaseKind = phase.kind;
    const updateVersionCode = update?.versionCode ?? null;

    const snapshotBase: Omit<HomeNoticeDiagnosticSnapshot, 'isBannerMounted'> = {
        connection: connection ?? 'none',
        connectionEpoch,
        connectionStatus: status,
        hasLoaded,
        hasUpdate: updateVersionCode !== null,
        isDismissed,
        isForeground,
        isFresh,
        isListErrorShown,
        isListVisible,
        isSavedCopy,
        kind: kind ?? 'none',
        noticeMountCount,
        route: route ?? 'none',
        topCandidate: topCandidate ?? 'none',
        updateCheckStatus: checkStatus,
        updatePhase: updatePhaseKind,
        updateVersionCode,
    };

    const latestSnapshotReference = useRef<HomeNoticeDiagnosticSnapshot>({
        ...snapshotBase,
        isBannerMounted: false,
    });
    useLayoutEffect(() => {
        latestSnapshotReference.current = {
            ...snapshotBase,
            isBannerMounted: isBannerMountedReference.current,
        };
    });

    const onBannerMountChange = useCallback((isMounted: boolean): void => {
        const wasMounted = isBannerMountedReference.current;
        isBannerMountedReference.current = isMounted;
        latestSnapshotReference.current = {
            ...latestSnapshotReference.current,
            isBannerMounted: isMounted,
        };
        if (wasMounted && !isMounted) {
            enqueueReport(
                getTracker()?.onBannerUnmount(latestSnapshotReference.current, Date.now()) ?? null,
            );
        }
    }, []);

    const onBannerLayout = useCallback((event: LayoutChangeEvent): void => {
        const { height, width, y } = event.nativeEvent.layout;
        enqueueReport(
            getTracker()?.onLayout(
                latestSnapshotReference.current,
                { heightDp: height, widthDp: width, yDp: y },
                Date.now(),
            ) ?? null,
        );
    }, []);

    const onDismissPress = useCallback((): void => {
        enqueueReport(
            getTracker()?.onDismissPress(latestSnapshotReference.current, Date.now()) ?? null,
        );
    }, []);

    useEffect(
        () => () => {
            enqueueReport(
                getTracker()?.onNoticeUnmount(latestSnapshotReference.current, Date.now()) ?? null,
            );
        },
        [],
    );

    useEffect(() => {
        enqueueReport(
            getTracker()?.onSnapshot(
                {
                    connection: connection ?? 'none',
                    connectionEpoch,
                    connectionStatus: status,
                    hasLoaded,
                    hasUpdate: updateVersionCode !== null,
                    isBannerMounted: isBannerMountedReference.current,
                    isDismissed,
                    isForeground,
                    isFresh,
                    isListErrorShown,
                    isListVisible,
                    isSavedCopy,
                    kind: kind ?? 'none',
                    noticeMountCount,
                    route: route ?? 'none',
                    topCandidate: topCandidate ?? 'none',
                    updateCheckStatus: checkStatus,
                    updatePhase: updatePhaseKind,
                    updateVersionCode,
                },
                Date.now(),
            ) ?? null,
        );
    }, [
        checkStatus,
        connection,
        connectionEpoch,
        hasLoaded,
        isDismissed,
        isForeground,
        isFresh,
        isListErrorShown,
        isListVisible,
        isSavedCopy,
        kind,
        noticeMountCount,
        route,
        status,
        topCandidate,
        updatePhaseKind,
        updateVersionCode,
    ]);

    useEffect(() => {
        const tracker = getTracker();
        if (!tracker?.isActive() || tracker.hasSettled() || tracker.isDismissedByPress()) return;
        const delayMs = hasLoaded && !isSavedCopy ? SETTLED_AFTER_LIVE_MS : SETTLED_FALLBACK_MS;
        let cancelMeasure: (() => void) | undefined;
        const timer = setTimeout(() => {
            if (!tracker.isActive() || tracker.hasSettled() || tracker.isDismissedByPress()) return;
            cancelMeasure = measureBanner(bannerReference.current, (box) => {
                enqueueReport(tracker.onSettled(latestSnapshotReference.current, box, Date.now()));
            });
        }, delayMs);
        return () => {
            clearTimeout(timer);
            cancelMeasure?.();
        };
    }, [hasLoaded, isSavedCopy, kind]);

    return {
        bannerRef: bannerReference,
        onBannerLayout,
        onBannerMountChange,
        onDismissPress,
    };
};

/**
 * Flushes queued home-notice diagnostics to Desktop whenever the gateway connection is up.
 */
export const useHomeNoticeDiagnosticsFlush = (): void => {
    const { request, status } = useMobileClient();
    useEffect(() => {
        if (status !== 'connected') return;
        const flush = (): void => {
            homeNoticeDiagnosticsQueue.drain((parameters) =>
                request('mobile.diagnostics.reportHomeNotice', parameters),
            );
        };
        flush();
        return homeNoticeDiagnosticsQueue.subscribe(flush);
    }, [request, status]);
};
