import type { HtmlRenderReadResult } from '@caxri/protocol';
import { CaxriError } from '@caxri/protocol';

import type { CaxriDatabase } from '../../db';
import { htmlRenderConversationKey } from '../../db';
import { requireChatTerminal } from '../chat-launch';
import { chatStateStore } from '../chat-state-store';
import type { HtmlRenderBlobStore } from './store';

/**
 * Reads one authorized immutable HTML card snapshot for a Chat Terminal or an archived Chat version belonging to it.
 */
export function readChatHtmlRender(
    dependencies: { database: CaxriDatabase; store: HtmlRenderBlobStore },
    parameters: { terminalId: string; renderId: string; versionId?: string },
): HtmlRenderReadResult {
    const terminal = requireChatTerminal(dependencies.database, parameters.terminalId);
    const conversationKey = htmlRenderConversationKey(terminal.id, terminal.agentSessionId);
    const metadata = chatStateStore(dependencies.database).htmlRenders.getAuthorizedBlob(
        terminal.id,
        conversationKey,
        parameters.renderId,
        parameters.versionId,
    );
    if (!metadata) {
        throw new CaxriError('NOT_FOUND', 'HTML card is not available in this Chat');
    }
    const html = dependencies.store.readBlob(metadata.renderId);
    if (html === undefined) {
        throw new CaxriError('NOT_FOUND', 'HTML card content is missing from storage');
    }
    return {
        renderId: metadata.renderId,
        title: metadata.title,
        ...(metadata.height !== null && { height: metadata.height }),
        html,
        byteSize: metadata.byteSize,
        createdAt: metadata.createdAt,
    };
}
