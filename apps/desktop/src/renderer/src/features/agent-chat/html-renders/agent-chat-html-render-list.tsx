import type { AgentChatHtmlRenderReference } from '@caxri/protocol';

import { useAgentChatTerminal } from '../hooks/use-agent-chat-terminal';
import { useAgentChatVersions } from '../versions/use-agent-chat-versions';
import { AgentChatHtmlRenderCard } from './agent-chat-html-render-card';

/**
 * Renders every HTML visual card mounted on a turn, resolving the owning Terminal and optional earlier-version scope
 * from the Chat contexts.
 */
export function AgentChatHtmlRenderList({
    htmlRenders,
    turnId,
}: {
    htmlRenders: readonly AgentChatHtmlRenderReference[] | undefined;
    turnId: string;
}) {
    const terminalId = useAgentChatTerminal();
    const versions = useAgentChatVersions();
    if (!terminalId || !htmlRenders || htmlRenders.length === 0) return null;
    const versionId = versions?.versionIdForTurn(turnId);
    return (
        <>
            {htmlRenders.map((render) => (
                <AgentChatHtmlRenderCard
                    key={render.renderId}
                    render={render}
                    terminalId={terminalId}
                    versionId={versionId}
                />
            ))}
        </>
    );
}
