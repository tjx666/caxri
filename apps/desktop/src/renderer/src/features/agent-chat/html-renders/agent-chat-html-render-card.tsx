import { useEffect, useEffectEvent, useRef, useState } from 'react';

import type {
    AgentChatHtmlRenderReference,
    HtmlRenderParentMessage,
    HtmlRenderThemePayload,
} from '@caxri/protocol';
import {
    clampHtmlRenderHeight,
    createHtmlRenderHeightFollower,
    encodeHtmlRenderThemeFragment,
    HTML_RENDER_MAX_INLINE_HEIGHT,
    HTML_RENDER_MESSAGE_CHANNEL,
    HTML_RENDER_MESSAGE_VERSION,
    parseHtmlRenderChildMessage,
} from '@caxri/protocol';
import { CircleAlert, LayoutTemplate, Maximize2 } from 'lucide-react';

import { LoadingSkeleton } from '../../../components/loading-skeleton';
import { Button } from '../../../components/ui/button';
import { Spinner } from '../../../components/ui/spinner';
import { Tooltip } from '../../../components/ui/tooltip';
import { useTranslation } from '../../../i18n';
import { environmentOfTerminal } from '../../../lib/environment-routing';
import { useCaxriQuery } from '../../../queries/client';
import { AgentChatHtmlRenderDialog } from './agent-chat-html-render-dialog';
import {
    getCachedHtmlRenderHeight,
    htmlRenderHeightKey,
    quantizeHtmlRenderWidth,
    setCachedHtmlRenderHeight,
} from './html-render-heights';
import { useHtmlRenderTheme } from './use-html-render-theme';

function postParentMessage(
    iframe: HTMLIFrameElement | null,
    message: HtmlRenderParentMessage,
): void {
    iframe?.contentWindow?.postMessage(message, '*');
}

const READY_TIMEOUT_MS = 400;

function HtmlRenderFrame({
    height,
    heightKey,
    instanceId,
    theme,
    title,
    url,
    onEvicted,
    onHeightChange,
}: {
    height: number;
    heightKey: string;
    instanceId: string;
    theme: HtmlRenderThemePayload;
    title: string;
    url: string;
    onEvicted: () => void;
    onHeightChange: (key: string, nextHeight: number) => void;
}) {
    const iframeReference = useRef<HTMLIFrameElement>(null);
    const isReadyReference = useRef(false);
    const readyTimerReference = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const followerReference = useRef<ReturnType<typeof createHtmlRenderHeightFollower> | null>(
        null,
    );
    // Capture the initial hash fragment once per URL so theme switches push via postMessage without reloading.
    const [initialSource] = useState(() => `${url}${encodeHtmlRenderThemeFragment(theme)}`);

    useEffect(() => {
        return () => {
            if (readyTimerReference.current !== undefined) {
                clearTimeout(readyTimerReference.current);
            }
        };
    }, []);

    useEffect(() => {
        followerReference.current = createHtmlRenderHeightFollower();
        postParentMessage(iframeReference.current, {
            channel: HTML_RENDER_MESSAGE_CHANNEL,
            version: HTML_RENDER_MESSAGE_VERSION,
            instanceId,
            type: 'measure',
        });
    }, [heightKey, instanceId]);

    useEffect(() => {
        postParentMessage(iframeReference.current, {
            channel: HTML_RENDER_MESSAGE_CHANNEL,
            version: HTML_RENDER_MESSAGE_VERSION,
            instanceId,
            type: 'theme',
            theme,
        });
    }, [instanceId, theme]);

    const handleMessage = useEffectEvent((event: MessageEvent): void => {
        if (event.source !== iframeReference.current?.contentWindow) return;
        const parsed = parseHtmlRenderChildMessage(event.data, instanceId);
        if (!parsed) return;
        if (parsed.type === 'ready') {
            isReadyReference.current = true;
            if (readyTimerReference.current !== undefined) {
                clearTimeout(readyTimerReference.current);
                readyTimerReference.current = undefined;
            }
            return;
        }
        if (parsed.type !== 'height') return;
        const follower = followerReference.current ?? createHtmlRenderHeightFollower();
        followerReference.current = follower;
        const followed = follower(parsed.height, performance.now());
        const clamped = Math.min(HTML_RENDER_MAX_INLINE_HEIGHT, followed);
        setCachedHtmlRenderHeight(heightKey, clamped);
        onHeightChange(heightKey, clamped);
    });

    useEffect(() => {
        window.addEventListener('message', handleMessage);
        return () => window.removeEventListener('message', handleMessage);
    }, []);

    return (
        <iframe
            className="block w-full border-0 bg-transparent"
            ref={iframeReference}
            referrerPolicy="no-referrer"
            sandbox="allow-scripts"
            src={initialSource}
            style={{ height }}
            title={title}
            onLoad={() => {
                postParentMessage(iframeReference.current, {
                    channel: HTML_RENDER_MESSAGE_CHANNEL,
                    version: HTML_RENDER_MESSAGE_VERSION,
                    instanceId,
                    type: 'theme',
                    theme,
                });
                if (!isReadyReference.current && readyTimerReference.current === undefined) {
                    // An evicted local preview responds with an empty 404 body that never executes the bootstrap script.
                    readyTimerReference.current = setTimeout(() => {
                        readyTimerReference.current = undefined;
                        if (!isReadyReference.current) onEvicted();
                    }, READY_TIMEOUT_MS);
                }
            }}
        />
    );
}

/**
 * Renders one theme-adaptive, strictly sandboxed inline HTML card inside an Agent Chat turn, with auto-height sizing,
 * live theme updates, and a fullscreen dialog viewer.
 */
export function AgentChatHtmlRenderCard({
    render,
    terminalId,
    versionId,
}: {
    render: AgentChatHtmlRenderReference;
    terminalId: string;
    versionId?: string;
}) {
    const { t } = useTranslation();
    const theme = useHtmlRenderTheme();
    const containerReference = useRef<HTMLDivElement>(null);
    const [quantizedWidth, setQuantizedWidth] = useState(640);
    const [isDialogOpen, setDialogOpen] = useState(false);
    const renderKey = `${terminalId}:${render.renderId}:${versionId ?? ''}`;
    const [previousRenderKey, setPreviousRenderKey] = useState(renderKey);
    const [autoRetryCount, setAutoRetryCount] = useState(0);
    const [isUnreadyError, setUnreadyError] = useState(false);
    const [measured, setMeasured] = useState<{ key: string; height: number }>();

    // Adjusting state during render: switching versions or renders resets stale retry/error state.
    if (previousRenderKey !== renderKey) {
        setPreviousRenderKey(renderKey);
        setAutoRetryCount(0);
        setUnreadyError(false);
    }

    useEffect(() => {
        const node = containerReference.current;
        if (!node) return;
        const measure = (width: number): void => {
            setQuantizedWidth(quantizeHtmlRenderWidth(width));
        };
        measure(node.getBoundingClientRect().width);
        if (typeof ResizeObserver !== 'function') return;
        const observer = new ResizeObserver((entries) => {
            const first = entries.at(0);
            if (first) measure(first.contentRect.width);
        });
        observer.observe(node);
        return () => observer.disconnect();
    }, []);

    const environmentId = environmentOfTerminal(terminalId) ?? 'local';
    const heightKey = htmlRenderHeightKey({
        environmentId,
        renderId: render.renderId,
        quantizedWidth,
        typographyKey: theme.typographyKey,
    });
    const height =
        (measured?.key === heightKey ? measured.height : getCachedHtmlRenderHeight(heightKey)) ??
        clampHtmlRenderHeight(render.height);

    const query = useCaxriQuery(
        'htmlPreview.chatRenderUrl',
        {
            terminalId,
            renderId: render.renderId,
            ...(versionId !== undefined && { versionId }),
        },
        { retry: false, staleTime: Infinity },
    );

    const handleHeightChange = (key: string, nextHeight: number): void => {
        setMeasured((current) =>
            current?.key === key && current.height === nextHeight
                ? current
                : { key, height: nextHeight },
        );
    };

    const handleEvicted = (): void => {
        if (autoRetryCount < 1) {
            setAutoRetryCount((count) => count + 1);
            void query.refetch();
            return;
        }
        setUnreadyError(true);
    };

    const handleRetry = (): void => {
        if (query.isFetching) return;
        setUnreadyError(false);
        setAutoRetryCount(0);
        void query.refetch();
    };

    const showError = isUnreadyError || query.isError;

    return (
        <div
            className="overflow-hidden rounded-lg border border-border bg-surface"
            data-agent-chat-html-render={render.renderId}
            ref={containerReference}
        >
            <div className="flex h-9 items-center justify-between gap-2 border-b border-border px-3">
                <div className="flex min-w-0 items-center gap-2">
                    <LayoutTemplate aria-hidden="true" className="size-3.5 shrink-0 text-muted" />
                    <span className="min-w-0 truncate text-[12px] font-medium text-foreground">
                        {render.title}
                    </span>
                </div>
                {!showError && query.data ? (
                    <Tooltip content={t('agentChat.htmlRender.openFullscreen')}>
                        <Button
                            aria-label={t('agentChat.htmlRender.openFullscreen')}
                            className="size-6 shrink-0 rounded-md text-muted enabled:hover:text-foreground"
                            size="icon"
                            variant="ghost"
                            onClick={() => setDialogOpen(true)}
                        >
                            <Maximize2 aria-hidden="true" className="size-3.5" />
                        </Button>
                    </Tooltip>
                ) : (
                    <span aria-hidden="true" className="size-6 shrink-0" />
                )}
            </div>
            {showError ? (
                <div className="flex items-center justify-between gap-3 px-3 py-3 text-[12px] text-muted">
                    <span className="flex min-w-0 items-center gap-2">
                        <CircleAlert aria-hidden="true" className="size-3.5 shrink-0 text-danger" />
                        <span className="min-w-0 wrap-anywhere">
                            {t('agentChat.htmlRender.loadFailed')}
                        </span>
                    </span>
                    <Button
                        aria-busy={query.isFetching || undefined}
                        aria-disabled={query.isFetching || undefined}
                        className="shrink-0 gap-1.5"
                        size="sm"
                        variant="secondary"
                        onClick={handleRetry}
                    >
                        {query.isFetching && <Spinner className="size-3" role="presentation" />}
                        {t('agentChat.htmlRender.retry')}
                    </Button>
                </div>
            ) : query.data ? (
                <HtmlRenderFrame
                    height={height}
                    heightKey={heightKey}
                    instanceId={query.data.instanceId}
                    key={query.data.url}
                    theme={theme.payload}
                    title={render.title}
                    url={query.data.url}
                    onEvicted={handleEvicted}
                    onHeightChange={handleHeightChange}
                />
            ) : (
                <div className="overflow-hidden" style={{ height }}>
                    <LoadingSkeleton
                        className="h-full"
                        isImmediate
                        label={t('agentChat.htmlRender.loading')}
                        variant="document"
                    />
                </div>
            )}
            <AgentChatHtmlRenderDialog
                open={isDialogOpen}
                renderId={render.renderId}
                terminalId={terminalId}
                theme={theme.payload}
                title={render.title}
                versionId={versionId}
                onOpenChange={setDialogOpen}
            />
        </div>
    );
}
