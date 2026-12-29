import type { MobileServerPayload } from '@caxri/mobile-transport';
import type {
    CommandDispatcher,
    CommandExecutionContext,
    CommandReplyEnvelope,
    Principal,
} from '@caxri/protocol';
import {
    CAXRI_PROTOCOL_VERSION,
    commandReplyEnvelopeSchema,
    createCommandDispatcher,
    requestEnvelopeSchema,
} from '@caxri/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    HEARTBEAT_IDLE_MS,
    MAXIMUM_ACTIVE_OPERATIONS,
    MobileGatewayFrameRouter,
} from '../frame-router';
import { MobileSocketClosingError } from '../sealed-payload';

const principal: Principal = {
    kind: 'paired-device',
    id: 'paired-device:device-1',
    deviceId: 'device-1',
    generation: 1,
    role: 'view',
    projectIds: ['project-1'],
};

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

describe('MobileGatewayFrameRouter heartbeat', () => {
    it('acknowledges a foreground probe and closes an idle authenticated socket', async () => {
        vi.useFakeTimers();
        const send = vi.fn<(payload: MobileServerPayload) => Promise<void>>(() =>
            Promise.resolve(),
        );
        const terminate = vi.fn();
        const app = new MobileGatewayFrameRouter({
            authorizeMethod: () => {},
            authorizeSubscription: () => Promise.resolve(),
            context: () => ({
                capabilities: [],
                principal,
                connection: {
                    serverId: 'a'.repeat(32),
                    bootId: 'b'.repeat(32),
                    stateEpoch: 'c'.repeat(32),
                    clientId: 'mobile:device-1',
                    connectionId: 'd'.repeat(32),
                },
            }),
            dispatch: createCommandDispatcher({
                server: {
                    invoke: () => {
                        throw new Error('Unexpected command');
                    },
                },
            }),
            isActive: () => true,
            matchesSubscriptionEvent: () => Promise.resolve(true),
            now: () => Date.now(),
            randomSubscriptionId: () => 'subscription-1',
            send,
            terminate,
        });
        try {
            vi.advanceTimersByTime(9_000);
            app.accept({ type: 'heartbeat', nonce: 'ab'.repeat(16) });
            await Promise.resolve();
            expect(send).toHaveBeenCalledWith({
                type: 'heartbeat-ack',
                nonce: 'ab'.repeat(16),
            });
            vi.advanceTimersByTime(HEARTBEAT_IDLE_MS - 2_000);
            expect(terminate).not.toHaveBeenCalled();
            vi.advanceTimersByTime(3_000);
            expect(terminate).toHaveBeenCalledOnce();
        } finally {
            app.close();
        }
    });
});

describe('MobileGatewayFrameRouter E2E acknowledgement loss', () => {
    it('closes only the first successful Agent submit before sending a reply', async () => {
        vi.stubEnv('CAXRI_E2E', '1');
        vi.stubEnv('CAXRI_E2E_MOBILE_DROP_SUBMIT_ACK_ONCE', '1');
        const send = vi.fn<(payload: MobileServerPayload) => Promise<void>>(() =>
            Promise.resolve(),
        );
        const terminate = vi.fn();
        const app = new MobileGatewayFrameRouter({
            authorizeMethod: () => {},
            authorizeSubscription: () => Promise.resolve(),
            context: () => ({
                capabilities: ['terminals.steer'],
                principal: { ...principal, role: 'reply' },
                connection: {
                    serverId: 'a'.repeat(32),
                    bootId: 'b'.repeat(32),
                    stateEpoch: 'c'.repeat(32),
                    clientId: 'mobile:device-1',
                    connectionId: 'd'.repeat(32),
                },
            }),
            dispatch: createCommandDispatcher({
                server: { invoke: () => ({ terminalId: 'terminal-1', outcome: 'accepted' }) },
            }),
            isActive: () => true,
            matchesSubscriptionEvent: () => Promise.resolve(true),
            now: () => Date.now(),
            randomSubscriptionId: () => 'subscription-1',
            send,
            terminate,
        });
        const request = (id: string) => ({
            type: 'request' as const,
            request: {
                protocolVersion: CAXRI_PROTOCOL_VERSION,
                id,
                method: 'mobile.agent.submit',
                params: {
                    sessionId: 'session-1',
                    terminalId: 'terminal-1',
                    endpoint: { hostId: 'host-1', endpointId: 'endpoint-1', generation: 1 },
                    clientMutationId: id,
                    text: 'continue',
                },
            },
        });
        try {
            app.accept(request('first'));
            await vi.waitFor(() =>
                expect(terminate.mock.calls.length + send.mock.calls.length).toBeGreaterThan(0),
            );
            expect(send).not.toHaveBeenCalled();
            expect(terminate).toHaveBeenCalledOnce();
            app.accept(request('second'));
            await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
            expect(send.mock.calls[0]?.[0]).toMatchObject({
                type: 'reply',
                reply: { id: 'second', ok: true },
            });
        } finally {
            app.close();
        }
    });
});

describe('MobileGatewayFrameRouter request timing', () => {
    it('reports how long an authorized request took to dispatch', async () => {
        let now = 1_000;
        const send = vi.fn<(payload: MobileServerPayload) => Promise<void>>(() =>
            Promise.resolve(),
        );
        const reportRequest = vi.fn<(method: string, durationMs: number) => void>();
        const dispatcher = createCommandDispatcher({
            server: { invoke: () => ({ terminalId: 'terminal-1', outcome: 'accepted' }) },
        });
        const app = new MobileGatewayFrameRouter({
            authorizeMethod: () => {},
            authorizeSubscription: () => Promise.resolve(),
            context: () => ({
                capabilities: [],
                principal,
                connection: {
                    serverId: 'a'.repeat(32),
                    bootId: 'b'.repeat(32),
                    stateEpoch: 'c'.repeat(32),
                    clientId: 'mobile:device-1',
                    connectionId: 'd'.repeat(32),
                },
            }),
            dispatch: Object.assign(
                async (envelope: unknown, context: CommandExecutionContext) => {
                    const reply = await dispatcher(envelope, context);
                    now += 180;
                    return reply;
                },
                {
                    admit: (envelope: unknown, context: CommandExecutionContext) =>
                        dispatcher.admit(envelope, context),
                },
            ),
            isActive: () => true,
            matchesSubscriptionEvent: () => Promise.resolve(true),
            now: () => now,
            randomSubscriptionId: () => 'subscription-1',
            reportRequest,
            send,
            terminate: vi.fn(),
        });
        try {
            app.accept({
                type: 'request',
                request: {
                    protocolVersion: CAXRI_PROTOCOL_VERSION,
                    id: 'request-1',
                    method: 'mobile.agent.submit',
                    params: {
                        sessionId: 'session-1',
                        terminalId: 'terminal-1',
                        endpoint: { hostId: 'host-1', endpointId: 'endpoint-1', generation: 1 },
                        clientMutationId: 'request-1',
                        text: 'continue',
                    },
                },
            });
            await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
            expect(reportRequest).toHaveBeenCalledExactlyOnceWith('mobile.agent.submit', 180);
        } finally {
            app.close();
        }
    });
});

describe('MobileGatewayFrameRouter active operation limit', () => {
    it('accepts up to MAXIMUM_ACTIVE_OPERATIONS concurrent requests, rejects overflow with CAPACITY without terminating, and recovers once one finishes', async () => {
        const replies: CommandReplyEnvelope[] = [];
        const deferred = new Map<string, (reply: CommandReplyEnvelope) => void>();
        const terminate = vi.fn();
        const dispatch: CommandDispatcher = Object.assign(
            (envelope: unknown) => {
                const request = requestEnvelopeSchema.parse(envelope);
                return new Promise<CommandReplyEnvelope>((resolve) => {
                    deferred.set(request.id, resolve);
                });
            },
            {
                admit: (envelope: unknown) => {
                    const request = requestEnvelopeSchema.parse(envelope);
                    const reply = new Promise<CommandReplyEnvelope>((resolve) => {
                        deferred.set(request.id, resolve);
                    });
                    return Promise.resolve({ reply });
                },
            },
        );
        const app = new MobileGatewayFrameRouter({
            authorizeMethod: () => {},
            authorizeSubscription: () => Promise.resolve(),
            context: () => ({
                capabilities: [],
                principal: { ...principal, role: 'control' },
                connection: {
                    serverId: 'a'.repeat(32),
                    bootId: 'b'.repeat(32),
                    stateEpoch: 'c'.repeat(32),
                    clientId: 'mobile:device-1',
                    connectionId: 'd'.repeat(32),
                },
            }),
            dispatch,
            isActive: () => true,
            matchesSubscriptionEvent: () => Promise.resolve(false),
            now: () => 0,
            randomSubscriptionId: () => 'subscription-1',
            send: (payload: MobileServerPayload) => {
                if (payload.type === 'reply')
                    replies.push(commandReplyEnvelopeSchema.parse(payload.reply));
                return Promise.resolve();
            },
            terminate,
        });
        const sendRequest = (id: string) => {
            app.accept({
                type: 'request',
                request: {
                    protocolVersion: CAXRI_PROTOCOL_VERSION,
                    id,
                    method: 'mobile.dashboard',
                    params: {},
                },
            });
        };
        const settleRequest = (id: string) => {
            const resolve = deferred.get(id);
            if (!resolve) throw new Error(`Missing deferred request ${id}`);
            deferred.delete(id);
            resolve({ protocolVersion: CAXRI_PROTOCOL_VERSION, id, ok: true, result: {} });
        };
        const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
        try {
            expect(MAXIMUM_ACTIVE_OPERATIONS).toBe(32);
            for (let index = 0; index < MAXIMUM_ACTIVE_OPERATIONS; index += 1)
                sendRequest(`req-${index}`);

            await flush();
            expect(deferred.size).toBe(MAXIMUM_ACTIVE_OPERATIONS);
            expect(replies).toEqual([]);

            sendRequest('req-overflow');
            await flush();
            expect(replies).toEqual([
                {
                    protocolVersion: CAXRI_PROTOCOL_VERSION,
                    id: 'req-overflow',
                    ok: false,
                    error: { code: 'CAPACITY', message: 'Too many mobile operations' },
                },
            ]);
            expect(terminate).not.toHaveBeenCalled();

            settleRequest('req-0');
            await flush();

            sendRequest('req-after-release');
            await flush();
            expect(deferred.has('req-after-release')).toBe(true);

            for (const id of deferred.keys()) settleRequest(id);
            await flush();

            expect(replies.filter((reply) => reply.ok)).toHaveLength(MAXIMUM_ACTIVE_OPERATIONS + 1);
            expect(terminate).not.toHaveBeenCalled();
        } finally {
            app.close();
        }
    });

    it('ignores MobileSocketClosingError instead of terminating with sendFailed', async () => {
        const terminate = vi.fn();
        const app = new MobileGatewayFrameRouter({
            authorizeMethod: () => {},
            authorizeSubscription: () => Promise.resolve(),
            context: () => ({
                capabilities: [],
                principal: { ...principal, role: 'control' },
                connection: {
                    serverId: 'a'.repeat(32),
                    bootId: 'b'.repeat(32),
                    stateEpoch: 'c'.repeat(32),
                    clientId: 'mobile:device-1',
                    connectionId: 'd'.repeat(32),
                },
            }),
            dispatch: createCommandDispatcher({
                server: { invoke: () => ({ ok: true }) },
            }),
            isActive: () => true,
            matchesSubscriptionEvent: () => Promise.resolve(false),
            now: () => 0,
            randomSubscriptionId: () => 'subscription-1',
            send: () => Promise.reject(new MobileSocketClosingError('closing')),
            terminate,
        });
        try {
            app.accept({ type: 'heartbeat', nonce: 'cd'.repeat(16) });
            app.accept({
                type: 'request',
                request: {
                    protocolVersion: CAXRI_PROTOCOL_VERSION,
                    id: 'closing-req',
                    method: 'mobile.dashboard',
                    params: {},
                },
            });
            await new Promise((resolve) => setTimeout(resolve, 10));
            expect(terminate).not.toHaveBeenCalled();
        } finally {
            app.close();
        }
    });
});
