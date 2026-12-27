import { describe, expect, it } from 'vitest';

import { terminalKindSchema } from '../../index.js';
import {
    MOBILE_SPEED_TEST_MAX_BYTES,
    mobileConnectionDiagnosticsResultSchema,
    mobileConnectionSpeedTestParametersSchema,
    mobileConnectionSpeedTestResultSchema,
} from '../mobile-computer-contract.js';
import {
    mobileAgentAvailabilityResultSchema,
    mobileSessionCreateResultSchema,
} from '../mobile-contract.js';

describe('mobile Session creation result', () => {
    it('contains only navigation IDs and a bounded safe launch error', () => {
        expect(
            mobileSessionCreateResultSchema.parse({
                sessionId: 'session-1',
                terminalId: 'terminal-1',
                launchError: {
                    code: 'TERMINAL_START_FAILED',
                    message: 'Terminal failed to start',
                },
            }),
        ).toEqual({
            sessionId: 'session-1',
            terminalId: 'terminal-1',
            launchError: {
                code: 'TERMINAL_START_FAILED',
                message: 'Terminal failed to start',
            },
        });
        expect(
            mobileSessionCreateResultSchema.safeParse({
                sessionId: 'session-1',
                terminalId: 'terminal-1',
                cwd: 'private-directory',
            }).success,
        ).toBe(false);
        expect(
            mobileSessionCreateResultSchema.safeParse({
                sessionId: 'session-1',
                terminalId: 'terminal-1',
                launchError: {
                    code: 'TERMINAL_START_FAILED',
                    message: 'x'.repeat(257),
                },
            }).success,
        ).toBe(false);
    });
});

describe('mobile connection diagnostics and speed-test contracts', () => {
    it('validates content-free diagnostics payloads and rejects unknown fields', () => {
        const parsed = mobileConnectionDiagnosticsResultSchema.parse({
            sampledAt: 1_700_000_000_000,
            route: 'relay',
            connectedAt: 1_699_999_990_000,
            serverBufferedBytes: 128,
            handshake: {
                handshakeMs: 140,
                dialMs: 0,
                clientGraceMs: 300,
                clientOpenMs: 280,
                confirmWaitMs: 65,
            },
            relay: {
                configured: true,
                state: 'online',
                pingRttMs: 42,
                pingSampledAt: 1_700_000_000_000,
                standbyReady: true,
                connectedSince: 1_699_999_900_000,
                reconnectCount: 2,
            },
        });
        expect(parsed.relay?.pingRttMs).toBe(42);
        expect(
            mobileConnectionDiagnosticsResultSchema.safeParse({
                ...parsed,
                relayUrl: 'wss://relay.example.test',
            }).success,
        ).toBe(false);
    });

    it('bounds speed-test payloads to fit one sealed gateway frame', () => {
        expect(
            mobileConnectionSpeedTestParametersSchema.safeParse({
                mode: 'upload',
                payload: 'x'.repeat(MOBILE_SPEED_TEST_MAX_BYTES),
            }).success,
        ).toBe(true);
        expect(
            mobileConnectionSpeedTestParametersSchema.safeParse({
                mode: 'upload',
                payload: 'x'.repeat(MOBILE_SPEED_TEST_MAX_BYTES + 1),
            }).success,
        ).toBe(false);
        expect(
            mobileConnectionSpeedTestParametersSchema.safeParse({
                mode: 'download',
                responseBytes: MOBILE_SPEED_TEST_MAX_BYTES + 1,
            }).success,
        ).toBe(false);
        expect(
            mobileConnectionSpeedTestResultSchema.safeParse({
                serverTime: 1_700_000_000_000,
                receivedBytes: 0,
                payload: 'x'.repeat(MOBILE_SPEED_TEST_MAX_BYTES + 1),
            }).success,
        ).toBe(false);
    });
});

describe('mobile Agent availability result', () => {
    const agents = terminalKindSchema.options.map((kind) => ({
        kind,
        available: kind === 'codex',
    }));

    it('requires defaultAgent as a valid Terminal kind or null', () => {
        expect(
            mobileAgentAvailabilityResultSchema.safeParse({
                agents,
                defaultAgent: 'codex',
                openAgentsInChat: true,
            }).success,
        ).toBe(true);
        expect(
            mobileAgentAvailabilityResultSchema.safeParse({
                agents,
                defaultAgent: null,
                openAgentsInChat: false,
            }).success,
        ).toBe(true);
        expect(
            mobileAgentAvailabilityResultSchema.safeParse({
                agents,
                openAgentsInChat: true,
            }).success,
        ).toBe(false);
        expect(
            mobileAgentAvailabilityResultSchema.safeParse({
                agents,
                defaultAgent: 'unknown-agent',
                openAgentsInChat: true,
            }).success,
        ).toBe(false);
    });
});
