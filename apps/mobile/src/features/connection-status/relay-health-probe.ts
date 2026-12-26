import { relayHealthResponseSchema, relayPaths } from '@caxri/mobile-transport';

const RELAY_HEALTH_TIMEOUT_MS = 5_000;

type RelayHealthFailureReason =
    'http-error' | 'invalid-response' | 'invalid-url' | 'network' | 'timeout';

export type RelayHealthProbeResult =
    | {
          kind: 'ok';
          rttMs: number;
          sampledAt: number;
          protocolVersion: number;
          hosts: number;
          connections: number;
          standbys: number;
          pending?: number;
          uptimeMs?: number;
          bufferedBytes?: number;
          maxBufferedBytes?: number;
      }
    | {
          kind: 'unreachable';
          reason: RelayHealthFailureReason;
          status?: number;
          sampledAt: number;
      };

/**
 * Converts a `ws:` / `wss:` Relay URL to its HTTP `/health` endpoint without preserving query strings or fragments.
 */
export function relayHealthUrl(relayUrl: string): string | null {
    const trimmed = relayUrl.trim();
    const match = /^(wss?):\/\/([^/?#]+)(\/[^?#]*)?/iu.exec(trimmed);
    if (!match) return null;
    const protocol = match[1].toLowerCase() === 'wss' ? 'https' : 'http';
    const authority = match[2];
    // Preserve optional base path prefixes on reverse-proxied Relays; match[3] may be undefined at runtime.
    const rawPath: string | undefined = match[3];
    const basePath = rawPath ? rawPath.replace(/\/+$/u, '') : '';
    return `${protocol}://${authority}${basePath}${relayPaths.health}`;
}

export interface ProbeRelayHealthOptions {
    fetchImpl?: typeof fetch;
    now?: () => number;
    signal?: AbortSignal;
    timeoutMs?: number;
}

/**
 * Probes the Relay's public `/health` endpoint directly from the phone so the Connection Status screen can still tell
 * whether the Relay itself is reachable and healthy while the Mac is offline.
 */
export async function probeRelayHealth(
    relayUrl: string,
    options: ProbeRelayHealthOptions = {},
): Promise<RelayHealthProbeResult> {
    const now = options.now ?? Date.now;
    const fetchImpl = options.fetchImpl ?? fetch;
    const timeoutMs = options.timeoutMs ?? RELAY_HEALTH_TIMEOUT_MS;
    const url = relayHealthUrl(relayUrl);
    if (!url) return { kind: 'unreachable', reason: 'invalid-url', sampledAt: now() };

    if (options.signal?.aborted)
        return { kind: 'unreachable', reason: 'network', sampledAt: now() };

    const controller = new AbortController();
    const timeoutState = { isTimedOut: false };
    const timer = setTimeout(() => {
        timeoutState.isTimedOut = true;
        controller.abort();
    }, timeoutMs);
    const onExternalAbort = (): void => {
        controller.abort();
    };
    options.signal?.addEventListener('abort', onExternalAbort, { once: true });

    const startedAt = now();
    try {
        const response = await fetchImpl(url, {
            method: 'GET',
            cache: 'no-store',
            signal: controller.signal,
        });
        const rttMs = Math.max(0, Math.round(now() - startedAt));
        if (!response.ok) {
            return {
                kind: 'unreachable',
                reason: 'http-error',
                status: response.status,
                sampledAt: now(),
            };
        }
        let json: unknown;
        try {
            json = await response.json();
        } catch {
            return { kind: 'unreachable', reason: 'invalid-response', sampledAt: now() };
        }
        const parsed = relayHealthResponseSchema.safeParse(json);
        if (!parsed.success || parsed.data.status !== 'ok')
            return { kind: 'unreachable', reason: 'invalid-response', sampledAt: now() };
        return {
            kind: 'ok',
            rttMs,
            sampledAt: now(),
            protocolVersion: parsed.data.protocolVersion,
            hosts: parsed.data.hosts,
            connections: parsed.data.connections,
            standbys: parsed.data.standbys,
            ...(parsed.data.pending !== undefined && { pending: parsed.data.pending }),
            ...(parsed.data.uptimeMs !== undefined && { uptimeMs: parsed.data.uptimeMs }),
            ...(parsed.data.bufferedBytes !== undefined && {
                bufferedBytes: parsed.data.bufferedBytes,
            }),
            ...(parsed.data.maxBufferedBytes !== undefined && {
                maxBufferedBytes: parsed.data.maxBufferedBytes,
            }),
        };
    } catch {
        return {
            kind: 'unreachable',
            reason: timeoutState.isTimedOut ? 'timeout' : 'network',
            sampledAt: now(),
        };
    } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onExternalAbort);
    }
}
