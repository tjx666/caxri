import type { MethodResult, ServerEvent } from '@caxri/protocol';
import {
    externalUrlOrigin,
    isExternalUrlTrusted,
    parseExternalHttpUrl,
    trustableParentHostname,
} from '@caxri/protocol';

export type ExternalOpenDecision = 'open_once' | 'trust' | 'trust_parent' | 'cancel';

export interface ExternalUrlDependencies {
    getTrustedDomains(): Promise<readonly string[]>;
    open(url: string): Promise<void>;
    prompt(url: URL, parentHostname?: string): Promise<ExternalOpenDecision>;
    trust(domain: string): Promise<void>;
}

export interface ExternalOpenOptions {
    allowTrust: boolean;
}

/**
 * Validates and opens a Renderer-submitted URL without giving the Renderer native authority.
 */
export async function openExternalUrl(
    input: string,
    dependencies: ExternalUrlDependencies,
    options: ExternalOpenOptions,
): Promise<MethodResult<'external.open'>> {
    const parsed = parseExternalHttpUrl(input);
    if (!parsed.ok) return { status: 'rejected', reason: parsed.reason };
    const { url } = parsed;
    const rules = await dependencies.getTrustedDomains();
    if (!isExternalUrlTrusted(url, rules)) {
        const parentHostname = options.allowTrust ? trustableParentHostname(url) : undefined;
        const decision = await dependencies.prompt(url, parentHostname);
        if (decision === 'cancel') return { status: 'canceled' };
        if (decision === 'trust' || decision === 'trust_parent') {
            if (!options.allowTrust) return { status: 'canceled' };
            /**
             * The wildcard rule is written only when this call is the one that offered it. A `trust_parent` arriving
             * without a candidate means the dialog and the decision disagree, and the wider rule is exactly the thing
             * that must not be persisted on a disagreement.
             */
            if (decision === 'trust_parent' && !parentHostname) return { status: 'canceled' };
            await dependencies.trust(
                parentHostname && decision === 'trust_parent'
                    ? `${url.protocol}//*.${parentHostname}`
                    : externalUrlOrigin(url),
            );
        }
    }
    await dependencies.open(url.toString());
    return { status: 'opened' };
}

/**
 * Caches `security.trustedDomains` in Desktop Main so opening an already-trusted link does not block on a fresh
 * `settings.get` round-trip when Server Core's ordered lane is busy. Invalidated whenever Main observes
 * `settings.changed`, a host reconnect, a ready runtime transition, or a trust update; concurrent cold reads share one
 * in-flight request, and a mid-flight invalidation discards that stale answer instead of caching it.
 */
export function createTrustedDomainsCache(load: () => Promise<readonly string[]>) {
    let cached: readonly string[] | undefined;
    let inFlight: Promise<readonly string[]> | undefined;
    let generation = 0;

    function invalidate(): void {
        generation += 1;
        cached = undefined;
        inFlight = undefined;
    }

    return {
        get(): Promise<readonly string[]> {
            if (cached !== undefined) return Promise.resolve(cached);
            if (inFlight !== undefined) return inFlight;
            const readGeneration = generation;
            const request = (async () => {
                try {
                    const domains = await load();
                    if (generation === readGeneration) cached = domains;
                    return domains;
                } finally {
                    if (generation === readGeneration) inFlight = undefined;
                }
            })();
            inFlight = request;
            return request;
        },
        invalidate,
        observe(event: ServerEvent): void {
            if (
                event.event === 'settings.changed' ||
                event.event === 'host.connectionChanged' ||
                (event.event === 'runtime.status' && event.payload.status === 'ready')
            )
                invalidate();
        },
        set(domains: readonly string[]): void {
            generation += 1;
            cached = domains;
            inFlight = undefined;
        },
    };
}
