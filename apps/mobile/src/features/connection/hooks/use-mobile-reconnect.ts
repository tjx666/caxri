import type { RefObject } from 'react';
import { useCallback, useEffect, useRef } from 'react';

import type { MobileClientCloseReason } from '@caxri/mobile-transport';

import type { MobileConnectionStatus } from '../connection-state';
import { jitteredReconnectDelay } from '../connection-state';
import type { CredentialLoadResult } from '../credential-load';
import type { MobileCredential, MobileCredentialStore } from '../credential-store';
import { DIRECT_ROUTE_GRACE_MS } from '../gateway-routes';
import type { MobileGatewayConnection } from '../mobile-gateway-connection';
import {
    hedgeSuspectConnection,
    manualRetryAction,
    reconnectWaitForAttempt,
    runReconnectAttempt,
} from '../reconnect-lifecycle';

export const shouldScheduleMobileReconnect = (
    credential: MobileCredential | null,
    status: MobileConnectionStatus,
    isForeground = true,
): credential is MobileCredential => credential !== null && status === 'stale' && isForeground;

export const useMobileReconnect = ({
    connect,
    credential,
    isForeground,
    onConnected,
    onFailed,
    retryToken,
    retryAttempt,
    status,
}: {
    connect: (
        credential: MobileCredential,
        signal?: AbortSignal,
    ) => Promise<MobileGatewayConnection>;
    credential: MobileCredential | null;
    isForeground: boolean;
    onConnected: (connection: MobileGatewayConnection) => void;
    onFailed: (error: unknown) => void;
    retryToken: number;
    retryAttempt: number;
    status: MobileConnectionStatus;
}): void => {
    useEffect(() => {
        if (!shouldScheduleMobileReconnect(credential, status, isForeground)) return;
        let isActive = true;
        const controller = new AbortController();
        const timer = setTimeout(
            () => {
                void runReconnectAttempt({
                    connect: (signal) => connect(credential, signal),
                    isActive: () => isActive,
                    onConnected,
                    onFailed,
                    signal: controller.signal,
                });
            },
            reconnectWaitForAttempt(retryAttempt, jitteredReconnectDelay),
        );
        return () => {
            isActive = false;
            controller.abort();
            clearTimeout(timer);
        };
    }, [
        connect,
        credential,
        isForeground,
        onConnected,
        onFailed,
        retryAttempt,
        retryToken,
        status,
    ]);
};

/**
 * Builds the route-upgrade and suspect-connection hedge runners so `useMobileClientController` stays below the
 * source-size ratchet without re-binding termination listeners on every render.
 */
export const useMobileRecoveryActions = ({
    acceptReconnection,
    appStateRef,
    connection,
    credentialReference,
    isHedging,
    onHedgeChange,
    reconnect,
    recordRouteUpgrade,
    setStatus,
}: {
    acceptReconnection: (
        next: MobileGatewayConnection,
        replacedReason?: MobileClientCloseReason,
    ) => void;
    appStateRef: RefObject<string | null | undefined>;
    connection: RefObject<MobileGatewayConnection | null>;
    credentialReference: RefObject<MobileCredential | null>;
    isHedging: (suspect: MobileGatewayConnection) => boolean;
    onHedgeChange: (suspect: MobileGatewayConnection | null) => void;
    reconnect: (
        credential: MobileCredential,
        options?: { directGraceMs?: number; directOnly?: boolean; signal?: AbortSignal },
    ) => Promise<MobileGatewayConnection>;
    recordRouteUpgrade: () => void;
    setStatus: (status: MobileConnectionStatus) => void;
}): {
    abortRecoveryActions: () => void;
    runRouteUpgrade: (source: MobileGatewayConnection) => void;
    runSuspectHedge: (suspect: MobileGatewayConnection) => void;
} => {
    const routeUpgradeController = useRef<AbortController | null>(null);
    const hedgeController = useRef<AbortController | null>(null);
    const abortRecoveryActions = useCallback(() => {
        routeUpgradeController.current?.abort();
        routeUpgradeController.current = null;
        hedgeController.current?.abort();
        hedgeController.current = null;
    }, []);
    const runRouteUpgrade = useCallback(
        (source: MobileGatewayConnection) => {
            const stored = credentialReference.current;
            if (
                !stored ||
                appStateRef.current !== 'active' ||
                connection.current !== source ||
                routeUpgradeController.current ||
                source.hasOutstandingMutation()
            )
                return;
            const controller = new AbortController();
            routeUpgradeController.current = controller;
            void (async () => {
                try {
                    // Make-before-break: keep Relay live until the direct socket confirms `ready`.
                    const next = await reconnect(stored, {
                        directGraceMs: DIRECT_ROUTE_GRACE_MS,
                        directOnly: true,
                        signal: controller.signal,
                    });
                    try {
                        await next.waitForReady();
                    } catch (error) {
                        next.close('superseded');
                        throw error;
                    }
                    if (
                        controller.signal.aborted ||
                        appStateRef.current !== 'active' ||
                        credentialReference.current !== stored
                    ) {
                        next.close('superseded');
                        return;
                    }
                    if (connection.current === source && !source.hasOutstandingMutation()) {
                        recordRouteUpgrade();
                        acceptReconnection(next, 'route-upgrade');
                        return;
                    }
                    if (connection.current === null) {
                        acceptReconnection(next, 'route-upgrade');
                        return;
                    }
                    next.close('superseded');
                    if (connection.current === source) source.resumeDirectRouteProbe();
                } catch {
                    if (
                        !controller.signal.aborted &&
                        connection.current === source &&
                        credentialReference.current === stored
                    )
                        source.resumeDirectRouteProbe();
                } finally {
                    if (routeUpgradeController.current === controller)
                        routeUpgradeController.current = null;
                }
            })();
        },
        [
            acceptReconnection,
            appStateRef,
            connection,
            credentialReference,
            reconnect,
            recordRouteUpgrade,
        ],
    );
    const runSuspectHedge = useCallback(
        (suspect: MobileGatewayConnection) => {
            const stored = credentialReference.current;
            if (!stored || isHedging(suspect)) return;
            const controller = new AbortController();
            hedgeController.current = controller;
            onHedgeChange(suspect);
            void hedgeSuspectConnection({
                connect: (signal) => reconnect(stored, { signal }),
                // A suspect that ended meanwhile leaves the slot empty, and the replacement is still wanted then. A
                // mutation started during the dial keeps the suspect, so swapping never leaves its outcome unknown.
                isCurrent: () =>
                    credentialReference.current === stored &&
                    (connection.current === null ||
                        (connection.current === suspect && !suspect.hasOutstandingMutation())),
                onReplaced: (next) => acceptReconnection(next, 'probe-failed'),
                signal: controller.signal,
                suspect,
            }).then((outcome) => {
                if (hedgeController.current === controller) hedgeController.current = null;
                const wasHedging = isHedging(suspect);
                if (wasHedging) onHedgeChange(null);
                // If the suspect ended mid-hedge and the hedge itself failed, hand back to `useMobileReconnect` only
                // while this pairing is still active (never overwrite `revoked`, `unpaired`, or a new `pair()`).
                if (
                    wasHedging &&
                    outcome === 'kept' &&
                    connection.current === null &&
                    credentialReference.current === stored &&
                    !controller.signal.aborted
                )
                    setStatus('stale');
            });
        },
        [
            acceptReconnection,
            connection,
            credentialReference,
            isHedging,
            onHedgeChange,
            reconnect,
            setStatus,
        ],
    );
    return { abortRecoveryActions, runRouteUpgrade, runSuspectHedge };
};

/**
 * Handles manual reconnect requests without losing in-flight mutations or leaving an idle socket open.
 */
export const useManualRetry = ({
    credential,
    currentConnection,
    deferRestart,
    restartConnection,
    setRetryAttempt,
    setRetryToken,
    setStatus,
    status,
}: {
    credential: MobileCredential | null;
    currentConnection: () => MobileGatewayConnection | null;
    deferRestart: () => void;
    restartConnection: (reason: MobileClientCloseReason) => void;
    setRetryAttempt: (attempt: number) => void;
    setRetryToken: (updater: (token: number) => number) => void;
    setStatus: (status: MobileConnectionStatus) => void;
    status: MobileConnectionStatus;
}): (() => void) =>
    useCallback((): void => {
        const current = currentConnection();
        const action = manualRetryAction({
            hasConnection: current !== null,
            hasCredential: credential !== null,
            hasOutstandingMutation: current?.hasOutstandingMutation() ?? false,
            status,
        });
        if (action === 'ignore') return;
        if (action === 'defer') {
            deferRestart();
            return;
        }
        if (action === 'restart') {
            restartConnection('network-reconnect');
            return;
        }
        setRetryAttempt(0);
        setRetryToken((token) => token + 1);
        setStatus('stale');
    }, [
        credential,
        currentConnection,
        deferRestart,
        restartConnection,
        setRetryAttempt,
        setRetryToken,
        setStatus,
        status,
    ]);

/**
 * Loads the saved mobile credential on mount (and on manual storage-error retry), invalidating pairing attempts and
 * closing any live socket when unmounted.
 */
export const useStoredCredentialLoad = ({
    attempt,
    loadCredential,
    pairingAttempts,
    readCache,
    replaceConnection,
    setCredential,
    setStatus,
    store,
}: {
    attempt: number;
    loadCredential: (
        store: Pick<MobileCredentialStore, 'load'>,
        readCache: { clear(): void },
    ) => Promise<CredentialLoadResult>;
    pairingAttempts: { invalidate(): void };
    readCache: { clear(): void };
    replaceConnection: (next: null, reason: MobileClientCloseReason) => void;
    setCredential: (credential: MobileCredential | null) => void;
    setStatus: (status: MobileConnectionStatus) => void;
    store: Pick<MobileCredentialStore, 'load'>;
}): void => {
    useEffect(() => {
        let isActive = true;
        void loadCredential(store, readCache).then((result) => {
            if (!isActive) return;
            if (result.kind === 'storage-error') {
                setStatus('storage-error');
                return;
            }
            setCredential(result.credential);
            setStatus(result.credential ? 'stale' : 'unpaired');
        });
        return () => {
            isActive = false;
            pairingAttempts.invalidate();
            replaceConnection(null, 'unmounted');
        };
    }, [
        attempt,
        loadCredential,
        pairingAttempts,
        readCache,
        replaceConnection,
        setCredential,
        setStatus,
        store,
    ]);
};
