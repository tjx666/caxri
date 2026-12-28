import type { MobileHomeNoticeKind, MobileReportHomeNoticeParameters } from '@caxri/protocol';
import { mobileReportHomeNoticeParametersSchema } from '@caxri/protocol';

import { notifyListeners } from '../../lib/notify-listeners';

export const HOME_NOTICE_DIAGNOSTICS_MAX_EVENTS = 16;
export const HOME_NOTICE_DIAGNOSTICS_WINDOW_MS = 30_000;
const HOME_NOTICE_LAYOUT_DELTA_DP = 4;

const MIN_DP = -10_000;
const MAX_DP = 20_000;
const MAX_ELAPSED_MS = 86_400_000;
const PERMANENT_ERROR_CODES = new Set(['FORBIDDEN', 'INVALID_PARAMS', 'METHOD_NOT_FOUND']);

export interface HomeNoticeBannerBox {
    heightDp: number;
    widthDp: number;
    yDp: number;
}

export interface HomeNoticeDiagnosticSnapshot {
    connection: MobileReportHomeNoticeParameters['connection'];
    connectionEpoch: number;
    connectionStatus: MobileReportHomeNoticeParameters['connectionStatus'];
    hasLoaded: boolean;
    hasUpdate: boolean;
    isBannerMounted: boolean;
    isDismissed: boolean;
    isForeground: boolean;
    isFresh: boolean;
    isListErrorShown: boolean;
    isListVisible: boolean;
    isSavedCopy: boolean;
    kind: MobileHomeNoticeKind;
    noticeMountCount: number;
    route: MobileReportHomeNoticeParameters['route'];
    topCandidate: MobileHomeNoticeKind;
    updateCheckStatus: MobileReportHomeNoticeParameters['updateCheckStatus'];
    updatePhase: MobileReportHomeNoticeParameters['updatePhase'];
    updateVersionCode: number | null;
}

export interface HomeNoticeDiagnosticsApp {
    androidApiLevel?: number;
    appVersion: string;
    bootedAt: number;
    buildNumber: number;
}

export interface HomeNoticeDiagnosticsTracker {
    hasSettled: () => boolean;
    isActive: () => boolean;
    isDismissedByPress: () => boolean;
    onBannerUnmount: (
        snapshot: HomeNoticeDiagnosticSnapshot,
        now: number,
    ) => MobileReportHomeNoticeParameters | null;
    onDismissPress: (
        snapshot: HomeNoticeDiagnosticSnapshot,
        now: number,
    ) => MobileReportHomeNoticeParameters | null;
    onLayout: (
        snapshot: HomeNoticeDiagnosticSnapshot,
        box: HomeNoticeBannerBox,
        now: number,
    ) => MobileReportHomeNoticeParameters | null;
    onNoticeUnmount: (
        snapshot: HomeNoticeDiagnosticSnapshot,
        now: number,
    ) => MobileReportHomeNoticeParameters | null;
    onSettled: (
        snapshot: HomeNoticeDiagnosticSnapshot,
        measured: HomeNoticeBannerBox | null,
        now: number,
    ) => MobileReportHomeNoticeParameters | null;
    onSnapshot: (
        snapshot: HomeNoticeDiagnosticSnapshot,
        now: number,
    ) => MobileReportHomeNoticeParameters | null;
}

export interface HomeNoticeDiagnosticsQueue {
    drain: (send: (parameters: MobileReportHomeNoticeParameters) => Promise<unknown>) => void;
    enqueue: (parameters: MobileReportHomeNoticeParameters) => boolean;
    size: () => number;
    subscribe: (listener: () => void) => () => void;
}

const clampInt = (value: number, min: number, max: number): number => {
    if (!Number.isFinite(value)) return min;
    return Math.min(max, Math.max(min, Math.round(value)));
};

const normalizeBox = (box: HomeNoticeBannerBox): HomeNoticeBannerBox => ({
    heightDp: clampInt(box.heightDp, MIN_DP, MAX_DP),
    widthDp: clampInt(box.widthDp, MIN_DP, MAX_DP),
    yDp: clampInt(box.yDp, MIN_DP, MAX_DP),
});

/**
 * Pure state machine that captures one cold-start `update-available` banner episode per app process. Stays completely
 * silent when no optional update is shown, and bounds emitted records by both event count and time since first shown.
 */
export const createHomeNoticeDiagnosticsTracker = (
    app: HomeNoticeDiagnosticsApp,
    options: {
        layoutDeltaDp?: number;
        maxEvents?: number;
        observationWindowMs?: number;
    } = {},
): HomeNoticeDiagnosticsTracker => {
    const layoutDeltaDp = options.layoutDeltaDp ?? HOME_NOTICE_LAYOUT_DELTA_DP;
    const maxEvents = options.maxEvents ?? HOME_NOTICE_DIAGNOSTICS_MAX_EVENTS;
    const observationWindowMs = options.observationWindowMs ?? HOME_NOTICE_DIAGNOSTICS_WINDOW_MS;

    let isActive = false;
    let isDismissedByPress = false;
    let hasSettled = false;
    let inactiveKind: MobileHomeNoticeKind = 'none';
    let lastKind: MobileHomeNoticeKind = 'none';
    let lastLayout: HomeNoticeBannerBox | null = null;
    let pendingLayout: HomeNoticeBannerBox | null = null;
    let seq = 0;
    let shownAt: number | null = null;

    const isWithinBudget = (now: number): boolean => {
        if (!isActive || shownAt === null || seq >= maxEvents) return false;
        return now - shownAt <= observationWindowMs;
    };

    const emit = (
        event: MobileReportHomeNoticeParameters['event'],
        snapshot: HomeNoticeDiagnosticSnapshot,
        now: number,
        fromKind: MobileHomeNoticeKind,
        toKind: MobileHomeNoticeKind,
        measured: HomeNoticeBannerBox | null = null,
    ): MobileReportHomeNoticeParameters | null => {
        if (shownAt === null || !isWithinBudget(now)) return null;
        const candidate = {
            bootedAt: app.bootedAt,
            seq: seq + 1,
            event,
            elapsedMs: clampInt(now - app.bootedAt, 0, MAX_ELAPSED_MS),
            sinceShownMs: clampInt(now - shownAt, 0, MAX_ELAPSED_MS),
            fromKind,
            toKind,
            topCandidate: snapshot.topCandidate,
            connection: snapshot.connection,
            connectionStatus: snapshot.connectionStatus,
            connectionEpoch: snapshot.connectionEpoch,
            route: snapshot.route,
            isFresh: snapshot.isFresh,
            isForeground: snapshot.isForeground,
            isListVisible: snapshot.isListVisible,
            isListErrorShown: snapshot.isListErrorShown,
            isSavedCopy: snapshot.isSavedCopy,
            hasLoaded: snapshot.hasLoaded,
            updateCheckStatus: snapshot.updateCheckStatus,
            updatePhase: snapshot.updatePhase,
            hasUpdate: snapshot.hasUpdate,
            updateVersionCode: snapshot.updateVersionCode,
            isDismissed: snapshot.isDismissed,
            dismissedByPress: isDismissedByPress,
            isBannerMounted: snapshot.isBannerMounted,
            layoutHeightDp: lastLayout?.heightDp ?? null,
            layoutWidthDp: lastLayout?.widthDp ?? null,
            layoutYDp: lastLayout?.yDp ?? null,
            measuredHeightDp: measured?.heightDp ?? null,
            measuredWidthDp: measured?.widthDp ?? null,
            measuredYDp: measured?.yDp ?? null,
            noticeMountCount: snapshot.noticeMountCount,
            appVersion: app.appVersion,
            buildNumber: app.buildNumber,
            ...(app.androidApiLevel !== undefined && { androidApiLevel: app.androidApiLevel }),
        };
        const parsed = mobileReportHomeNoticeParametersSchema.safeParse(candidate);
        if (!parsed.success) return null;
        seq += 1;
        return parsed.data;
    };

    return {
        hasSettled: () => hasSettled,
        isActive: () => isActive,
        isDismissedByPress: () => isDismissedByPress,
        onSnapshot: (snapshot, now) => {
            if (!isActive) {
                if (snapshot.kind !== 'update-available') {
                    inactiveKind = snapshot.kind;
                    return null;
                }
                const previousKind = inactiveKind;
                isActive = true;
                shownAt = now;
                lastKind = 'update-available';
                if (pendingLayout !== null) {
                    lastLayout = pendingLayout;
                    pendingLayout = null;
                }
                return emit('shown', snapshot, now, previousKind, 'update-available');
            }
            if (snapshot.kind === lastKind) return null;
            const previousKind = lastKind;
            lastKind = snapshot.kind;
            if (previousKind === 'update-available') {
                return emit('hidden', snapshot, now, previousKind, snapshot.kind);
            }
            if (snapshot.kind === 'update-available') {
                return emit('shown', snapshot, now, previousKind, snapshot.kind);
            }
            return null;
        },
        onLayout: (snapshot, box, now) => {
            const normalized = normalizeBox(box);
            if (!isActive) {
                pendingLayout = normalized;
                return null;
            }
            const previous = lastLayout;
            lastLayout = normalized;
            if (previous === null) {
                return normalized.heightDp > 0
                    ? emit('layout', snapshot, now, lastKind, snapshot.kind)
                    : null;
            }
            if (previous.heightDp > 0 && normalized.heightDp <= 0) {
                return emit('layout-collapsed', snapshot, now, lastKind, snapshot.kind);
            }
            if (
                Math.abs(normalized.heightDp - previous.heightDp) >= layoutDeltaDp ||
                Math.abs(normalized.yDp - previous.yDp) >= layoutDeltaDp
            ) {
                return emit('layout', snapshot, now, lastKind, snapshot.kind);
            }
            return null;
        },
        onDismissPress: (snapshot, now) => {
            isDismissedByPress = true;
            if (!isActive) return null;
            return emit('dismiss-pressed', snapshot, now, lastKind, snapshot.kind);
        },
        onBannerUnmount: (snapshot, now) => {
            if (!isActive || lastKind !== 'update-available' || isDismissedByPress) return null;
            return emit('banner-unmounted', snapshot, now, lastKind, snapshot.kind);
        },
        onNoticeUnmount: (snapshot, now) => {
            if (!isActive || lastKind !== 'update-available' || isDismissedByPress) return null;
            return emit('notice-unmounted', snapshot, now, lastKind, snapshot.kind);
        },
        onSettled: (snapshot, measured, now) => {
            if (!isActive || hasSettled || isDismissedByPress) return null;
            hasSettled = true;
            const normalizedMeasured = measured === null ? null : normalizeBox(measured);
            return emit('settled', snapshot, now, lastKind, snapshot.kind, normalizedMeasured);
        },
    };
};

/**
 * Older Desktop Servers lack `mobile.diagnostics.reportHomeNotice`, and malformed or forbidden calls cannot succeed on
 * retry; stop queueing for the rest of this app process when any of these codes comes back.
 */
export const isPermanentHomeNoticeReportError = (error: unknown): boolean => {
    if (typeof error !== 'object' || error === null || !('code' in error)) return false;
    const { code } = error;
    return typeof code === 'string' && PERMANENT_ERROR_CODES.has(code);
};

/**
 * Bounded FIFO queue that flushes home-notice diagnostics sequentially over the authenticated gateway without
 * overlapping sends or retry storms.
 */
export const createHomeNoticeDiagnosticsQueue = (
    maxSize = HOME_NOTICE_DIAGNOSTICS_MAX_EVENTS,
    maxRetriesPerEvent = 3,
): HomeNoticeDiagnosticsQueue => {
    const listeners = new Set<() => void>();
    const items: MobileReportHomeNoticeParameters[] = [];
    let isDisabled = false;
    let isDraining = false;
    let headRetries = 0;

    return {
        size: () => items.length,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        enqueue: (parameters) => {
            if (isDisabled || items.length >= maxSize) return false;
            items.push(parameters);
            notifyListeners(listeners, undefined);
            return true;
        },
        drain: (send) => {
            if (isDisabled || isDraining || items.length === 0) return;
            isDraining = true;
            const step = async (): Promise<void> => {
                const head = items.at(0);
                if (isDisabled || head === undefined) {
                    isDraining = false;
                    return;
                }
                try {
                    await send(head);
                } catch (error) {
                    if (isPermanentHomeNoticeReportError(error)) {
                        isDisabled = true;
                        items.length = 0;
                        headRetries = 0;
                    } else {
                        headRetries += 1;
                        if (headRetries > maxRetriesPerEvent) {
                            items.shift();
                            headRetries = 0;
                        }
                    }
                    isDraining = false;
                    return;
                }
                items.shift();
                headRetries = 0;
                await step();
            };
            void step();
        },
    };
};
