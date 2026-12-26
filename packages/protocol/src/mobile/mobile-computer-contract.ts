import { z } from 'zod';

import type { MethodSpec } from '../transport/method-spec.js';
import { commandPolicy } from '../transport/method-spec.js';
import { mobileRelayFailureSchema } from './mobile-access-contract.js';

/**
 * Keeps speed-test frames well below the 64 KiB sealed-frame limit after JSON framing, prefix, and AES-GCM tag.
 */
export const MOBILE_SPEED_TEST_MAX_BYTES = 45_056;

/**
 * `null` (or an empty name) restores the system host name. The Settings schema owns the length and character rules, so
 * this shape stays loose enough for the Server to answer a too-long or control-character name with a validation error.
 */
const mobileComputerRenameParametersSchema = z.strictObject({
    name: z.string().max(200).nullable(),
});

const mobileComputerRenameResultSchema = z.strictObject({
    hostDisplayName: z.string().trim().min(1).max(100),
});

/**
 * The direct endpoints this computer listens on right now: its private LAN and Tailscale IPv4 addresses, best first,
 * and the gateway port. The phone validates each address against its own private-network rules before dialing one.
 */
const mobileComputerRoutesResultSchema = z.strictObject({
    addresses: z.array(z.ipv4()).min(1).max(8),
    port: z.number().int().min(1).max(65_535),
});

const mobileConnectionHandshakeTimingSchema = z.strictObject({
    handshakeMs: z.number().nonnegative(),
    dialMs: z.number().nonnegative().optional(),
    clientGraceMs: z.number().nonnegative().optional(),
    clientOpenMs: z.number().nonnegative().optional(),
    confirmWaitMs: z.number().nonnegative().optional(),
});

const mobileConnectionRelayDiagnosticsSchema = z.strictObject({
    configured: z.boolean(),
    state: z.enum(['connecting', 'online', 'offline']),
    lastFailure: mobileRelayFailureSchema.optional(),
    pingRttMs: z.number().nonnegative().optional(),
    pingSampledAt: z.number().int().positive().optional(),
    standbyReady: z.boolean(),
    connectedSince: z.number().int().positive().optional(),
    reconnectCount: z.number().int().nonnegative(),
});

export const mobileConnectionDiagnosticsResultSchema = z.strictObject({
    sampledAt: z.number().int().positive(),
    route: z.enum(['lan', 'relay']),
    connectedAt: z.number().int().positive().optional(),
    serverBufferedBytes: z.number().int().nonnegative(),
    handshake: mobileConnectionHandshakeTimingSchema.optional(),
    relay: mobileConnectionRelayDiagnosticsSchema.optional(),
});

export const mobileConnectionSpeedTestParametersSchema = z.strictObject({
    mode: z.enum(['ping', 'upload', 'download']),
    payload: z.string().max(MOBILE_SPEED_TEST_MAX_BYTES).optional(),
    responseBytes: z.number().int().min(0).max(MOBILE_SPEED_TEST_MAX_BYTES).optional(),
});

export const mobileConnectionSpeedTestResultSchema = z.strictObject({
    serverTime: z.number().int().positive(),
    receivedBytes: z.number().int().nonnegative(),
    payload: z.string().max(MOBILE_SPEED_TEST_MAX_BYTES).optional(),
});

export type MobileConnectionDiagnostics = z.infer<typeof mobileConnectionDiagnosticsResultSchema>;
export type MobileConnectionSpeedTestParameters = z.infer<
    typeof mobileConnectionSpeedTestParametersSchema
>;
export type MobileConnectionSpeedTestResult = z.infer<typeof mobileConnectionSpeedTestResultSchema>;

/**
 * The paired computer's own identity as phones see it, plus self-service connection diagnostics.
 */
export const mobileComputerMethods = {
    /**
     * A pairing link carries the addresses the computer had at pairing time, which go stale once it joins another
     * network. Every role reads the current ones after connecting (over the Relay too), so a direct path works again
     * without pairing anew. It reveals only this computer's private addresses, which the pairing link already did.
     */
    'mobile.computer.routes': {
        ...commandPolicy('server', 'read', ['sessions.read']),
        params: z.strictObject({}).default({}),
        result: mobileComputerRoutesResultSchema,
    },
    /**
     * Renames this computer for every paired phone by writing `mobile.computerName`. It carries `projects.write`, the
     * grant that already arranges this computer's Projects, rather than `settings.write`, which no phone holds; the
     * role allowlist confines it to control devices.
     */
    'mobile.computer.rename': {
        ...commandPolicy('server', 'write', ['projects.write']),
        params: mobileComputerRenameParametersSchema,
        result: mobileComputerRenameResultSchema,
    },
    /**
     * Content-free connection and Relay leg diagnostics for the requesting phone's own socket.
     */
    'mobile.connection.diagnostics': {
        ...commandPolicy('server', 'read', ['sessions.read']),
        params: z.strictObject({}).default({}),
        result: mobileConnectionDiagnosticsResultSchema,
    },
    /**
     * Bounded on-demand echo/upload/download probe for measuring throughput and loaded RTT over the active route.
     */
    'mobile.connection.speedTest': {
        ...commandPolicy('server', 'read', ['sessions.read']),
        params: mobileConnectionSpeedTestParametersSchema,
        result: mobileConnectionSpeedTestResultSchema,
    },
} as const satisfies Record<string, MethodSpec>;
