import { useState } from 'react';

import type { AgentChatHtmlRenderReference } from '@caxri/protocol';

import type { MobileTheme } from '../../../theme/tokens';
import { AgentChatHtmlRenderModal } from './agent-chat-html-render-modal';
import { HtmlRenderInlineCard } from './html-render-inline-card';

/**
 * Controlled inline HTML visual cards inside the Chat timeline, backed by a bounded active-WebView slot pool and a
 * shared fullscreen modal viewer.
 */
export const AgentChatHtmlRenderList = ({
    htmlRenders,
    terminalId,
    theme,
}: {
    htmlRenders: readonly AgentChatHtmlRenderReference[] | undefined;
    terminalId: string | undefined;
    theme: MobileTheme;
}) => {
    const [selected, setSelected] = useState<AgentChatHtmlRenderReference | null>(null);
    if (!htmlRenders || htmlRenders.length === 0) return null;
    return (
        <>
            {htmlRenders.map((render) => (
                <HtmlRenderInlineCard
                    key={render.renderId}
                    onOpenFullscreen={() => setSelected(render)}
                    render={render}
                    terminalId={terminalId}
                    theme={theme}
                />
            ))}
            <AgentChatHtmlRenderModal
                onClose={() => setSelected(null)}
                render={selected}
                terminalId={terminalId}
                theme={theme}
            />
        </>
    );
};
