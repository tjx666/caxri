import type { RefObject } from 'react';
import { useEffect, useEffectEvent } from 'react';
import type { AppStateStatus } from 'react-native';
import { AppState } from 'react-native';

import type { MobileClientCloseReason } from '@caxri/mobile-transport';
import * as Network from 'expo-network';

import type { MobileConnectionStatus } from '../connection-state';
import type { MobileCredential } from '../credential-store';
import type { MobileGatewayConnection } from '../mobile-gateway-connection';
import type { MobileNetworkWakeAction } from '../network-recovery';
import { watchMobileNetwork } from '../network-recovery';
import { foregroundRecoveryAction } from '../reconnect-lifecycle';

interface ConnectionLifecycleEffectsOptions {
    abortRecoveryActions: () => void;
    appStateRef: RefObject<string | null | undefined>;
    backgroundedAtRef: RefObject<number | null>;
    connectionRef: RefObject<MobileGatewayConnection | null>;
    credential: MobileCredential | null;
    deferredForegroundReconnectRef: RefObject<boolean>;
    deferredNetworkWakeRef: RefObject<boolean>;
    dialingReconnectsRef: RefObject<number>;
    flushReadCache: () => void;
    cancelPairingAttempt: () => boolean;
    isForeground: boolean;
    isHedging: () => boolean;
    probeAndHedgeCurrentConnection: (current: MobileGatewayConnection) => void;
    probeCurrentConnection: (current: MobileGatewayConnection) => void;
    restartConnection: (reason: MobileClientCloseReason) => void;
    setIsForeground: (isForegroundNext: boolean) => void;
    setStatus: (status: MobileConnectionStatus) => void;
    status: MobileConnectionStatus;
}

/**
 * Owns AppState foreground/background recovery, foreground heartbeat sync, and network-change wakeups for
 * `useMobileClientController`.
 */
export function useConnectionLifecycleEffects(options: ConnectionLifecycleEffectsOptions): void {
    const {
        abortRecoveryActions,
        appStateRef,
        backgroundedAtRef,
        connectionRef,
        credential,
        deferredForegroundReconnectRef,
        deferredNetworkWakeRef,
        dialingReconnectsRef,
        flushReadCache,
        cancelPairingAttempt,
        isForeground,
        isHedging,
        probeAndHedgeCurrentConnection,
        probeCurrentConnection,
        restartConnection,
        setIsForeground,
        setStatus,
        status,
    } = options;

    const onAppStateChange = useEffectEvent((nextState: AppStateStatus) => {
        const wasForeground = appStateRef.current === 'active';
        appStateRef.current = nextState;
        if (nextState !== 'active') {
            abortRecoveryActions();
            // Timers may not run again before the system ends a backgrounded app.
            flushReadCache();
            if (nextState === 'background' && cancelPairingAttempt())
                setStatus(credential ? 'stale' : 'unpaired');
            if (wasForeground) backgroundedAtRef.current = Date.now();
            setIsForeground(false);
            return;
        }
        if (wasForeground) return;
        setIsForeground(true);
        if (!credential || status === 'version-mismatch' || status === 'unverified') return;
        const current = connectionRef.current;
        const action = foregroundRecoveryAction({
            backgroundedAt: backgroundedAtRef.current,
            hasConnection: current !== null,
            now: Date.now(),
            route: current?.route,
        });
        backgroundedAtRef.current = null;
        if (current?.hasOutstandingMutation()) {
            if (action === 'reconnect') deferredForegroundReconnectRef.current = true;
            else deferredNetworkWakeRef.current = true;
            return;
        }
        if (action === 'reconnect') {
            restartConnection('foreground-reconnect');
            return;
        }
        if (!current) return;
        if (action === 'probe-and-hedge') probeAndHedgeCurrentConnection(current);
        else probeCurrentConnection(current);
    });

    useEffect(() => {
        const listener = AppState.addEventListener('change', onAppStateChange);
        return () => listener.remove();
    }, []);

    useEffect(() => {
        connectionRef.current?.setForeground(isForeground);
    }, [connectionRef, isForeground]);

    const currentNetworkContext = useEffectEvent(() => ({
        hasOutstandingMutation: connectionRef.current?.hasOutstandingMutation() ?? false,
        isForeground,
        isHedging: isHedging(),
        isReconnecting: dialingReconnectsRef.current > 0,
        status,
    }));

    const onNetworkAction = useEffectEvent((action: Exclude<MobileNetworkWakeAction, 'ignore'>) => {
        if (action === 'defer') {
            deferredNetworkWakeRef.current = true;
            return;
        }
        if (action === 'reconnect') {
            if (!credential) return;
            restartConnection('network-reconnect');
            return;
        }
        const current = connectionRef.current;
        if (!current) return;
        if (action === 'probe-and-hedge') probeAndHedgeCurrentConnection(current);
        else probeCurrentConnection(current);
    });

    useEffect(
        () =>
            watchMobileNetwork({
                subscribe: (listener) => Network.addNetworkStateListener(listener),
                context: () => currentNetworkContext(),
                onAction: (action) => onNetworkAction(action),
            }),
        [],
    );
}
