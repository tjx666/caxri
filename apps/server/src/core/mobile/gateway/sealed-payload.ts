import {
    decodeSealedFrame,
    MOBILE_GATEWAY_MAX_WIRE_BYTES,
    openMobilePayload,
    sealMobilePayload,
} from '@caxri/mobile-transport';
import WebSocket from 'ws';

import type { MobileGatewayFailureReason, MobileOutboundOverflow } from './diagnostics';
import { mobileOutboundPayloadKind } from './diagnostics';
import type { GatewaySession } from './gateway-session';

const FINAL_FRAME_CLOSE_TIMEOUT_MS = 1_000;
/**
 * Matches the per-connection subscription pending budget (16 wire frames, ~1 MiB) so reconnect reply bursts over
 * high-RTT Relay or cellular links do not trip outbound capacity while TCP cwnd is still small.
 */
const MAXIMUM_SOCKET_BUFFERED_BYTES = MOBILE_GATEWAY_MAX_WIRE_BYTES * 16;

/**
 * Marker for `MobileReplayGuard`'s counter-sequence rejection so it logs as `replayRejected`, not `invalidFrame`.
 */
export class MobileFrameReplayRejected extends Error {}

/**
 * Marker for sends skipped because the socket or session is already closing or closed, so callers do not misreport a
 * normal close race as `sendFailed`.
 */
export class MobileSocketClosingError extends Error {}

/**
 * Opens one binary sealed frame from the phone and returns its parsed application payload.
 */
export const openSessionPayload = (session: GatewaySession, frame: Uint8Array): unknown => {
    const { ciphertext, counter } = decodeSealedFrame(frame);
    // Narrowed to a distinct error type so the outer catch can log `replayRejected` instead of folding a replayed
    // or out-of-order counter into the generic `invalidFrame` bucket it shares with malformed payloads.
    try {
        session.inbound.assertAndAdvance(counter);
    } catch (error) {
        throw new MobileFrameReplayRejected(error instanceof Error ? error.message : undefined);
    }
    return openMobilePayload(
        session.keys.clientToServer,
        {
            connectionId: session.transcript.connectionId,
            counter,
            deviceId: session.deviceId,
            direction: 'client-to-server',
        },
        ciphertext,
    );
};

/**
 * Enqueues a final authenticated frame before starting the WebSocket close handshake. The peer cannot acknowledge the
 * later close frame without first consuming the earlier data frame from the ordered stream; a bounded timeout lets the
 * caller force-close a client that never completes the handshake.
 */
export const sendFinalSealedPayload = async (
    socket: WebSocket,
    sourceFrame: Uint8Array,
    maximumBufferedBytes: number,
): Promise<'closed' | 'failed'> => {
    if (
        socket.readyState !== WebSocket.OPEN ||
        socket.bufferedAmount + sourceFrame.byteLength > maximumBufferedBytes
    )
        return 'failed';
    return new Promise<'closed' | 'failed'>((resolve) => {
        let isSettled = false;
        let onClose = (): void => {};
        const timeout: { handle?: ReturnType<typeof setTimeout> } = {};
        const settle = (result: 'closed' | 'failed'): void => {
            if (isSettled) return;
            isSettled = true;
            clearTimeout(timeout.handle);
            socket.off('close', onClose);
            resolve(result);
        };
        onClose = (): void => settle('closed');
        socket.once('close', onClose);
        timeout.handle = setTimeout(() => settle('failed'), FINAL_FRAME_CLOSE_TIMEOUT_MS);
        timeout.handle.unref();
        socket.send(sourceFrame, { binary: true }, (error) => {
            if (error) {
                settle('failed');
                return;
            }
            if (socket.readyState === WebSocket.OPEN) socket.close(1_000);
        });
    });
};

/**
 * Seals one server-to-client payload with the session's key and takes the next outbound counter.
 */
export const sealSessionPayload = (session: GatewaySession, payload: unknown): Uint8Array =>
    sealMobilePayload(
        session.keys.serverToClient,
        {
            connectionId: session.transcript.connectionId,
            counter: session.outbound.take(),
            deviceId: session.deviceId,
            direction: 'server-to-client',
        },
        payload,
    );

/**
 * Seals and writes one frame to an open socket. A socket that is already closing or closed rejects `onSent` without
 * misclassifying the end as `outboundCapacity`.
 */
export const sendSealedPayload = (
    socket: WebSocket,
    session: GatewaySession,
    payload: unknown,
    terminate: (reason: MobileGatewayFailureReason, overflow?: MobileOutboundOverflow) => void,
    onSent?: (error?: Error) => void,
): void => {
    if (socket.readyState !== WebSocket.OPEN) {
        onSent?.(new MobileSocketClosingError('Mobile socket is no longer open'));
        return;
    }
    const sourceFrame = sealSessionPayload(session, payload);
    if (socket.bufferedAmount + sourceFrame.byteLength > MAXIMUM_SOCKET_BUFFERED_BYTES) {
        terminate('outboundCapacity', {
            bufferedBytes: socket.bufferedAmount,
            frameBytes: sourceFrame.byteLength,
            payloadKind: mobileOutboundPayloadKind(payload),
        });
        onSent?.(new Error('Mobile socket cannot accept another frame'));
        return;
    }
    socket.send(sourceFrame, { binary: true }, (error) => {
        if (error) terminate('sendFailed');
        onSent?.(error);
    });
};
