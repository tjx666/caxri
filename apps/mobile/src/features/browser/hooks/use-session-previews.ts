import { useCallback, useMemo } from 'react';

import type { MobilePreviewTarget } from '@caxri/protocol';
import { useQuery } from '@tanstack/react-query';
import { router, useIsFocused } from 'expo-router';

import { useTranslation } from '../../../i18n';
import { useMobileClient } from '../../connection/mobile-client-provider';
import { isSessionPreviewObservable } from '../preview-availability';
import { pendingPreviewOpenStore } from '../preview-open-resolution';

/**
 * How often a visible Session re-reads its listening ports: soon enough that a dev server an Agent just started shows
 * up during a glance, rarely enough that `lsof` stays negligible on the computer.
 */
const PREVIEW_POLL_MS = 10_000;

/**
 * The local web servers of one Session that a `control` device can preview, and the action that opens one in the in-app
 * browser, passing `label` (`Preview · :5173`) as the browser route's page title. Other roles never ask: the Server
 * would refuse them. Nor does a Relay connection (`isSessionPreviewObservable`).
 */
export const useSessionPreviews = (
    sessionId: string,
    deviceRole: 'view' | 'reply' | 'control' | null,
) => {
    const { t } = useTranslation();
    const { connectionScopeKey, isForeground, request, route, status } = useMobileClient();
    const isFocused = useIsFocused();
    const queryKey = useMemo(
        () => ['mobile', 'preview', connectionScopeKey ?? 'unpaired', sessionId] as const,
        [connectionScopeKey, sessionId],
    );
    const isObservable = isSessionPreviewObservable({
        connectionScopeKey,
        deviceRole,
        isFocused,
        isForeground,
        route,
        status,
    });
    const query = useQuery({
        enabled: isObservable,
        gcTime: 60_000,
        networkMode: 'always',
        queryFn: () => request('mobile.preview.list', { sessionId }),
        queryKey,
        refetchInterval: isObservable ? PREVIEW_POLL_MS : false,
        refetchIntervalInBackground: false,
        refetchOnReconnect: true,
        refetchOnWindowFocus: false,
        retry: false,
    });
    /**
     * Pushes `/browser` immediately so the modal transition starts on the tap frame while `mobile.preview.open`
     * verifies the port and mints its proxy token in parallel.
     */
    const open = useCallback(
        (target: MobilePreviewTarget, options?: { onFailed?: () => void }): Promise<boolean> => {
            const label = t('browser.preview.pageLabel', { port: target.port });
            const previewOpenId = pendingPreviewOpenStore.start({
                dedupeKey: `${sessionId}:${target.port}`,
                onFailed: () => {
                    void query.refetch();
                    options?.onFailed?.();
                },
                open: () =>
                    request('mobile.preview.open', {
                        port: target.port,
                        sessionId,
                    }),
            });
            if (previewOpenId)
                router.push({ params: { label, previewOpenId }, pathname: '/browser' });
            return Promise.resolve(true);
        },
        [query, request, sessionId, t],
    );
    const targets: readonly MobilePreviewTarget[] = isObservable ? (query.data?.targets ?? []) : [];
    return {
        open,
        openingPort: null as number | null,
        targets,
    };
};
