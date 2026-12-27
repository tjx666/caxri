import { eq } from 'drizzle-orm';

import type { CaxriDrizzleDatabase } from '../../connection';
import { agentChatSnapshots } from '../../schema';

/**
 * Raw persisted tail snapshot row for one bound Agent Chat.
 */
export interface StoredAgentChatSnapshot {
    agentSessionId: string;
    snapshotJson: string;
    updatedAt: number;
}

/**
 * Pure CRUD for `agent_chat_snapshots`: bounded settled Chat tail snapshots kept for instant cold reopen while the
 * provider process resumes. The Agent Chat domain owns serialization, bounds, staleness checks, and invalidation.
 */
export class AgentChatSnapshotsModel {
    constructor(private readonly database: CaxriDrizzleDatabase) {}

    get(terminalId: string): StoredAgentChatSnapshot | undefined {
        return this.database
            .select({
                agentSessionId: agentChatSnapshots.agentSessionId,
                snapshotJson: agentChatSnapshots.snapshotJson,
                updatedAt: agentChatSnapshots.updatedAt,
            })
            .from(agentChatSnapshots)
            .where(eq(agentChatSnapshots.terminalId, terminalId))
            .get();
    }

    /**
     * Upserts the Chat's tail snapshot. A late flush may land after its Terminal was deleted; the foreign key failure
     * is ignored because there is no Chat left to hydrate.
     */
    save(terminalId: string, agentSessionId: string, snapshotJson: string, now = Date.now()): void {
        try {
            this.database
                .insert(agentChatSnapshots)
                .values({
                    terminalId,
                    agentSessionId,
                    snapshotJson,
                    updatedAt: now,
                })
                .onConflictDoUpdate({
                    target: agentChatSnapshots.terminalId,
                    set: {
                        agentSessionId,
                        snapshotJson,
                        updatedAt: now,
                    },
                })
                .run();
        } catch (error) {
            if (!(error instanceof Error) || !error.message.includes('FOREIGN KEY')) throw error;
        }
    }

    remove(terminalId: string): void {
        this.database
            .delete(agentChatSnapshots)
            .where(eq(agentChatSnapshots.terminalId, terminalId))
            .run();
    }
}
