import { randomBytes } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';

import { mobileOutboundPayloadKind } from '../diagnostics';
import type { GatewaySession } from '../gateway-session';
import { sendSealedPayload } from '../sealed-payload';

function session(): GatewaySession {
    let counter = 0;
    return {
        deviceId: 'device-1',
        keys: { serverToClient: new Uint8Array(randomBytes(32)) },
        outbound: { take: () => counter++ },
        transcript: { connectionId: new Uint8Array(randomBytes(16)) },
    } as unknown as GatewaySession;
}

describe('sendSealedPayload', () => {
    it('names the refused frame when an over-full socket ends the connection', () => {
        const send = vi.fn();
        const socket = {
            bufferedAmount: 2 * 1024 * 1024,
            readyState: WebSocket.OPEN,
            send,
        } as unknown as WebSocket;
        const terminate = vi.fn();
        const onSent = vi.fn();
        sendSealedPayload(
            socket,
            session(),
            { type: 'event', subscriptionId: 's1', sequence: 1, kind: 'dashboard.changed' },
            terminate,
            onSent,
        );
        expect(send).not.toHaveBeenCalled();
        expect(terminate).toHaveBeenCalledExactlyOnceWith('outboundCapacity', {
            bufferedBytes: 2 * 1024 * 1024,
            frameBytes: expect.any(Number) as number,
            payloadKind: 'event:dashboard.changed',
        });
        expect(onSent).toHaveBeenCalledWith(expect.any(Error));
    });
});

describe('mobileOutboundPayloadKind', () => {
    it('reads only closed type and kind literals', () => {
        expect(mobileOutboundPayloadKind({ type: 'reply', id: 'r1', ok: true })).toBe('reply');
        expect(mobileOutboundPayloadKind({ type: 'stream', kind: 'terminal.output' })).toBe(
            'stream:terminal.output',
        );
        expect(mobileOutboundPayloadKind({ type: 'event', kind: 'secret-looking text' })).toBe(
            'other',
        );
        expect(mobileOutboundPayloadKind('reply')).toBe('other');
    });
});
