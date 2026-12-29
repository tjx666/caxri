import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';

import type { HtmlRenderParentMessage, HtmlRenderThemePayload } from '@caxri/protocol';
import {
    encodeHtmlRenderThemeFragment,
    HTML_RENDER_MESSAGE_CHANNEL,
    HTML_RENDER_MESSAGE_VERSION,
    parseHtmlRenderChildMessage,
} from '@caxri/protocol';
import { useQuery } from '@tanstack/react-query';
import { CircleAlert } from 'lucide-react';

import { LoadingSkeleton } from '../../../components/loading-skeleton';
import { BlockFullscreenDialog } from '../../../components/markdown/block-fullscreen-dialog';
import { Button } from '../../../components/ui/button';
import { Spinner } from '../../../components/ui/spinner';
import { useTranslation } from '../../../i18n';
import { caxri } from '../../../lib/caxri';
import { caxriQueryKey } from '../../../queries/client';

const READY_TIMEOUT_MS = 400;

function postTheme(
    iframe: HTMLIFrameElement | null,
    instanceId: string,
    theme: HtmlRenderThemePayload,
): void {
    const message: HtmlRenderParentMessage = {
        channel: HTML_RENDER_MESSAGE_CHANNEL,
        version: HTML_RENDER_MESSAGE_VERSION,
        instanceId,
        type: 'theme',
        theme,
    };
    iframe?.contentWindow?.postMessage(message, '*');
}

function DialogHtmlFrame({
    instanceId,
    theme,
    title,
    url,
    onEscape,
    onEvicted,
}: {
    instanceId: string;
    theme: HtmlRenderThemePayload;
    title: string;
    url: string;
    onEscape: () => void;
    onEvicted: () => void;
}) {
    const iframeReference = useRef<HTMLIFrameElement>(null);
    const isReadyReference = useRef(false);
    const readyTimerReference = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    // Capture the theme fragment once per mount so live theme changes sync over postMessage without reloading.
    const [initialSource] = useState(() => `${url}${encodeHtmlRenderThemeFragment(theme)}`);

    useEffect(() => {
        return () => {
            if (readyTimerReference.current !== undefined) {
                clearTimeout(readyTimerReference.current);
            }
        };
    }, []);

    useEffect(() => {
        postTheme(iframeReference.current, instanceId, theme);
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
        if (parsed.type === 'escape') onEscape();
    });

    useEffect(() => {
        window.addEventListener('message', handleMessage);
        return () => window.removeEventListener('message', handleMessage);
    }, []);

    return (
        <iframe
            className="block h-full w-full border-0 bg-transparent"
            ref={iframeReference}
            referrerPolicy="no-referrer"
            sandbox="allow-scripts"
            src={initialSource}
            title={title}
            onLoad={() => {
                postTheme(iframeReference.current, instanceId, theme);
                if (!isReadyReference.current && readyTimerReference.current === undefined) {
                    readyTimerReference.current = setTimeout(() => {
                        readyTimerReference.current = undefined;
                        if (!isReadyReference.current) onEvicted();
                    }, READY_TIMEOUT_MS);
                }
            }}
        />
    );
}

function AgentChatHtmlRenderDialogBody({
    renderId,
    terminalId,
    theme,
    title,
    versionId,
    onClose,
}: {
    renderId: string;
    terminalId: string;
    theme: HtmlRenderThemePayload;
    title: string;
    versionId?: string;
    onClose: () => void;
}) {
    const { t } = useTranslation();
    const openKey = useId();
    const autoRetryCountReference = useRef(0);
    const [isUnreadyError, setUnreadyError] = useState(false);
    // Scope the fullscreen query to each dialog open so it never reuses an evicted card URL or remounts the inline card.
    const parameters = {
        terminalId,
        renderId,
        ...(versionId !== undefined && { versionId }),
    };
    const query = useQuery({
        queryKey: [
            ...caxriQueryKey('htmlPreview.chatRenderUrl', parameters),
            'fullscreen',
            openKey,
        ],
        queryFn: () => caxri.request('htmlPreview.chatRenderUrl', parameters),
        retry: false,
        staleTime: Infinity,
        gcTime: 0,
    });

    const handleEvicted = (): void => {
        if (autoRetryCountReference.current < 1) {
            autoRetryCountReference.current += 1;
            void query.refetch();
            return;
        }
        setUnreadyError(true);
    };

    const handleRetry = (): void => {
        if (query.isFetching) return;
        setUnreadyError(false);
        autoRetryCountReference.current = 0;
        void query.refetch();
    };

    if (isUnreadyError || query.isError) {
        return (
            <div className="flex h-full items-center justify-center p-6">
                <div className="flex items-center gap-3 text-[13px] text-muted">
                    <CircleAlert aria-hidden="true" className="size-4 shrink-0 text-danger" />
                    <span className="min-w-0 wrap-anywhere">
                        {t('agentChat.htmlRender.loadFailed')}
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
            </div>
        );
    }

    if (!query.data) {
        return (
            <LoadingSkeleton
                className="h-full"
                isImmediate
                label={t('agentChat.htmlRender.loading')}
                variant="document"
            />
        );
    }

    return (
        <DialogHtmlFrame
            instanceId={query.data.instanceId}
            key={query.data.url}
            theme={theme}
            title={title}
            url={query.data.url}
            onEscape={onClose}
            onEvicted={handleEvicted}
        />
    );
}

/**
 * Fullscreen modal viewer for an inline Agent Chat HTML card, keeping the same offline sandbox and live theme sync.
 */
export function AgentChatHtmlRenderDialog({
    open,
    renderId,
    terminalId,
    theme,
    title,
    versionId,
    onOpenChange,
}: {
    open: boolean;
    renderId: string;
    terminalId: string;
    theme: HtmlRenderThemePayload;
    title: string;
    versionId?: string;
    onOpenChange: (isOpen: boolean) => void;
}) {
    return (
        <BlockFullscreenDialog
            bodyClassName="overflow-hidden"
            isOpen={open}
            title={title}
            onOpenChange={onOpenChange}
        >
            <AgentChatHtmlRenderDialogBody
                renderId={renderId}
                terminalId={terminalId}
                theme={theme}
                title={title}
                versionId={versionId}
                onClose={() => onOpenChange(false)}
            />
        </BlockFullscreenDialog>
    );
}
