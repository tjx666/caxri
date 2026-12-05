import type { RefObject } from 'react';
import { useCallback, useEffect } from 'react';

import type { MobileClientCloseReason } from '@caxri/mobile-transport';

import type { MobileConnectionStatus } from './connection-state';
import { jitteredReconnectDelay } from './connection-state';
import type { MobileCredential } from './credential-store';
import { DIRECT_ROUTE_GRACE_MS } from './gateway-routes';
import type { MobileGatewayConnection } from './mobile-gateway-connection';
import {
    hedgeSuspectConnection,
    reconnectWaitForAttempt,
    runReconnectAttempt,
} from './reconnect-lifecycle';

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
    connection,
    credentialReference,
    isHedging,
    onHedgeChange,
    reconnect,
    rejectReconnection,
    setStatus,
}: {
    acceptReconnection: (
        next: MobileGatewayConnection,
        replacedReason?: MobileClientCloseReason,
    ) => void;
    connection: RefObject<MobileGatewayConnection | null>;
    credentialReference: RefObject<MobileCredential | null>;
    isHedging: (suspect: MobileGatewayConnection) => boolean;
    onHedgeChange: (suspect: MobileGatewayConnection | null) => void;
    reconnect: (
        credential: MobileCredential,
        options?: { directGraceMs?: number; signal?: AbortSignal },
    ) => Promise<MobileGatewayConnection>;
    rejectReconnection: (error: unknown) => void;
    setStatus: (status: MobileConnectionStatus) => void;
}): {
    runRouteUpgrade: () => void;
    runSuspectHedge: (suspect: MobileGatewayConnection) => void;
} => {
    const runRouteUpgrade = useCallback(() => {
        const stored = credentialReference.current;
        if (!stored) return;
        void runReconnectAttempt({
            // The direct-route probe just confirmed a direct path; give it the full grace instead of the 300 ms
            // Relay-last hint so a Tailscale direct socket is not beaten back by the Relay.
            connect: (signal) =>
                reconnect(stored, { directGraceMs: DIRECT_ROUTE_GRACE_MS, signal }),
            // A newer connection, a reset, or a forgotten pairing makes this hand-over obsolete.
            isActive: () => connection.current === null && credentialReference.current === stored,
            onConnected: acceptReconnection,
            onFailed: rejectReconnection,
        });
    }, [acceptReconnection, connection, credentialReference, reconnect, rejectReconnection]);
    const runSuspectHedge = useCallback(
        (suspect: MobileGatewayConnection) => {
            const stored = credentialReference.current;
            if (!stored || isHedging(suspect)) return;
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
                suspect,
            }).then((outcome) => {
                const wasHedging = isHedging(suspect);
                if (wasHedging) onHedgeChange(null);
                // If the suspect ended mid-hedge and the hedge itself failed, hand back to `useMobileReconnect` only
                // while this pairing is still active (never overwrite `revoked`, `unpaired`, or a new `pair()`).
                if (
                    wasHedging &&
                    outcome === 'kept' &&
                    connection.current === null &&
                    credentialReference.current === stored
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
    return { runRouteUpgrade, runSuspectHedge };
};
