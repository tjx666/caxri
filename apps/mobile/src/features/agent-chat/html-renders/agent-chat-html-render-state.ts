import type { LoadedMobileChatHtmlRender } from './agent-chat-html-render-loader';

export type HtmlRenderLoadState =
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'offline' }
    | { status: 'missing' }
    | { status: 'error' }
    | { status: 'ready'; html: string; instanceId: string };

const MAX_RENDER_PROCESS_RELOADS = 1;

/**
 * Allows only the WebView's own initial `about:blank` shell and sandboxed `about:srcdoc` frame; any external navigation
 * attempt is rejected.
 */
export const isAllowedHtmlRenderFrameUrl = (url: string): boolean =>
    url === 'about:blank' || url.startsWith('about:srcdoc');

/**
 * Maps a non-ready HTML card failure/offline status to the shared localized copy and `ScreenState` kind used by both
 * inline cards and the fullscreen modal viewer.
 */
export const resolveHtmlRenderStateCopy = (status: 'error' | 'missing' | 'offline') => {
    if (status === 'offline')
        return {
            actionKey: 'sessions.banner.reconnectNow' as const,
            detailKey: 'chat.htmlRender.offline' as const,
            kind: 'offline' as const,
            titleKey: 'chat.htmlRender.offlineTitle' as const,
        };
    if (status === 'missing')
        return {
            actionKey: undefined,
            detailKey: 'chat.htmlRender.unavailable' as const,
            kind: 'empty' as const,
            titleKey: 'chat.htmlRender.unavailableTitle' as const,
        };
    return {
        actionKey: 'chat.htmlRender.retry' as const,
        detailKey: 'chat.htmlRender.loadFailed' as const,
        kind: 'error' as const,
        titleKey: 'chat.htmlRender.loadFailedTitle' as const,
    };
};

/**
 * Subtitle key for one HTML visual card row in the Chat timeline. A card already present in the in-memory cache can
 * still open offline, so it keeps the ordinary "Visual card" subtitle instead of claiming the user must reconnect.
 */
export const htmlRenderListSubtitleKey = ({
    isCached,
    isConnected,
}: {
    isCached: boolean;
    isConnected: boolean;
}): 'chat.htmlRender.cardOffline' | 'chat.htmlRender.tapToView' =>
    isConnected || isCached ? 'chat.htmlRender.tapToView' : 'chat.htmlRender.cardOffline';

/**
 * Derives the modal viewer's current state. Renderer crash recovery is checked BEFORE `cached` so repeated WebView
 * process crashes surface the error `ScreenState` with Retry both online and offline rather than keeping the dead
 * cached WebView mounted.
 */
export const resolveHtmlRenderModalState = ({
    asyncState,
    cached,
    canFetch,
    hasRenderCrashed,
    requestKey,
}: {
    asyncState: { key: string; state: HtmlRenderLoadState } | undefined;
    cached: LoadedMobileChatHtmlRender | undefined;
    canFetch: boolean;
    hasRenderCrashed: boolean;
    requestKey: string | null;
}): HtmlRenderLoadState => {
    if (hasRenderCrashed) return { status: 'error' };
    if (cached)
        return {
            status: 'ready',
            html: cached.html,
            instanceId: `${cached.renderId}-cached`,
        };
    if (!canFetch || requestKey === null) return { status: 'offline' };
    if (asyncState?.key === requestKey) return asyncState.state;
    return { status: 'loading' };
};

/**
 * Advances the WebView renderer crash counter: reloads once automatically, then marks the viewer as crashed so the
 * error recovery screen appears.
 */
export const nextHtmlRenderCrashOutcome = (
    crashCount: number,
): { hasCrashed: boolean; nextCrashCount: number; shouldReload: boolean } =>
    crashCount < MAX_RENDER_PROCESS_RELOADS
        ? { hasCrashed: false, nextCrashCount: crashCount + 1, shouldReload: true }
        : { hasCrashed: true, nextCrashCount: crashCount, shouldReload: false };

/**
 * Separates local WebView rebuild from network refetch on Retry: when cached HTML is already available (including while
 * offline), rebuilding the WebView directly avoids bypassing the cache and stranding an offline reader.
 */
export const resolveHtmlRenderRetryMode = ({
    hasCached,
}: {
    hasCached: boolean;
}): 'rebuild-webview' | 'refetch' => (hasCached ? 'rebuild-webview' : 'refetch');
