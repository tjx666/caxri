import { useEffect, useRef, useState } from 'react';

import type { HtmlRenderParentMessage, HtmlRenderThemePayload } from '@caxri/protocol';
import {
    encodeHtmlRenderThemeFragment,
    HTML_RENDER_MESSAGE_CHANNEL,
    HTML_RENDER_MESSAGE_VERSION,
} from '@caxri/protocol';

import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../../../components/ui/dialog';
import { useTranslation } from '../../../i18n';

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
}: {
    instanceId: string;
    theme: HtmlRenderThemePayload;
    title: string;
    url: string;
}) {
    const iframeReference = useRef<HTMLIFrameElement>(null);
    // Capture the theme fragment once per mount so live theme changes sync over postMessage without reloading.
    const [initialSource] = useState(() => `${url}${encodeHtmlRenderThemeFragment(theme)}`);
    useEffect(() => {
        postTheme(iframeReference.current, instanceId, theme);
    }, [instanceId, theme]);
    return (
        <iframe
            className="block h-[82vh] w-full border-0 bg-transparent"
            ref={iframeReference}
            referrerPolicy="no-referrer"
            sandbox="allow-scripts"
            src={initialSource}
            title={title}
            onLoad={() => postTheme(iframeReference.current, instanceId, theme)}
        />
    );
}

/**
 * Fullscreen modal viewer for an inline Agent Chat HTML card, keeping the same offline sandbox and live theme sync.
 */
export function AgentChatHtmlRenderDialog({
    instanceId,
    open,
    theme,
    title,
    url,
    onOpenChange,
}: {
    instanceId: string;
    open: boolean;
    theme: HtmlRenderThemePayload;
    title: string;
    url: string;
    onOpenChange: (isOpen: boolean) => void;
}) {
    const { t } = useTranslation();
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                className="w-[min(1200px,calc(100vw-48px))] max-w-none overflow-hidden p-0"
                closeLabel={t('agentChat.htmlRender.closeFullscreen')}
            >
                <DialogHeader>
                    <DialogTitle className="truncate">{title}</DialogTitle>
                </DialogHeader>
                {open && (
                    <DialogHtmlFrame
                        instanceId={instanceId}
                        key={url}
                        theme={theme}
                        title={title}
                        url={url}
                    />
                )}
            </DialogContent>
        </Dialog>
    );
}
