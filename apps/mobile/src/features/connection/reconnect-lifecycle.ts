import type { MobileClientCloseReason } from '@caxri/mobile-transport';

import { MobileGatewayTimeoutError } from './mobile-gateway-errors';

export interface ClosableMobileConnection {
    close(reason: MobileClientCloseReason): void;
}

export interface TerminableMobileConnection<Reason> extends ClosableMobileConnection {
    onTermination(listener: (reason: Reason) => void): () => void;
}

/**
 * Captures a connection that had already terminated before its owner could subscribe. This closes the attach-before-
 * subscribe window without delaying normal terminal callbacks or coupling the transport to React state.
 */
export const observeMobileConnectionTermination = <Reason>(
    connection: TerminableMobileConnection<Reason>,
    onTerminated: (reason: Reason) => void,
): { didTerminate: boolean; unsubscribe: () => void } => {
    let didTerminate = false;
    const unsubscribe = connection.onTermination((reason) => {
        didTerminate = true;
        onTerminated(reason);
    });
    return { didTerminate, unsubscribe };
};

/**
 * What the owner does when its connection ended: `revoked` forgets the pairing, `route-upgrade` reconnects at once
 * while the status stays "connected" (the phone is only changing route), and anything else is a lost connection that
 * shows as stale and backs off.
 */
export const terminationOutcome = (
    reason: 'disconnected' | 'revoked' | 'route-upgrade',
): { kind: 'lost' | 'revoked' | 'route-upgrade' } => ({
    kind: reason === 'disconnected' ? 'lost' : reason,
});

export const reconnectWaitForAttempt = (
    retryAttempt: number,
    delay: (attempt: number) => number,
) => (retryAttempt === 0 ? 0 : delay(retryAttempt - 1));

/**
 * How long a connection must have lived before its end counts as a fresh failure rather than part of a loop.
 */
export const STABLE_CONNECTION_MS = 10_000;

/**
 * The reconnect attempt after an established connection ended. A stable connection reconnects at once, but one that
 * ended soon after it was adopted keeps backing off: a screen that closes the connection on open would otherwise
 * reconnect without delay until the Server's per-source admission limit locks the phone out for about a minute.
 */
export const retryAttemptAfterConnectionEnded = (
    retryAttempt: number,
    connectedAt: number,
    now: number,
): number => (now - connectedAt >= STABLE_CONNECTION_MS ? 0 : retryAttempt + 1);

export const FOREGROUND_PROBE_ONLY_MS = 5_000;
export const DIRECT_FOREGROUND_HEDGE_MS = 15_000;
export const RELAY_FOREGROUND_HEDGE_MS = 25_000;

export const foregroundRecoveryAction = ({
    backgroundedAt,
    hasConnection,
    now,
    route,
}: {
    backgroundedAt: number | null;
    hasConnection: boolean;
    now: number;
    route?: 'direct' | 'relay';
}): 'probe' | 'probe-and-hedge' | 'reconnect' => {
    if (!hasConnection) return 'reconnect';
    if (backgroundedAt === null) return 'probe';
    const elapsedMs = now - backgroundedAt;
    if (elapsedMs <= FOREGROUND_PROBE_ONLY_MS) return 'probe';
    const hedgeLimitMs = route === 'relay' ? RELAY_FOREGROUND_HEDGE_MS : DIRECT_FOREGROUND_HEDGE_MS;
    return elapsedMs <= hedgeLimitMs ? 'probe-and-hedge' : 'reconnect';
};

/**
 * Resolves one reconnect attempt without depending on React. A connection that arrives after effect cleanup is closed
 * immediately, preventing an obsolete screen lifecycle from leaking or adopting a live socket.
 */
export const runReconnectAttempt = async <Connection extends ClosableMobileConnection>({
    connect,
    isActive,
    onConnected,
    onFailed,
    signal,
}: {
    connect: (signal?: AbortSignal) => Promise<Connection>;
    isActive: () => boolean;
    onConnected: (connection: Connection) => void;
    onFailed: (error: unknown) => void;
    signal?: AbortSignal;
}): Promise<void> => {
    try {
        const connection = await connect(signal);
        if (!isActive() || signal?.aborted) {
            connection.close('superseded');
            return;
        }
        onConnected(connection);
    } catch (error) {
        if (isActive() && !signal?.aborted) onFailed(error);
    }
};

/**
 * A connection that missed a probe or read deadline is suspect, not dead: a computer whose Server is starved of CPU
 * answers seconds late over a socket that still works, and dropping it costs a full handshake on that same overloaded
 * Server. Dials a replacement while the suspect keeps serving; any authenticated frame on the suspect before the
 * replacement is ready proves it alive and discards the replacement. A failed replacement also keeps the suspect, whose
 * heartbeat still ends it if the path is really gone. Orca's mobile client likewise counts any authenticated inbound
 * frame as proof of life.
 */
export const hedgeSuspectConnection = async <Connection extends ClosableMobileConnection>({
    connect,
    isCurrent,
    onReplaced,
    signal,
    suspect,
}: {
    connect: (signal?: AbortSignal) => Promise<Connection>;
    /**
     * Whether the suspect still owns the phone's connection slot, or left it empty by ending meanwhile.
     */
    isCurrent: () => boolean;
    onReplaced: (connection: Connection) => void;
    /**
     * Cancels the in-flight replacement when the owner moves to background, resets, or switches pairings.
     */
    signal?: AbortSignal;
    suspect: { onObservation(listener: () => void): () => void };
}): Promise<'kept' | 'replaced'> => {
    if (signal?.aborted) return 'kept';
    const controller = new AbortController();
    const onExternalAbort = (): void => controller.abort();
    signal?.addEventListener('abort', onExternalAbort, { once: true });
    const observed = { isAlive: false };
    const stopObserving = suspect.onObservation(() => {
        observed.isAlive = true;
        // Abort the in-flight replacement immediately so it does not finish a Relay splice and handshake only to close
        // with `4014 superseded`.
        controller.abort();
    });
    try {
        const replacement = await connect(controller.signal);
        if (observed.isAlive || signal?.aborted || !isCurrent()) {
            replacement.close('superseded');
            return 'kept';
        }
        onReplaced(replacement);
        return 'replaced';
    } catch {
        return 'kept';
    } finally {
        stopObserving();
        signal?.removeEventListener('abort', onExternalAbort);
    }
};

/**
 * Counts reconnect attempts that are still dialing, so a network hint for the same network can leave them alone
 * (`network-recovery.ts`).
 */
export const countWhileDialing = async <Result>(
    dialing: { current: number },
    dial: () => Promise<Result>,
): Promise<Result> => {
    dialing.current += 1;
    try {
        return await dial();
    } finally {
        dialing.current -= 1;
    }
};

/**
 * Decides what a user-requested reconnect does: ignore when unpaired or version-mismatched, defer while a mutation is
 * in flight so its outcome is never lost, tear down and redial an idle live socket, or nudge a stale retry loop.
 */
export const manualRetryAction = ({
    hasConnection,
    hasCredential,
    hasOutstandingMutation,
    status,
}: {
    hasConnection: boolean;
    hasCredential: boolean;
    hasOutstandingMutation: boolean;
    status: string;
}): 'defer' | 'ignore' | 'nudge' | 'restart' => {
    if (!hasCredential || status === 'version-mismatch') return 'ignore';
    if (!hasConnection) return 'nudge';
    return hasOutstandingMutation ? 'defer' : 'restart';
};

/**
 * Speed-test chunks share fast-read deadlines and diagnostic reports are fire-and-forget; letting them hedge would
 * churn a healthy socket.
 */
export const shouldHedgeReadTimeout = (method: string): boolean =>
    method !== 'mobile.connection.speedTest' &&
    method !== 'mobile.diagnostics.reportExit' &&
    method !== 'mobile.diagnostics.reportHomeNotice';

export type MobileRequestFailureAction = 'defer-wake' | 'hedge' | 'none';

/**
 * Decides how the controller reacts to a failed request. Per-request errors and timeouts never tear down a healthy
 * socket; only a read timeout hedges with a replacement (or defers a wake probe while a mutation is outstanding).
 */
export const requestFailureAction = ({
    error,
    hasOutstandingMutation,
    isCurrentConnection,
    method,
}: {
    error: unknown;
    hasOutstandingMutation: boolean;
    isCurrentConnection: boolean;
    method: string;
}): MobileRequestFailureAction => {
    if (!(error instanceof MobileGatewayTimeoutError)) return 'none';
    if (hasOutstandingMutation) return 'defer-wake';
    return isCurrentConnection && shouldHedgeReadTimeout(method) ? 'hedge' : 'none';
};
