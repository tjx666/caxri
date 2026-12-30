import type { StructuredLogger } from '@caxri/system';

import type { AgentChatService } from '../agent-chat';
import type { AgentEnvironment } from '../agents';
import type { CaxriDatabase } from '../db';
import type { DomainHandlers } from '../domain-services';
import type { TerminalManager } from '../terminal';
import { createAgentSessionSendHandler } from './send';
import { createAgentSessionTranscriptHandler } from './transcript';

interface AgentSessionHandlerOptions {
    agentChat: Pick<AgentChatService, 'send' | 'delegation'>;
    database: CaxriDatabase;
    environment?: AgentEnvironment;
    logger?: StructuredLogger;
    terminals: Pick<TerminalManager, 'agentLaunchId' | 'submitAgentExact'>;
}

/**
 * Combines the `agent.session.*` domain handlers (`send` and creator `transcript`) behind one composition entry point.
 */
export function createAgentSessionHandlers({
    agentChat,
    database,
    environment,
    logger,
    terminals,
}: AgentSessionHandlerOptions): Pick<
    DomainHandlers,
    'agent.session.sendInternal' | 'agent.session.transcriptInternal'
> {
    return {
        ...createAgentSessionSendHandler({ agentChat, database, terminals }),
        ...createAgentSessionTranscriptHandler({ agentChat, database, environment, logger }),
    };
}
