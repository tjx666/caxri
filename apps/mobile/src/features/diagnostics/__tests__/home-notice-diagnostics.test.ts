import type { MobileReportHomeNoticeParameters } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import type { HomeNoticeDiagnosticSnapshot } from '../home-notice-diagnostics';
import {
    createHomeNoticeDiagnosticsQueue,
    createHomeNoticeDiagnosticsTracker,
    HOME_NOTICE_DIAGNOSTICS_MAX_EVENTS,
    HOME_NOTICE_DIAGNOSTICS_WINDOW_MS,
    isPermanentHomeNoticeReportError,
} from '../home-notice-diagnostics';

const app = {
    bootedAt: 1_790_000_000_000,
    appVersion: '0.0.221',
    buildNumber: 221,
    androidApiLevel: 36,
};

const snapshot = (
    overrides: Partial<HomeNoticeDiagnosticSnapshot> = {},
): HomeNoticeDiagnosticSnapshot => ({
    connection: 'none',
    connectionEpoch: 1,
    connectionStatus: 'connected',
    hasLoaded: false,
    hasUpdate: false,
    isBannerMounted: false,
    isDismissed: false,
    isForeground: true,
    isFresh: true,
    isListErrorShown: false,
    isListVisible: true,
    isSavedCopy: true,
    kind: 'none',
    noticeMountCount: 1,
    route: 'relay',
    topCandidate: 'saved-copy',
    updateCheckStatus: 'idle',
    updatePhase: 'idle',
    updateVersionCode: null,
    ...overrides,
});

const updateAvailable = (
    overrides: Partial<HomeNoticeDiagnosticSnapshot> = {},
): HomeNoticeDiagnosticSnapshot =>
    snapshot({
        hasUpdate: true,
        isBannerMounted: true,
        kind: 'update-available',
        topCandidate: 'update-available',
        updateCheckStatus: 'available',
        updateVersionCode: 224,
        ...overrides,
    });

describe('createHomeNoticeDiagnosticsTracker', () => {
    it('stays silent when update-available never shows', () => {
        const tracker = createHomeNoticeDiagnosticsTracker(app);
        const now = app.bootedAt + 1_000;

        for (const kind of [
            'none',
            'saved-copy',
            'connection-stale',
            'update-required',
            'update-mismatch',
        ] as const) {
            expect(tracker.onSnapshot(snapshot({ kind, topCandidate: kind }), now)).toBeNull();
        }
        expect(
            tracker.onLayout(snapshot(), { heightDp: 65, widthDp: 400, yDp: 48 }, now),
        ).toBeNull();
        expect(tracker.onBannerUnmount(snapshot(), now)).toBeNull();
        expect(tracker.onNoticeUnmount(snapshot(), now)).toBeNull();
        expect(
            tracker.onSettled(snapshot(), { heightDp: 65, widthDp: 400, yDp: 48 }, now),
        ).toBeNull();
        expect(tracker.isActive()).toBe(false);
    });

    it('records shown, significant layout changes, and settled bounds', () => {
        const tracker = createHomeNoticeDiagnosticsTracker(app);
        const t0 = app.bootedAt + 1_000;

        expect(tracker.onSnapshot(snapshot({ kind: 'saved-copy' }), t0)).toBeNull();

        const shown = tracker.onSnapshot(updateAvailable(), t0 + 750);
        expect(shown).toMatchObject({
            seq: 1,
            event: 'shown',
            fromKind: 'saved-copy',
            toKind: 'update-available',
            elapsedMs: 1_750,
            sinceShownMs: 0,
            androidApiLevel: 36,
        });

        const initialLayout = tracker.onLayout(
            updateAvailable(),
            { heightDp: 65.4, widthDp: 400.2, yDp: 47.6 },
            t0 + 760,
        );
        expect(initialLayout).toMatchObject({
            seq: 2,
            event: 'layout',
            layoutHeightDp: 65,
            layoutWidthDp: 400,
            layoutYDp: 48,
        });

        // Jitter smaller than 4dp is ignored.
        expect(
            tracker.onLayout(updateAvailable(), { heightDp: 67, widthDp: 400, yDp: 50 }, t0 + 800),
        ).toBeNull();

        // Shift >= 4dp emits a new layout record.
        expect(
            tracker.onLayout(updateAvailable(), { heightDp: 67, widthDp: 400, yDp: 54 }, t0 + 850),
        ).toMatchObject({
            seq: 3,
            event: 'layout',
            layoutYDp: 54,
        });

        const settled = tracker.onSettled(
            updateAvailable({ hasLoaded: true, isSavedCopy: false }),
            { heightDp: 65, widthDp: 400, yDp: 54 },
            t0 + 1_400,
        );
        expect(settled).toMatchObject({
            seq: 4,
            event: 'settled',
            layoutHeightDp: 67,
            measuredHeightDp: 65,
            measuredWidthDp: 400,
            measuredYDp: 54,
        });
        // Settled fires at most once.
        expect(tracker.onSettled(updateAvailable(), null, t0 + 2_000)).toBeNull();
        expect(tracker.hasSettled()).toBe(true);
    });

    it('preserves a layout measurement that raced ahead of activation', () => {
        const tracker = createHomeNoticeDiagnosticsTracker(app);
        const t0 = app.bootedAt + 1_200;

        expect(
            tracker.onLayout(updateAvailable(), { heightDp: 64, widthDp: 390, yDp: 44 }, t0),
        ).toBeNull();
        expect(tracker.onSnapshot(updateAvailable(), t0 + 5)).toMatchObject({
            event: 'shown',
            layoutHeightDp: 64,
            layoutWidthDp: 390,
            layoutYDp: 44,
        });
    });

    it('reports unexpected hide, layout collapse, and unmounts without dismissal', () => {
        const tracker = createHomeNoticeDiagnosticsTracker(app);
        const t0 = app.bootedAt + 1_000;

        tracker.onSnapshot(updateAvailable(), t0);
        tracker.onLayout(updateAvailable(), { heightDp: 65, widthDp: 400, yDp: 48 }, t0 + 10);

        expect(
            tracker.onLayout(updateAvailable(), { heightDp: 0, widthDp: 400, yDp: 48 }, t0 + 375),
        ).toMatchObject({
            event: 'layout-collapsed',
            layoutHeightDp: 0,
            dismissedByPress: false,
        });

        expect(
            tracker.onBannerUnmount(updateAvailable({ isBannerMounted: false }), t0 + 376),
        ).toMatchObject({
            event: 'banner-unmounted',
            isBannerMounted: false,
        });

        expect(tracker.onNoticeUnmount(updateAvailable(), t0 + 377)).toMatchObject({
            event: 'notice-unmounted',
        });

        expect(
            tracker.onSnapshot(
                snapshot({ hasLoaded: true, isSavedCopy: false, kind: 'none' }),
                t0 + 380,
            ),
        ).toMatchObject({
            event: 'hidden',
            fromKind: 'update-available',
            toKind: 'none',
            dismissedByPress: false,
        });
    });

    it('marks user dismissal and suppresses unmount and settled alerts afterward', () => {
        const tracker = createHomeNoticeDiagnosticsTracker(app);
        const t0 = app.bootedAt + 1_000;

        tracker.onSnapshot(updateAvailable(), t0);
        expect(tracker.onDismissPress(updateAvailable(), t0 + 200)).toMatchObject({
            event: 'dismiss-pressed',
            dismissedByPress: true,
        });
        expect(
            tracker.onSnapshot(
                snapshot({ isDismissed: true, isSavedCopy: false, kind: 'none' }),
                t0 + 210,
            ),
        ).toMatchObject({
            event: 'hidden',
            fromKind: 'update-available',
            toKind: 'none',
            dismissedByPress: true,
        });
        expect(tracker.onBannerUnmount(snapshot(), t0 + 215)).toBeNull();
        expect(tracker.onNoticeUnmount(snapshot(), t0 + 216)).toBeNull();
        expect(tracker.onSettled(snapshot(), null, t0 + 500)).toBeNull();
        expect(tracker.isDismissedByPress()).toBe(true);
    });

    it('enforces max events, observation window, and clamps extreme coordinates and clocks', () => {
        const tracker = createHomeNoticeDiagnosticsTracker(app, {
            maxEvents: 3,
            observationWindowMs: 1_000,
        });
        const t0 = app.bootedAt + 500;

        const shown = tracker.onSnapshot(updateAvailable(), t0);
        expect(shown).not.toBeNull();
        // Out-of-range dp and backwards clock clamp cleanly.
        const layout = tracker.onLayout(
            updateAvailable(),
            { heightDp: 99_999, widthDp: -99_999, yDp: 50 },
            t0 - 10,
        );
        expect(layout).toMatchObject({
            sinceShownMs: 0,
            layoutHeightDp: 20_000,
            layoutWidthDp: -10_000,
        });
        expect(tracker.onSnapshot(snapshot({ kind: 'none' }), t0 + 10)).not.toBeNull();
        // Fourth event exceeds maxEvents.
        expect(tracker.onSnapshot(updateAvailable(), t0 + 20)).toBeNull();

        const windowTracker = createHomeNoticeDiagnosticsTracker(app, {
            maxEvents: HOME_NOTICE_DIAGNOSTICS_MAX_EVENTS,
            observationWindowMs: HOME_NOTICE_DIAGNOSTICS_WINDOW_MS,
        });
        windowTracker.onSnapshot(updateAvailable(), t0);
        expect(
            windowTracker.onSnapshot(
                snapshot({ kind: 'none' }),
                t0 + HOME_NOTICE_DIAGNOSTICS_WINDOW_MS + 1,
            ),
        ).toBeNull();
    });
});

describe('createHomeNoticeDiagnosticsQueue', () => {
    const sample = (seq: number): MobileReportHomeNoticeParameters => {
        const tracker = createHomeNoticeDiagnosticsTracker(app);
        const shown = tracker.onSnapshot(updateAvailable(), app.bootedAt + 1_000)!;
        return { ...shown, seq };
    };

    const flushPromises = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    it('drains sequentially in FIFO order and notifies subscribers', async () => {
        const queue = createHomeNoticeDiagnosticsQueue();
        const listener = vi.fn();
        const unsubscribe = queue.subscribe(listener);
        const sent: number[] = [];

        queue.enqueue(sample(1));
        queue.enqueue(sample(2));
        expect(listener).toHaveBeenCalledTimes(2);
        expect(queue.size()).toBe(2);

        queue.drain(async (item) => {
            sent.push(item.seq);
            await Promise.resolve();
        });
        await flushPromises();

        expect(sent).toEqual([1, 2]);
        expect(queue.size()).toBe(0);
        unsubscribe();
    });

    it('keeps the head on transient failure and drops it after max retries', async () => {
        const queue = createHomeNoticeDiagnosticsQueue(16, 1);
        queue.enqueue(sample(1));
        queue.enqueue(sample(2));

        const fail = vi.fn(() => Promise.reject(new Error('network blip')));
        queue.drain(fail);
        await flushPromises();
        expect(queue.size()).toBe(2);

        queue.drain(fail);
        await flushPromises();
        // Second failure exceeds maxRetriesPerEvent (1), so item 1 is dropped and item 2 stays.
        expect(queue.size()).toBe(1);

        const sent: number[] = [];
        queue.drain((item) => {
            sent.push(item.seq);
            return Promise.resolve(null);
        });
        await flushPromises();
        expect(sent).toEqual([2]);
        expect(queue.size()).toBe(0);
    });

    it('permanently disables and clears on permanent protocol errors', async () => {
        expect(isPermanentHomeNoticeReportError({ code: 'METHOD_NOT_FOUND' })).toBe(true);
        expect(isPermanentHomeNoticeReportError({ code: 'FORBIDDEN' })).toBe(true);
        expect(isPermanentHomeNoticeReportError({ code: 'INVALID_PARAMS' })).toBe(true);
        expect(isPermanentHomeNoticeReportError({ code: 'UNAVAILABLE' })).toBe(false);
        expect(isPermanentHomeNoticeReportError(new Error('offline'))).toBe(false);

        const queue = createHomeNoticeDiagnosticsQueue();
        queue.enqueue(sample(1));
        queue.enqueue(sample(2));

        queue.drain(() =>
            Promise.reject(Object.assign(new Error('not found'), { code: 'METHOD_NOT_FOUND' })),
        );
        await flushPromises();

        expect(queue.size()).toBe(0);
        expect(queue.enqueue(sample(3))).toBe(false);
    });
});
