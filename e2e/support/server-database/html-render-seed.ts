import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

import { chatStateStore } from '../../../apps/server/src/domains/agent-chat/chat-state-store';
import { HtmlRenderBlobStore } from '../../../apps/server/src/domains/agent-chat/html-renders/store';
import { CaxriDatabase, htmlRenderConversationKey } from '../../../apps/server/src/domains/db';

interface SeedCard {
    renderId: string;
    title: string;
    height?: number;
    html: string;
}

interface Input {
    testDirectory: string;
    sessionId: string;
    turnId: string;
    cards: SeedCard[];
}

/**
 * Seeds immutable HTML visual card blobs and branch-scoped mounts on `turnId` in the isolated Server database so mobile
 * acceptance scenarios can verify real chunked transfer, inline rendering, slot capping, and fullscreen viewing.
 */
export function run(input: Input): { terminalId: string; count: number } {
    const userDataPath = join(input.testDirectory, 'user-data');
    const database = new CaxriDatabase(join(userDataPath, 'caxri.db'));
    const store = new HtmlRenderBlobStore(userDataPath);
    try {
        const terminal = database.listTerminals(input.sessionId).at(0);
        if (!terminal) throw new Error('The Chat Session has no Terminal');
        const conversationKey = htmlRenderConversationKey(terminal.id, terminal.agentSessionId);
        const model = chatStateStore(database).htmlRenders;
        const now = Date.now();
        for (const [index, card] of input.cards.entries()) {
            const bytes = Buffer.from(card.html, 'utf8');
            const digest = createHash('sha256').update(bytes).digest('hex');
            store.writeBlob(card.renderId, card.html);
            model.savePublished({
                renderId: card.renderId,
                digest,
                byteSize: bytes.byteLength,
                terminalId: terminal.id,
                conversationKey,
                turnIdHint: input.turnId,
                title: card.title,
                height: card.height ?? null,
                sourcePath: null,
                requestKey: `seed-${card.renderId}`,
                createdAt: now + index,
            });
        }
        return { terminalId: terminal.id, count: input.cards.length };
    } finally {
        database.close();
    }
}
