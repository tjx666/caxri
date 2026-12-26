import type { IncomingMessage } from 'node:http';

const WINDOW_MS = 60_000;
const DEFAULT_MAX_SOURCES = 10_000;

/**
 * Pre-authentication budget per source address: a sliding one-minute attempt window plus a cap on sockets that have not
 * yet proved anything. Authenticated sockets release their pending slot, so a busy host is never throttled by its own
 * established connections.
 */
export class SourceAdmission {
    readonly #attempts = new Map<string, number[]>();
    readonly #pending = new Map<string, number>();
    readonly #attemptsPerMinute: number;
    readonly #pendingLimit: number;
    readonly #maxSources: number;
    readonly #now: () => number;

    constructor(options: {
        attemptsPerMinute: number;
        pendingLimit: number;
        maxSources?: number;
        now?: () => number;
    }) {
        this.#attemptsPerMinute = options.attemptsPerMinute;
        this.#pendingLimit = options.pendingLimit;
        this.#maxSources = options.maxSources ?? DEFAULT_MAX_SOURCES;
        this.#now = options.now ?? Date.now;
    }

    #prune(times: number[], now: number): number {
        let write = 0;
        for (const time of times) {
            if (!(now - time < WINDOW_MS)) {
                continue;
            }

            times[write] = time;
            write += 1;
        }
        times.length = write;
        return write;
    }

    /**
     * Records one attempt and reports why it is refused, or `undefined` when admitted. An admitted attempt holds a
     * pending slot until `release` runs.
     */
    admit(
        source: string,
        shouldCountAttempt: boolean,
    ): 'rate-limited' | 'source-pending' | undefined {
        const now = this.#now();
        if (shouldCountAttempt) {
            const existing = this.#attempts.get(source);
            if (existing && this.#prune(existing, now) > 0) {
                if (existing.length >= this.#attemptsPerMinute) return 'rate-limited';
                existing.push(now);
            } else {
                // Re-insert after expiry so Map iteration order tracks the refreshed bucket's recency.
                if (existing) this.#attempts.delete(source);
                // Sweep expired buckets before evicting the oldest entry; never reject a new legitimate source just
                // because the map is full.
                if (this.#attempts.size >= this.#maxSources) {
                    this.sweep(now);
                    while (this.#attempts.size >= this.#maxSources) {
                        const oldest = this.#attempts.keys().next().value;
                        if (oldest === undefined) break;
                        this.#attempts.delete(oldest);
                    }
                }
                this.#attempts.set(source, [now]);
            }
        }
        const pending = this.#pending.get(source) ?? 0;
        if (pending >= this.#pendingLimit) return 'source-pending';
        this.#pending.set(source, pending + 1);
        return undefined;
    }

    release(source: string): void {
        const pending = (this.#pending.get(source) ?? 1) - 1;
        if (pending <= 0) this.#pending.delete(source);
        else this.#pending.set(source, pending);
    }

    /**
     * Drops attempt windows that aged out so idle sources do not accumulate.
     */
    sweep(now = this.#now()): void {
        for (const [source, times] of this.#attempts) {
            if (this.#prune(times, now) === 0) this.#attempts.delete(source);
        }
    }
}

/**
 * The address used only for rate limiting; it is never logged.
 */
export const sourceAddress = (request: IncomingMessage, isProxyTrusted: boolean): string => {
    if (isProxyTrusted) {
        const forwarded = request.headers['x-forwarded-for'];
        const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)
            ?.split(',', 1)[0]
            ?.trim();
        if (first) return first;
    }
    return request.socket.remoteAddress ?? 'unknown';
};
