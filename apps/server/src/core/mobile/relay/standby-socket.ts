import {
    RELAY_PROTOCOL_VERSION,
    relayHostStandbySchema,
    relayStandbySplicedSchema,
} from '@caxri/mobile-transport';
import type { RawData } from 'ws';
import WebSocket from 'ws';

import { messageText } from '../gateway/socket-message';
import type { RelayConnectorTiming } from './telemetry';
import { tuneRelayClientSocket } from './telemetry';

export interface StandbySocketHandlers {
    hostId: string;
    ticket: string;
    socket: WebSocket;
    timing: RelayConnectorTiming;
    now: () => number;
    isCurrent: () => boolean;
    onStable: () => void;
    onReady: (isReady: boolean) => void;
    onSpliced: () => void;
    onClosed: (info: { closeCode: number; connectedMs?: number }) => void;
    send: (socket: WebSocket, payload: unknown) => void;
}

/**
 * Parks one idle host-data socket with the Relay, monitors server-side liveness via ping/pong, and hands the socket off
 * synchronously when `relay-spliced` arrives.
 */
export function attachStandbySocketLifecycle(handlers: StandbySocketHandlers): () => void {
    const { socket, timing, now } = handlers;
    let timer = setTimeout(() => socket.terminate(), timing.dialTimeoutMs);
    timer.unref();
    let pingTimer: ReturnType<typeof setInterval> | undefined;
    let lastPongAt = now();
    let openedAt: number | undefined;
    const onPong = (): void => {
        lastPongAt = now();
    };
    let cleanup = (): void => {};
    const onClose = (code: number): void => {
        cleanup();
        if (!handlers.isCurrent()) return;
        handlers.onReady(false);
        handlers.onClosed({
            closeCode: code,
            ...(openedAt !== undefined && { connectedMs: now() - openedAt }),
        });
    };
    const onMessage = (data: RawData, isBinary: boolean): void => {
        try {
            if (isBinary) throw new Error('Relay standby frames are text');
            relayStandbySplicedSchema.parse(JSON.parse(messageText(data)));
        } catch {
            socket.terminate();
            return;
        }
        cleanup();
        socket.removeAllListeners('error');
        handlers.onReady(false);
        handlers.onSpliced();
    };
    cleanup = (): void => {
        clearTimeout(timer);
        clearInterval(pingTimer);
        socket.off('pong', onPong);
        socket.off('ping', onPong);
        socket.off('message', onMessage);
        socket.off('close', onClose);
    };
    socket.on('error', () => {});
    socket.on('message', onMessage);
    socket.on('close', onClose);
    socket.on('pong', onPong);
    socket.on('ping', onPong);
    socket.once('open', () => {
        clearTimeout(timer);
        tuneRelayClientSocket(socket);
        openedAt = now();
        lastPongAt = openedAt;
        pingTimer = setInterval(() => {
            if (!handlers.isCurrent()) return;
            if (now() - lastPongAt > timing.pongTimeoutMs) {
                socket.terminate();
                return;
            }
            if (socket.readyState === WebSocket.OPEN) socket.ping();
        }, timing.pingIntervalMs);
        pingTimer.unref();
        timer = setTimeout(() => {
            if (handlers.isCurrent()) handlers.onStable();
        }, timing.stableAfterMs);
        timer.unref();
        handlers.send(
            socket,
            relayHostStandbySchema.parse({
                type: 'host-standby',
                version: RELAY_PROTOCOL_VERSION,
                hostId: handlers.hostId,
                ticket: handlers.ticket,
            }),
        );
        handlers.onReady(true);
    });
    return cleanup;
}
