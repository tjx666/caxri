import { useEffect, useMemo, useRef, useState } from 'react';

import type { AgentChatHtmlRenderReference } from '@caxri/protocol';
import * as Crypto from 'expo-crypto';

import { useMobileClient } from '../../connection/mobile-client-provider';
import {
    bytesToHex,
    htmlRenderCacheKey,
    loadMobileChatHtmlRender,
    mobileHtmlRenderCache,
    mobileHtmlRenderFetcher,
} from './agent-chat-html-render-loader';
import type { HtmlRenderLoadState } from './agent-chat-html-render-state';
import {
    nextHtmlRenderCrashOutcome,
    resolveHtmlRenderModalState,
    resolveHtmlRenderRetryMode,
} from './agent-chat-html-render-state';

const sha256Hex = async (bytes: Uint8Array): Promise<string> => {
    const buffer = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, new Uint8Array(bytes));
    return bytesToHex(new Uint8Array(buffer));
};

/**
 * Shared chunked loader, cache reader, and cross-platform WebView crash/retry state for one HTML visual card. Used by
 * both inline timeline cards (when holding an active inline slot) and the fullscreen modal viewer.
 */
export function useHtmlRenderContent({
    enabled,
    render,
    terminalId,
}: {
    enabled: boolean;
    render: AgentChatHtmlRenderReference;
    terminalId: string | undefined;
}) {
    const { connectionScopeKey, request, retryConnection, status } = useMobileClient();
    const [attempt, setAttempt] = useState(0);
    const [generation, setGeneration] = useState(0);
    const [hasRenderCrashed, setHasRenderCrashed] = useState(false);
    const crashCountReference = useRef(0);
    const [asyncState, setAsyncState] = useState<{ key: string; state: HtmlRenderLoadState }>();

    const { renderId } = render;
    const canFetch = Boolean(terminalId && connectionScopeKey !== null && status === 'connected');
    const cacheKey = htmlRenderCacheKey(connectionScopeKey, terminalId, renderId);
    const cached = useMemo(
        () => (enabled && cacheKey ? mobileHtmlRenderCache.get(cacheKey) : undefined),
        // Re-check the cache after a live fetch writes to it; skip `get()` when disabled so placeholders do not bump LRU.
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `asyncState` signals when the effect populated `mobileHtmlRenderCache`.
        [asyncState, cacheKey, enabled],
    );
    const requestKey = canFetch
        ? `${connectionScopeKey}:${terminalId}:${renderId}:${attempt}`
        : null;

    useEffect(() => {
        if (!enabled || !requestKey || !terminalId || !cacheKey || cached) return;
        const controller = new AbortController();
        void mobileHtmlRenderFetcher
            .load(
                cacheKey,
                (loaderSignal) =>
                    loadMobileChatHtmlRender({
                        readChunk: (chunkIndex) =>
                            request('mobile.agentChat.readHtmlRender', {
                                terminalId,
                                renderId,
                                chunkIndex,
                            }),
                        sha256Hex,
                        signal: loaderSignal,
                    }),
                controller.signal,
            )
            .then((loaded) => {
                if (controller.signal.aborted) return;
                if (!loaded) {
                    setAsyncState({ key: requestKey, state: { status: 'missing' } });
                    return;
                }
                setAsyncState({
                    key: requestKey,
                    state: {
                        status: 'ready',
                        html: loaded.html,
                        instanceId: `${loaded.renderId}-${Date.now()}`,
                    },
                });
            })
            .catch(() => {
                if (controller.signal.aborted) return;
                setAsyncState({ key: requestKey, state: { status: 'error' } });
            });
        return () => controller.abort();
    }, [attempt, cacheKey, cached, enabled, renderId, request, requestKey, terminalId]);

    const state = useMemo<HtmlRenderLoadState>(
        () =>
            resolveHtmlRenderModalState({
                asyncState,
                cached,
                canFetch,
                hasRenderCrashed,
                requestKey,
            }),
        [asyncState, cached, canFetch, hasRenderCrashed, requestKey],
    );

    const handleRenderProcessGone = (): void => {
        const outcome = nextHtmlRenderCrashOutcome(crashCountReference.current);
        crashCountReference.current = outcome.nextCrashCount;
        if (outcome.shouldReload) {
            setGeneration((current) => current + 1);
            return;
        }
        if (outcome.hasCrashed) setHasRenderCrashed(true);
    };

    const handleRetry = (): void => {
        crashCountReference.current = 0;
        setHasRenderCrashed(false);
        const mode = resolveHtmlRenderRetryMode({ hasCached: cached !== undefined });
        if (mode === 'rebuild-webview') {
            setGeneration((current) => current + 1);
            return;
        }
        setGeneration(0);
        setAttempt((current) => current + 1);
    };

    return {
        cacheKey,
        generation,
        handleRenderProcessGone,
        handleRetry,
        isCached:
            cached !== undefined || (cacheKey !== null && mobileHtmlRenderCache.has(cacheKey)),
        isConnected: status === 'connected',
        isReconnecting: status === 'connecting',
        onReconnect: retryConnection,
        state,
    };
}
