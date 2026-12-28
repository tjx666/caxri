import type { MobileReportHomeNoticeParameters } from '@caxri/protocol';
import { logEventCatalog } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { describe, expect, it, vi } from 'vitest';

import { createMobileDiagnosticsReports } from '../diagnostics-reports';

const exitReport = {
    reason: 'crash',
    exitedAt: 1_790_000_000_000,
    exceptionClass: 'java.lang.OutOfMemoryError',
    appVersion: '0.0.150',
    buildNumber: 150,
} as const;

const homeNoticeReport: MobileReportHomeNoticeParameters = {
    bootedAt: 1_790_000_000_000,
    seq: 1,
    event: 'shown',
    elapsedMs: 1_750,
    sinceShownMs: 0,
    fromKind: 'saved-copy',
    toKind: 'update-available',
    topCandidate: 'update-available',
    connection: 'none',
    connectionStatus: 'connected',
    connectionEpoch: 1,
    route: 'relay',
    isFresh: true,
    isForeground: true,
    isListVisible: true,
    isListErrorShown: false,
    isSavedCopy: true,
    hasLoaded: false,
    updateCheckStatus: 'available',
    updatePhase: 'idle',
    hasUpdate: true,
    updateVersionCode: 224,
    isDismissed: false,
    dismissedByPress: false,
    isBannerMounted: true,
    layoutHeightDp: 65,
    layoutWidthDp: 400,
    layoutYDp: 48,
    measuredHeightDp: null,
    measuredWidthDp: null,
    measuredYDp: null,
    noticeMountCount: 1,
    appVersion: '0.0.221',
    buildNumber: 221,
};

describe('createMobileDiagnosticsReports', () => {
    it("logs each device's exit once, even when a lost reply makes the phone repeat it", () => {
        const write = vi.fn();
        const reports = createMobileDiagnosticsReports({ write });

        expect(
            reports.invoke('device-1', {
                method: 'mobile.diagnostics.reportExit',
                params: exitReport,
            }),
        ).toBeNull();
        reports.invoke('device-1', {
            method: 'mobile.diagnostics.reportExit',
            params: exitReport,
        });
        reports.invoke('device-2', {
            method: 'mobile.diagnostics.reportExit',
            params: exitReport,
        });
        reports.invoke('device-1', {
            method: 'mobile.diagnostics.reportExit',
            params: { ...exitReport, reason: 'anr', exitedAt: exitReport.exitedAt + 1 },
        });
        // An older exit arriving late never replaces the newer one.
        reports.invoke('device-1', {
            method: 'mobile.diagnostics.reportExit',
            params: { ...exitReport, exitedAt: exitReport.exitedAt - 1 },
        });

        expect(write.mock.calls).toEqual([
            [
                'warn',
                logEventCatalog.mobileGateway.previousExit,
                { fields: { deviceId: 'device-1', ...exitReport } },
            ],
            [
                'warn',
                logEventCatalog.mobileGateway.previousExit,
                { fields: { deviceId: 'device-2', ...exitReport } },
            ],
            [
                'warn',
                logEventCatalog.mobileGateway.previousExit,
                {
                    fields: {
                        deviceId: 'device-1',
                        ...exitReport,
                        reason: 'anr',
                        exitedAt: exitReport.exitedAt + 1,
                    },
                },
            ],
        ]);
    });

    it('omits the exception class when the phone recorded none', () => {
        const write = vi.fn();
        const withoutClass = {
            reason: exitReport.reason,
            exitedAt: exitReport.exitedAt,
            appVersion: exitReport.appVersion,
            buildNumber: exitReport.buildNumber,
        };
        createMobileDiagnosticsReports({ write }).invoke('device-1', {
            method: 'mobile.diagnostics.reportExit',
            params: { ...withoutClass, reason: 'low-memory' },
        });

        expect(write.mock.calls[0]?.[2]).toEqual({
            fields: { deviceId: 'device-1', ...withoutClass, reason: 'low-memory' },
        });
    });

    it('deduplicates (bootedAt, seq) per device and resets seq on a newer boot', () => {
        const write = vi.fn<StructuredLogger['write']>();
        const reports = createMobileDiagnosticsReports({ write });

        expect(
            reports.invoke('device-1', {
                method: 'mobile.diagnostics.reportHomeNotice',
                params: homeNoticeReport,
            }),
        ).toBeNull();
        // Duplicate seq in same boot is dropped.
        reports.invoke('device-1', {
            method: 'mobile.diagnostics.reportHomeNotice',
            params: homeNoticeReport,
        });
        // Older boot arriving late is dropped.
        reports.invoke('device-1', {
            method: 'mobile.diagnostics.reportHomeNotice',
            params: { ...homeNoticeReport, bootedAt: homeNoticeReport.bootedAt - 1, seq: 2 },
        });
        // Higher seq in same boot is logged.
        reports.invoke('device-1', {
            method: 'mobile.diagnostics.reportHomeNotice',
            params: { ...homeNoticeReport, seq: 2, event: 'layout' },
        });
        // Newer boot resets seq back to 1.
        reports.invoke('device-1', {
            method: 'mobile.diagnostics.reportHomeNotice',
            params: { ...homeNoticeReport, bootedAt: homeNoticeReport.bootedAt + 100, seq: 1 },
        });

        expect(write).toHaveBeenCalledTimes(3);
        expect(write.mock.calls.map((call) => [call[0], call[1], call[2]?.fields?.seq])).toEqual([
            ['info', logEventCatalog.mobileGateway.homeNotice, 1],
            ['info', logEventCatalog.mobileGateway.homeNotice, 2],
            ['info', logEventCatalog.mobileGateway.homeNotice, 1],
        ]);
    });

    it('caps home-notice records per device for a Server lifetime', () => {
        const write = vi.fn();
        const reports = createMobileDiagnosticsReports({ write });

        for (let index = 0; index < 140; index += 1) {
            reports.invoke('device-1', {
                method: 'mobile.diagnostics.reportHomeNotice',
                params: {
                    ...homeNoticeReport,
                    bootedAt: homeNoticeReport.bootedAt + index,
                    seq: 1,
                },
            });
        }
        expect(write).toHaveBeenCalledTimes(128);

        // Another device keeps its own cap.
        reports.invoke('device-2', {
            method: 'mobile.diagnostics.reportHomeNotice',
            params: homeNoticeReport,
        });
        expect(write).toHaveBeenCalledTimes(129);
    });

    it('classifies healthy transitions as info and anomalous ones as warn', () => {
        const cases: Array<{
            expected: 'info' | 'warn';
            patch: Partial<MobileReportHomeNoticeParameters>;
        }> = [
            { expected: 'info', patch: { event: 'shown' } },
            { expected: 'info', patch: { event: 'layout' } },
            { expected: 'info', patch: { event: 'dismiss-pressed', dismissedByPress: true } },
            {
                expected: 'info',
                patch: {
                    event: 'hidden',
                    fromKind: 'update-available',
                    toKind: 'none',
                    dismissedByPress: true,
                },
            },
            {
                expected: 'info',
                patch: {
                    event: 'settled',
                    isBannerMounted: true,
                    layoutHeightDp: 65,
                    measuredHeightDp: 65,
                },
            },
            {
                expected: 'warn',
                patch: {
                    event: 'hidden',
                    fromKind: 'update-available',
                    toKind: 'none',
                    dismissedByPress: false,
                },
            },
            { expected: 'warn', patch: { event: 'layout-collapsed', layoutHeightDp: 0 } },
            { expected: 'warn', patch: { event: 'banner-unmounted', isBannerMounted: false } },
            { expected: 'warn', patch: { event: 'notice-unmounted', isBannerMounted: false } },
            { expected: 'warn', patch: { event: 'settled', isBannerMounted: false } },
            { expected: 'warn', patch: { event: 'settled', layoutHeightDp: 0 } },
            { expected: 'warn', patch: { event: 'settled', measuredHeightDp: 0 } },
        ];

        for (const [index, entry] of cases.entries()) {
            const write = vi.fn();
            createMobileDiagnosticsReports({ write }).invoke('device-1', {
                method: 'mobile.diagnostics.reportHomeNotice',
                params: { ...homeNoticeReport, seq: index + 1, ...entry.patch },
            });
            expect(write.mock.calls[0]?.[0], JSON.stringify(entry.patch)).toBe(entry.expected);
        }
    });

    it('omits androidApiLevel when absent and includes it when provided', () => {
        const write = vi.fn<StructuredLogger['write']>();
        const reports = createMobileDiagnosticsReports({ write });

        reports.invoke('device-1', {
            method: 'mobile.diagnostics.reportHomeNotice',
            params: homeNoticeReport,
        });
        reports.invoke('device-1', {
            method: 'mobile.diagnostics.reportHomeNotice',
            params: { ...homeNoticeReport, seq: 2, androidApiLevel: 36 },
        });

        expect(write.mock.calls[0]?.[2]?.fields).not.toHaveProperty('androidApiLevel');
        expect(write.mock.calls[1]?.[2]?.fields?.androidApiLevel).toBe(36);
    });
});
