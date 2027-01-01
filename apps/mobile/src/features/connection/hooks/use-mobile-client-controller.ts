import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';

import type { MobileClientCloseReason, MobileSubscriptionResource } from '@caxri/mobile-transport';
import type { CaxriMethod, MethodResult, ParametersArgument } from '@caxri/protocol';
import * as Device from 'expo-device';

import { resetMobileHtmlRenderState } from '../../agent-chat/html-renders/inline-pool';
import { pendingPreviewOpenStore } from '../../browser/preview-open-resolution';
import { useReadCache } from '../../read-cache/read-cache-context';
import type { MobileConnectionStatus } from '../connection-state';
import { loadMobileCredentialAtStart } from '../credential-load';
import type { MobileCredential } from '../credential-store';
import { expoMobileCredentialStore } from '../expo-credential-store';
import { expoMobileGatewayRuntime } from '../expo-mobile-gateway-runtime';
import type { MobileGatewayRouteKind } from '../gateway-routes';
import type { MobileClientContextValue } from '../mobile-client-context-value';
import type { MobileSubscriptionListener } from '../mobile-frame-router';
import {
    MobileReconnectError,
    MobileVersionMismatchError,
    pairMobileGateway,
    reconnectMobileGateway,
} from '../mobile-gateway-client';
import type {
    MobileGatewayConnection,
    MobileGatewaySubscriptionHandle,
} from '../mobile-gateway-connection';
import { acquireMobileSubscription } from '../mobile-subscription-lease';
import { createPairingAttemptOwner } from '../pairing-attempt';
import {
    countWhileDialing,
    observeMobileConnectionTermination,
    requestFailureAction,
    retryAttemptAfterConnectionEnded,
    terminationOutcome,
} from '../reconnect-lifecycle';
import { recoverMobileUpdate } from '../recover-mobile-update';
import type { MobileRelayFailureKind } from '../relay-failure';
import { relayFailureKindOf } from '../relay-failure';
import { createMobileConnectionTelemetryStore, useConnectionLifecycleEffects } from '../telemetry';
import {
    useManualRetry,
    useMobileReconnect,
    useMobileRecoveryActions,
    useStoredCredentialLoad,
} from './use-mobile-reconnect';
import { useRoutePreference } from './use-route-preference';

const emptyDirectAddresses: readonly string[] = [];

export const useMobileClientController = (): MobileClientContextValue => {
    const [credential, setCredential] = useState<MobileCredential | null>(null);
    const [telemetry] = useState(() => createMobileConnectionTelemetryStore());
    const [connectionEpoch, setConnectionEpoch] = useState(0);
    // Authenticated output can arrive every frame; only the freshness clock samples this value.
    const lastSeenAt = useRef<number | null>(null);
    const getLastSeenAt = useCallback(() => lastSeenAt.current, []);
    const setLastSeenAt = useCallback((value: number | null): void => {
        lastSeenAt.current = value;
    }, []);
    const [retryAttempt, setRetryAttempt] = useState(0);
    const [retryToken, setRetryToken] = useState(0);
    const [credentialLoadAttempt, setCredentialLoadAttempt] = useState(0);
    const [status, setStatus] = useState<MobileConnectionStatus>('booting');
    const [isDesktopNewer, setIsDesktopNewer] = useState(false);
    const [relayFailure, setRelayFailure] = useState<MobileRelayFailureKind | null>(null);
    const [isForeground, setIsForeground] = useState(AppState.currentState === 'active');
    const connection = useRef<MobileGatewayConnection | null>(null);
    const [route, setRoute] = useState<MobileGatewayRouteKind | null>(null);
    const [pairingAttempts] = useState(createPairingAttemptOwner);
    const backgroundedAt = useRef<number | null>(null);
    const appState = useRef(AppState.currentState);
    const activeProbe = useRef<MobileGatewayConnection | null>(null);
    const deferredForegroundReconnect = useRef(false);
    const deferredNetworkWake = useRef(false);
    const removeTerminationListener = useRef<() => void>(() => {});
    const removeObservationListener = useRef<() => void>(() => {});
    const removeRouteUpgradeListener = useRef<() => void>(() => {});
    const detachTelemetry = useRef<() => void>(() => {});
    const startRouteUpgrade = useRef<(source: MobileGatewayConnection) => void>(() => {});
    const hedgeSuspect = useRef<(suspect: MobileGatewayConnection) => void>(() => {});
    const abortRecovery = useRef<() => void>(() => {});
    const hedgingSuspect = useRef<MobileGatewayConnection | null>(null);
    const readCache = useReadCache();

    /**
     * When the current connection was adopted, so its end can tell a stable connection from a reconnect loop.
     */
    const connectedAt = useRef(0);
    const backOffAfterConnectionEnded = useCallback((): void => {
        const endedAt = Date.now();
        setRetryAttempt((attempt) =>
            retryAttemptAfterConnectionEnded(attempt, connectedAt.current, endedAt),
        );
    }, []);

    const replaceConnection = useCallback(
        (next: MobileGatewayConnection | null, reason: MobileClientCloseReason): void => {
            removeTerminationListener.current();
            removeTerminationListener.current = () => {};
            removeObservationListener.current();
            removeObservationListener.current = () => {};
            removeRouteUpgradeListener.current();
            removeRouteUpgradeListener.current = () => {};
            detachTelemetry.current();
            detachTelemetry.current = () => {};
            if (connection.current !== next) {
                connection.current?.close(reason);
                activeProbe.current = null;
                deferredForegroundReconnect.current = false;
                deferredNetworkWake.current = false;
            }
            connection.current = next;
            setRoute(next?.route ?? null);
        },
        [],
    );

    /**
     * Drops the live connection and dials a fresh one at once, resetting the backoff: a foreground return, a network
     * change, or a new connection method. `reason` is the close code the Server logs.
     */
    const restartConnection = useCallback(
        (reason: MobileClientCloseReason): void => {
            abortRecovery.current();
            telemetry.recordReconnecting(reason);
            replaceConnection(null, reason);
            setLastSeenAt(null);
            setRetryAttempt(0);
            setRetryToken((token) => token + 1);
            setStatus('stale');
        },
        [replaceConnection, setLastSeenAt, telemetry],
    );

    const probeCurrentConnection = useCallback(
        (current: MobileGatewayConnection): void => {
            if (activeProbe.current === current) return;
            if (current.hasOutstandingMutation()) {
                deferredNetworkWake.current = true;
                return;
            }
            activeProbe.current = current;
            void current
                .probe()
                .then(() => {
                    if (connection.current === current) setLastSeenAt(Date.now());
                })
                .catch(() => {
                    if (connection.current !== current || appState.current !== 'active') return;
                    if (current.hasOutstandingMutation()) {
                        deferredNetworkWake.current = true;
                        return;
                    }
                    hedgeSuspect.current(current);
                })
                .finally(() => {
                    if (activeProbe.current === current) activeProbe.current = null;
                });
        },
        [setLastSeenAt],
    );

    const probeAndHedgeCurrentConnection = useCallback(
        (current: MobileGatewayConnection): void => {
            probeCurrentConnection(current);
            if (connection.current === current && !current.hasOutstandingMutation())
                hedgeSuspect.current(current);
        },
        [probeCurrentConnection],
    );

    const adoptConnection = useCallback(
        (
            next: MobileGatewayConnection,
            replacedReason: MobileClientCloseReason = 'superseded',
        ): boolean => {
            replaceConnection(next, replacedReason);
            connectedAt.current = Date.now();
            next.setForeground(appState.current === 'active');
            removeObservationListener.current = next.onObservation(() => {
                if (connection.current === next) setLastSeenAt(Date.now());
            });
            removeRouteUpgradeListener.current = next.onRouteUpgrade(() => {
                if (connection.current === next) startRouteUpgrade.current(next);
            });
            const observation = observeMobileConnectionTermination(next, (reason) => {
                if (connection.current !== next) return;
                // Already terminated, so this close sends nothing; the reason only satisfies the signature.
                replaceConnection(null, 'superseded');
                const outcome = terminationOutcome(reason);
                if (outcome.kind === 'route-upgrade') return;
                setLastSeenAt(null);
                backOffAfterConnectionEnded();
                if (outcome.kind === 'revoked') {
                    // The saved copy belongs to the revoked pairing; nothing of it stays on the phone.
                    hedgingSuspect.current = null;
                    readCache.clear();
                    setCredential(null);
                    setStatus('revoked');
                } else if (hedgingSuspect.current === next) {
                    setStatus('connecting');
                } else setStatus('stale');
            });
            removeTerminationListener.current = observation.unsubscribe;
            if (!observation.didTerminate) {
                telemetry.recordConnected({
                    route: next.route,
                    endpoint: next.endpoint,
                    handshake: next.handshakeTiming,
                });
                detachTelemetry.current = next.attachTelemetry(telemetry);
                setConnectionEpoch((epoch) => epoch + 1);
            }
            return !observation.didTerminate;
        },
        [backOffAfterConnectionEnded, readCache, replaceConnection, setLastSeenAt, telemetry],
    );

    useStoredCredentialLoad({
        attempt: credentialLoadAttempt,
        loadCredential: loadMobileCredentialAtStart,
        pairingAttempts,
        readCache,
        replaceConnection,
        setCredential,
        setStatus,
        store: expoMobileCredentialStore,
    });

    const dialingReconnects = useRef(0);
    const reconnect = useCallback(
        (
            storedCredential: MobileCredential,
            options?: { directGraceMs?: number; directOnly?: boolean; signal?: AbortSignal },
        ) =>
            countWhileDialing(dialingReconnects, () =>
                reconnectMobileGateway(
                    storedCredential,
                    expoMobileGatewayRuntime,
                    expoMobileCredentialStore,
                    options,
                ),
            ),
        [],
    );
    const acceptReconnection = useCallback(
        (next: MobileGatewayConnection, replacedReason?: MobileClientCloseReason): void => {
            if (!adoptConnection(next, replacedReason)) return;
            setLastSeenAt(Date.now());
            setRelayFailure(null);
            // The attempt count survives until this connection proves stable; see `retryAttemptAfterConnectionEnded`.
            setStatus('connected');
        },
        [adoptConnection, setLastSeenAt],
    );
    const rejectReconnection = useCallback(
        (error: unknown): void => {
            if (error instanceof MobileVersionMismatchError) {
                telemetry.recordFailed('version-mismatch');
                setRetryAttempt(0);
                setIsDesktopNewer(error.isDesktopNewer);
                setStatus('version-mismatch');
                return;
            }
            if (error instanceof MobileReconnectError) {
                telemetry.recordFailed('unverified');
                setRetryAttempt(0);
                setStatus('unverified');
                return;
            }
            const failureKind = relayFailureKindOf(error);
            telemetry.recordFailed(failureKind ?? 'unreachable');
            setRetryAttempt((attempt) => attempt + 1);
            setRelayFailure(failureKind);
            setStatus('stale');
        },
        [telemetry],
    );
    const credentialReference = useRef(credential);
    useEffect(() => {
        credentialReference.current = credential;
    }, [credential]);
    const isHedging = useCallback(
        (suspect: MobileGatewayConnection) => hedgingSuspect.current === suspect,
        [],
    );
    const onHedgeChange = useCallback((suspect: MobileGatewayConnection | null) => {
        hedgingSuspect.current = suspect;
    }, []);
    const recordRouteUpgrade = useCallback(
        () => telemetry.recordDisconnected('route-upgrade', 'route-upgrade'),
        [telemetry],
    );
    const { abortRecoveryActions, runRouteUpgrade, runSuspectHedge } = useMobileRecoveryActions({
        acceptReconnection,
        appStateRef: appState,
        connection,
        credentialReference,
        isHedging,
        onHedgeChange,
        reconnect,
        recordRouteUpgrade,
        setStatus,
    });
    useEffect(() => {
        abortRecovery.current = abortRecoveryActions;
        startRouteUpgrade.current = runRouteUpgrade;
        hedgeSuspect.current = runSuspectHedge;
    }, [abortRecoveryActions, runRouteUpgrade, runSuspectHedge]);
    const reconnectWithSignal = useCallback(
        (storedCredential: MobileCredential, signal?: AbortSignal) =>
            reconnect(storedCredential, { signal }),
        [reconnect],
    );
    useMobileReconnect({
        connect: reconnectWithSignal,
        credential,
        isForeground,
        onConnected: acceptReconnection,
        onFailed: rejectReconnection,
        retryToken,
        retryAttempt,
        status,
    });

    const flushReadCache = useCallback(() => {
        readCache.flush();
    }, [readCache]);
    const cancelPairingAttempt = useCallback(() => pairingAttempts.cancel(), [pairingAttempts]);
    const isAnyHedging = useCallback(() => hedgingSuspect.current !== null, []);
    useConnectionLifecycleEffects({
        abortRecoveryActions,
        appStateRef: appState,
        backgroundedAtRef: backgroundedAt,
        cancelPairingAttempt,
        connectionRef: connection,
        credential,
        deferredForegroundReconnectRef: deferredForegroundReconnect,
        deferredNetworkWakeRef: deferredNetworkWake,
        dialingReconnectsRef: dialingReconnects,
        flushReadCache,
        isForeground,
        isHedging: isAnyHedging,
        probeAndHedgeCurrentConnection,
        probeCurrentConnection,
        restartConnection,
        setIsForeground,
        setStatus,
        status,
    });

    const currentConnection = useCallback(() => connection.current, []);
    const deferRestart = useCallback((): void => {
        deferredForegroundReconnect.current = true;
    }, []);
    const { routePreference, setRoutePreference } = useRoutePreference({
        currentConnection,
        deferRestart,
        isPaired: credential !== null,
        restartConnection,
    });

    const pair = useCallback(
        async (pairingLink: string): Promise<void> => {
            if (appState.current !== 'active')
                throw new Error('Pairing is unavailable while Caxri is in the background.');
            const attempt = pairingAttempts.begin();
            const isCurrent = () => attempt.isCurrent() && appState.current === 'active';
            abortRecovery.current();
            hedgingSuspect.current = null;
            replaceConnection(null, 'superseded');
            setStatus('connecting');
            try {
                const paired = await pairMobileGateway({
                    isCurrent,
                    signal: attempt.signal,
                    displayName: Device.modelName ?? 'Mobile device',
                    pairingLink,
                    runtime: expoMobileGatewayRuntime,
                    store: expoMobileCredentialStore,
                });
                if (!isCurrent()) {
                    paired.connection.close('superseded');
                    throw new Error('Pairing attempt was superseded.');
                }
                // A new pairing starts without the previous one's saved copy.
                readCache.clear();
                setCredential(paired.credential);
                if (!adoptConnection(paired.connection)) return;
                setLastSeenAt(Date.now());
                setRetryAttempt(0);
                setStatus('connected');
            } catch (error) {
                if (!isCurrent()) throw error;
                // A rejected pairing link holds no credential to recover with.
                setIsDesktopNewer(false);
                setStatus(
                    error instanceof MobileVersionMismatchError
                        ? 'version-mismatch'
                        : credential
                          ? 'stale'
                          : 'unpaired',
                );
                throw error;
            } finally {
                attempt.finish();
            }
        },
        [adoptConnection, credential, pairingAttempts, readCache, replaceConnection, setLastSeenAt],
    );

    const cancelPairing = useCallback((): void => {
        if (!pairingAttempts.cancel()) return;
        setStatus(credential ? 'stale' : 'unpaired');
    }, [credential, pairingAttempts]);

    const forgetDevice = useCallback(async (): Promise<void> => {
        pairingAttempts.invalidate();
        abortRecovery.current();
        hedgingSuspect.current = null;
        replaceConnection(null, 'forgotten');
        // Cleared first, so a failing secure store cannot leave the forgotten computer's content behind.
        readCache.clear();
        telemetry.reset();
        await expoMobileCredentialStore.clear();
        setCredential(null);
        setRelayFailure(null);
        setLastSeenAt(null);
        setRetryAttempt(0);
        setStatus('unpaired');
    }, [pairingAttempts, readCache, replaceConnection, setLastSeenAt, telemetry]);

    const retryConnection = useManualRetry({
        credential,
        currentConnection,
        deferRestart,
        restartConnection,
        setRetryAttempt,
        setRetryToken,
        setStatus,
        status,
    });
    const retryCredentialLoad = useCallback((): void => {
        if (status !== 'storage-error') return;
        setStatus('booting');
        setCredentialLoadAttempt((attempt) => attempt + 1);
    }, [status]);

    const subscribe = useCallback(
        async (
            resource: MobileSubscriptionResource,
            listener: MobileSubscriptionListener,
        ): Promise<MobileGatewaySubscriptionHandle> => {
            const current = connection.current;
            if (!current || status !== 'connected' || !isForeground)
                throw new Error('Caxri is reconnecting.');
            return acquireMobileSubscription({
                connection: current,
                currentConnection: () => connection.current,
                listener,
                resource,
            });
        },
        [isForeground, status],
    );

    const request = useCallback(
        async <M extends CaxriMethod>(
            method: M,
            ...arguments_: ParametersArgument<M>
        ): Promise<MethodResult<M>> => {
            const current = connection.current;
            if (!current) throw new Error('Caxri is reconnecting.');
            try {
                const result = await current.request(method, ...arguments_);
                setLastSeenAt(Date.now());
                return result;
            } catch (error) {
                const action = requestFailureAction({
                    error,
                    hasOutstandingMutation: current.hasOutstandingMutation(),
                    isCurrentConnection: connection.current === current,
                    method,
                });
                if (action === 'defer-wake') deferredNetworkWake.current = true;
                else if (action === 'hedge') hedgeSuspect.current(current);
                throw error;
            } finally {
                if (
                    isForeground &&
                    connection.current === current &&
                    !current.hasOutstandingMutation()
                ) {
                    if (deferredForegroundReconnect.current) {
                        deferredForegroundReconnect.current = false;
                        restartConnection('foreground-reconnect');
                    } else if (deferredNetworkWake.current) {
                        deferredNetworkWake.current = false;
                        probeCurrentConnection(current);
                    }
                }
            }
        },
        [isForeground, probeCurrentConnection, restartConnection, setLastSeenAt],
    );

    const recoverUpdate = useMemo(
        () =>
            credential && status === 'version-mismatch' && isDesktopNewer
                ? () => recoverMobileUpdate(credential, expoMobileGatewayRuntime)
                : null,
        [credential, isDesktopNewer, status],
    );

    const probeLatency = useCallback(async (): Promise<number | null> => {
        const current = connection.current;
        if (!current) return null;
        try {
            return await current.probe();
        } catch {
            return null;
        }
    }, []);

    const connectionScopeKey = credential
        ? JSON.stringify([credential.serverId, credential.deviceId, credential.generation])
        : null;
    const previousScopeKey = useRef<string | null>(null);
    useEffect(() => {
        readCache.setScope(connectionScopeKey);
        if (previousScopeKey.current !== null && previousScopeKey.current !== connectionScopeKey) {
            pendingPreviewOpenStore.clear();
            telemetry.reset();
        }
        previousScopeKey.current = connectionScopeKey;
    }, [connectionScopeKey, readCache, telemetry]);

    // Reset HTML render stores in effect cleanup (runs before new-scope child effects) so newly claimed slots survive.
    useEffect(
        () => (connectionScopeKey === null ? undefined : () => resetMobileHtmlRenderState()),
        [connectionScopeKey],
    );

    const value = useMemo<MobileClientContextValue>(
        () => ({
            cancelPairing,
            connectionEpoch,
            connectionScopeKey,
            directAddresses: credential?.addresses ?? emptyDirectAddresses,
            directPort: credential?.port ?? null,
            forgetDevice,
            hostId: credential?.serverId ?? null,
            isForeground,
            getLastSeenAt,
            pair,
            paired: credential !== null,
            probeLatency,
            recoverUpdate,
            relayFailure,
            relayTarget: credential?.relay ?? null,
            request,
            retryConnection,
            retryCredentialLoad,
            route,
            routePreference,
            setRoutePreference,
            status,
            subscribe,
            subscriptionAvailable: status === 'connected' && isForeground,
            telemetry,
        }),
        [
            cancelPairing,
            connectionEpoch,
            connectionScopeKey,
            credential,
            forgetDevice,
            isForeground,
            getLastSeenAt,
            pair,
            probeLatency,
            recoverUpdate,
            relayFailure,
            request,
            retryConnection,
            retryCredentialLoad,
            route,
            routePreference,
            setRoutePreference,
            status,
            subscribe,
            telemetry,
        ],
    );

    return value;
};
