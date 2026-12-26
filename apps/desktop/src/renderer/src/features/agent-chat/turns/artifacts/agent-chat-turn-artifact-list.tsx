import type { AgentChatTurnArtifacts } from '@caxri/protocol';

import { AgentChatHtmlRenderList } from '../../html-renders/agent-chat-html-render-list';
import { AgentChatTrackerCard } from '../../tools/agent-chat-tracker-card';
import { AgentChatTurnChanges } from '../agent-chat-turn-changes';
import { AgentChatMemoryCard } from './agent-chat-memory-card';

/**
 * What a finished turn left behind, under its reply: visual HTML cards first, then changed files, saved memories, and
 * any issue or pull request created or edited.
 */
export function AgentChatTurnArtifactList({ artifacts }: { artifacts: AgentChatTurnArtifacts }) {
    return (
        <div className="mt-3 flex flex-col gap-2">
            <AgentChatHtmlRenderList
                htmlRenders={artifacts.htmlRenders}
                turnId={artifacts.turnId}
            />
            {artifacts.files.length > 0 && (
                <AgentChatTurnChanges
                    files={artifacts.files}
                    isPartial={artifacts.isPartial === true}
                    turnId={artifacts.turnId}
                />
            )}
            {artifacts.memories.map((memory) => (
                <AgentChatMemoryCard key={memory.path} memory={memory} />
            ))}
            {artifacts.trackers.map((artifact) => (
                <AgentChatTrackerCard artifact={artifact} key={artifact.url} />
            ))}
        </div>
    );
}
