import { useState } from 'react';

import { useMutation, useQueryClient } from '@tanstack/react-query';

import { usePolledQuery } from '../../../hooks/use-polled-query';
import { caxri } from '../../../lib/caxri';
import { caxriQueryKey } from '../../../queries/client';
import { LOCAL_TIME_ZONE } from '../usage-custom-range';

const REFRESH_INTERVAL_MS = 15_000;
const SCANNING_REFRESH_INTERVAL_MS = 2_000;

/**
 * Fetches and polls a single Session's dedicated Usage analysis report. Manual refreshes run through `useMutation` with
 * `forceRefresh: true` so the Server bypasses its freshness throttle only for this Session's transcripts.
 */
export function useSessionUsageReport(sessionId: string) {
    const queryClient = useQueryClient();
    const [isScanning, setIsScanning] = useState(false);
    const parameters = { sessionId, timeZone: LOCAL_TIME_ZONE };
    const query = usePolledQuery('usage.sessionReport', parameters, {
        label: 'Session usage report',
        intervalMs: isScanning ? SCANNING_REFRESH_INTERVAL_MS : REFRESH_INTERVAL_MS,
    });
    const isScanningNow = query.data?.coverage.isScanPending === true;
    if (isScanningNow !== isScanning) setIsScanning(isScanningNow);

    const refresh = useMutation({
        mutationFn: () =>
            caxri.request('usage.sessionReport', {
                sessionId,
                timeZone: LOCAL_TIME_ZONE,
                forceRefresh: true,
            }),
        onSuccess: (data) => {
            queryClient.setQueryData(caxriQueryKey('usage.sessionReport', parameters), data);
        },
    });

    return {
        query,
        forceRefresh: () => {
            if (!refresh.isPending) refresh.mutate();
        },
        isForceRefreshing: refresh.isPending,
        isRefreshError: refresh.isError,
        refreshError: refresh.error,
        refreshSubmittedAt: refresh.submittedAt,
    };
}
