import { Buffer } from 'node:buffer';

import type {
    CaxriMethod,
    DesktopOperation,
    DesktopTargetPayload,
    ServerDesktopCredential,
} from '@caxri/protocol';
import type { RawData } from 'ws';

/**
 * Interval between background Desktop lease renewals. Kept well under Server Core's `DESKTOP_LEASE_MS` (60s,
 * `apps/server/src/core/control-server-support.ts`) so a normally running Desktop renews several times per lease
 * window. `renewLeaseNow` exists because this interval alone is not enough across a macOS sleep/wake cycle: both
 * processes suspend together, so a timer that was due mid-sleep only fires once the process resumes, and Server Core's
 * independently-suspended 60s lease timer can win that race. See `DESKTOP_LEASE_GRACE_MS` on the Server side for the
 * other half of this fix.
 */
export const DESKTOP_LEASE_RENEW_MS = 20_000;

export interface ServerClientConnectOptions {
    /**
     * Methods whose replies this trusted local connection skips re-parsing with Zod because Server Core builds them
     * from already-validated models. Never set for remote or untrusted connections.
     */
    prevalidatedMethods?: ReadonlySet<CaxriMethod>;
}

/**
 * Default timeout for connecting to Server Core and for each `ServerClient` request.
 */
export const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * A single in-flight `ServerClient` request awaiting its reply or timeout.
 */
export interface PendingRequest {
    parse(value: unknown): unknown;
    reject(error: Error): void;
    resolve(value: unknown): void;
    timer?: NodeJS.Timeout;
}

export type ServerClientCredential =
    | { kind: 'operator' }
    | { kind: 'delegation-client'; clientId: string; generation: number; token: string }
    | {
          kind: 'agent';
          hostId: string;
          endpointId: string;
          generation: number;
          token: string;
      }
    | {
          kind: 'desktop';
          desktopId: string;
          credential: ServerDesktopCredential;
          handleCommand(
              operation: DesktopOperation,
              consumeTarget: () => Promise<DesktopTargetPayload>,
          ): Promise<unknown>;
      };

/**
 * Decodes a raw `ws` control-frame payload the same way regardless of whether the runtime delivered it as a Buffer, an
 * ArrayBuffer, or a Buffer array.
 */
export function controlMessageText(data: RawData): string {
    if (Buffer.isBuffer(data)) return data.toString('utf8');
    if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
    return Buffer.concat(data).toString('utf8');
}
