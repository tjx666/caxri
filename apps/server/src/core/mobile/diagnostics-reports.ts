import type { MobileReportExitParameters, MobileReportHomeNoticeParameters } from '@caxri/protocol';
import { logEventCatalog } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';

import type { MobileControlRequest } from './access-controller-contract';

type MobileDiagnosticsRequest = Extract<
    MobileControlRequest,
    { method: 'mobile.diagnostics.reportExit' | 'mobile.diagnostics.reportHomeNotice' }
>;

interface DeviceHomeNoticeState {
    bootedAt: number;
    lastSeq: number;
    totalLogged: number;
}

const MAX_HOME_NOTICE_REPORTS_PER_DEVICE = 128;

const isAnomalousHomeNotice = (report: MobileReportHomeNoticeParameters): boolean => {
    switch (report.event) {
        case 'layout-collapsed':
        case 'banner-unmounted':
        case 'notice-unmounted':
            return true;
        case 'hidden':
            return report.fromKind === 'update-available' && !report.dismissedByPress;
        case 'settled':
            return (
                !report.isBannerMounted ||
                report.layoutHeightDp === 0 ||
                report.measuredHeightDp === 0
            );
        case 'shown':
        case 'layout':
        case 'dismiss-pressed':
            return false;
    }
};

/**
 * Records diagnostics a paired phone reports about itself: previous abnormal exits (deduplicated by latest exit time
 * per device) and Session home update-banner transitions (deduplicated by `(bootedAt, seq)` and capped per device for
 * this Server lifetime).
 */
export const createMobileDiagnosticsReports = (
    logger: Pick<StructuredLogger, 'write'> | undefined,
) => {
    const latestExitByDevice = new Map<string, number>();
    const homeNoticeByDevice = new Map<string, DeviceHomeNoticeState>();

    const recordExit = (deviceId: string, report: MobileReportExitParameters): null => {
        if ((latestExitByDevice.get(deviceId) ?? 0) >= report.exitedAt) return null;
        latestExitByDevice.set(deviceId, report.exitedAt);
        logger?.write('warn', logEventCatalog.mobileGateway.previousExit, {
            fields: {
                deviceId,
                reason: report.reason,
                exitedAt: report.exitedAt,
                appVersion: report.appVersion,
                buildNumber: report.buildNumber,
                ...(report.exceptionClass && { exceptionClass: report.exceptionClass }),
            },
        });
        return null;
    };

    const recordHomeNotice = (deviceId: string, report: MobileReportHomeNoticeParameters): null => {
        const state = homeNoticeByDevice.get(deviceId);
        if (state && report.bootedAt < state.bootedAt) return null;
        if (state && report.bootedAt === state.bootedAt && report.seq <= state.lastSeq) return null;
        if (state && state.totalLogged >= MAX_HOME_NOTICE_REPORTS_PER_DEVICE) return null;
        homeNoticeByDevice.set(deviceId, {
            bootedAt: report.bootedAt,
            lastSeq: report.seq,
            totalLogged: (state?.totalLogged ?? 0) + 1,
        });
        const { androidApiLevel, ...reportFields } = report;
        logger?.write(
            isAnomalousHomeNotice(report) ? 'warn' : 'info',
            logEventCatalog.mobileGateway.homeNotice,
            {
                fields: {
                    deviceId,
                    ...reportFields,
                    ...(androidApiLevel !== undefined && { androidApiLevel }),
                },
            },
        );
        return null;
    };

    return {
        invoke: (deviceId: string, request: MobileDiagnosticsRequest): null =>
            request.method === 'mobile.diagnostics.reportExit'
                ? recordExit(deviceId, request.params)
                : recordHomeNotice(deviceId, request.params),
    };
};
