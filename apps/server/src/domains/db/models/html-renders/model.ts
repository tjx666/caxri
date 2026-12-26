import { and, asc, eq, inArray, notExists, sql } from 'drizzle-orm';

import type { CaxriDrizzleDatabase } from '../../connection';
import { agentChatHtmlRenders, agentChatVersionHtmlRenders, htmlRenderBlobs } from '../../schema';

export interface HtmlRenderMountRow {
    terminalId: string;
    conversationKey: string;
    renderId: string;
    turnIdHint: string | null;
    sequence: number;
    title: string;
    height: number | null;
    sourcePath: string | null;
    requestKey: string | null;
    createdAt: number;
}

export interface HtmlRenderBlobMetadata {
    renderId: string;
    digest: string;
    byteSize: number;
    title: string;
    height: number | null;
    createdAt: number;
}

export interface PublishHtmlRenderInput {
    renderId: string;
    digest: string;
    byteSize: number;
    terminalId: string;
    conversationKey: string;
    turnIdHint: string | null;
    title: string;
    height: number | null;
    sourcePath: string | null;
    requestKey: string | null;
    createdAt: number;
}

export function htmlRenderConversationKey(
    terminalId: string,
    agentSessionId: string | null | undefined,
): string {
    if (agentSessionId) return agentSessionId;
    return `terminal:${terminalId}`;
}

/**
 * CRUD for immutable HTML render snapshots (`html_render_blobs`), branch-scoped mounts (`agent_chat_html_renders`), and
 * archived version links (`agent_chat_version_html_renders`).
 */
export class AgentChatHtmlRendersModel {
    constructor(private readonly database: CaxriDrizzleDatabase) {}

    findByRequestKey(
        terminalId: string,
        conversationKey: string,
        requestKey: string,
    ): HtmlRenderMountRow | undefined {
        return this.database
            .select()
            .from(agentChatHtmlRenders)
            .where(
                and(
                    eq(agentChatHtmlRenders.terminalId, terminalId),
                    eq(agentChatHtmlRenders.conversationKey, conversationKey),
                    eq(agentChatHtmlRenders.requestKey, requestKey),
                ),
            )
            .get();
    }

    /**
     * Atomically records a snapshot blob and mounts it on the active branch. If `requestKey` already exists for the
     * same `(terminalId, conversationKey)`, returns that existing row without inserting a duplicate.
     */
    savePublished(input: PublishHtmlRenderInput): { row: HtmlRenderMountRow; reused: boolean } {
        return this.database.transaction((transaction) => {
            if (input.requestKey !== null) {
                const existing = transaction
                    .select()
                    .from(agentChatHtmlRenders)
                    .where(
                        and(
                            eq(agentChatHtmlRenders.terminalId, input.terminalId),
                            eq(agentChatHtmlRenders.conversationKey, input.conversationKey),
                            eq(agentChatHtmlRenders.requestKey, input.requestKey),
                        ),
                    )
                    .get();
                if (existing) return { row: existing, reused: true };
            }
            transaction
                .insert(htmlRenderBlobs)
                .values({
                    renderId: input.renderId,
                    digest: input.digest,
                    byteSize: input.byteSize,
                    createdAt: input.createdAt,
                })
                .onConflictDoNothing()
                .run();
            const maxRow = transaction
                .select({
                    maxSequence: sql<number>`coalesce(max(${agentChatHtmlRenders.sequence}), 0)`,
                })
                .from(agentChatHtmlRenders)
                .where(
                    and(
                        eq(agentChatHtmlRenders.terminalId, input.terminalId),
                        eq(agentChatHtmlRenders.conversationKey, input.conversationKey),
                    ),
                )
                .get();
            const sequence = (maxRow?.maxSequence ?? 0) + 1;
            const row: HtmlRenderMountRow = {
                terminalId: input.terminalId,
                conversationKey: input.conversationKey,
                renderId: input.renderId,
                turnIdHint: input.turnIdHint,
                sequence,
                title: input.title,
                height: input.height,
                sourcePath: input.sourcePath,
                requestKey: input.requestKey,
                createdAt: input.createdAt,
            };
            transaction.insert(agentChatHtmlRenders).values(row).run();
            return { row, reused: false };
        });
    }

    listMounts(terminalId: string, conversationKey: string): HtmlRenderMountRow[] {
        return this.database
            .select()
            .from(agentChatHtmlRenders)
            .where(
                and(
                    eq(agentChatHtmlRenders.terminalId, terminalId),
                    eq(agentChatHtmlRenders.conversationKey, conversationKey),
                ),
            )
            .orderBy(asc(agentChatHtmlRenders.sequence), asc(agentChatHtmlRenders.createdAt))
            .all();
    }

    getAuthorizedBlob(
        terminalId: string,
        conversationKey: string,
        renderId: string,
        versionId?: string,
    ): HtmlRenderBlobMetadata | undefined {
        if (versionId !== undefined) {
            return this.database
                .select({
                    renderId: htmlRenderBlobs.renderId,
                    digest: htmlRenderBlobs.digest,
                    byteSize: htmlRenderBlobs.byteSize,
                    title: agentChatVersionHtmlRenders.title,
                    height: agentChatVersionHtmlRenders.height,
                    createdAt: htmlRenderBlobs.createdAt,
                })
                .from(agentChatVersionHtmlRenders)
                .innerJoin(
                    htmlRenderBlobs,
                    eq(htmlRenderBlobs.renderId, agentChatVersionHtmlRenders.renderId),
                )
                .where(
                    and(
                        eq(agentChatVersionHtmlRenders.terminalId, terminalId),
                        eq(agentChatVersionHtmlRenders.versionId, versionId),
                        eq(agentChatVersionHtmlRenders.renderId, renderId),
                    ),
                )
                .get();
        }
        return this.database
            .select({
                renderId: htmlRenderBlobs.renderId,
                digest: htmlRenderBlobs.digest,
                byteSize: htmlRenderBlobs.byteSize,
                title: agentChatHtmlRenders.title,
                height: agentChatHtmlRenders.height,
                createdAt: htmlRenderBlobs.createdAt,
            })
            .from(agentChatHtmlRenders)
            .innerJoin(htmlRenderBlobs, eq(htmlRenderBlobs.renderId, agentChatHtmlRenders.renderId))
            .where(
                and(
                    eq(agentChatHtmlRenders.terminalId, terminalId),
                    eq(agentChatHtmlRenders.conversationKey, conversationKey),
                    eq(agentChatHtmlRenders.renderId, renderId),
                ),
            )
            .get();
    }

    /**
     * Copies pre-cut mounts from a source Chat to a newly forked Chat before the child starts, sharing the same
     * immutable blob rows.
     */
    copyMounts(options: {
        sourceTerminalId: string;
        sourceConversationKey: string;
        targetTerminalId: string;
        targetConversationKey: string;
        excludedRenderIds: ReadonlySet<string>;
        excludedTurnIdHints: ReadonlySet<string>;
    }): number {
        return this.database.transaction((transaction) => {
            const sourceRows = transaction
                .select()
                .from(agentChatHtmlRenders)
                .where(
                    and(
                        eq(agentChatHtmlRenders.terminalId, options.sourceTerminalId),
                        eq(agentChatHtmlRenders.conversationKey, options.sourceConversationKey),
                    ),
                )
                .orderBy(asc(agentChatHtmlRenders.sequence), asc(agentChatHtmlRenders.createdAt))
                .all();
            let copied = 0;
            let firstExcludedSequence: number | undefined;
            for (const row of sourceRows) {
                const isExcluded =
                    options.excludedRenderIds.has(row.renderId) ||
                    (row.turnIdHint !== null && options.excludedTurnIdHints.has(row.turnIdHint));
                if (isExcluded) {
                    firstExcludedSequence ??= row.sequence;
                    continue;
                }
                if (firstExcludedSequence !== undefined && row.sequence >= firstExcludedSequence)
                    continue;
                transaction
                    .insert(agentChatHtmlRenders)
                    .values({
                        terminalId: options.targetTerminalId,
                        conversationKey: options.targetConversationKey,
                        renderId: row.renderId,
                        turnIdHint: row.turnIdHint,
                        sequence: row.sequence,
                        title: row.title,
                        height: row.height,
                        sourcePath: row.sourcePath,
                        requestKey: null,
                        createdAt: row.createdAt,
                    })
                    .onConflictDoNothing()
                    .run();
                copied += 1;
            }
            return copied;
        });
    }

    /**
     * Links mounts from rewound turns into an archived Chat version before the provider executes rewind. If the rewind
     * is later refused and the version row is deleted, these links cascade away automatically.
     */
    linkToVersion(options: {
        terminalId: string;
        conversationKey: string;
        versionId: string;
        renderIds: ReadonlySet<string>;
        turnIdHints: ReadonlySet<string>;
    }): string[] {
        if (options.renderIds.size === 0 && options.turnIdHints.size === 0) return [];
        const rows = this.listMounts(options.terminalId, options.conversationKey);
        const matched = rows.filter(
            (row) =>
                options.renderIds.has(row.renderId) ||
                (row.turnIdHint !== null && options.turnIdHints.has(row.turnIdHint)),
        );
        if (matched.length === 0) return [];
        this.database.transaction((transaction) => {
            for (const row of matched) {
                transaction
                    .insert(agentChatVersionHtmlRenders)
                    .values({
                        terminalId: options.terminalId,
                        versionId: options.versionId,
                        renderId: row.renderId,
                        title: row.title,
                        height: row.height,
                        sequence: row.sequence,
                        createdAt: row.createdAt,
                    })
                    .onConflictDoNothing()
                    .run();
            }
        });
        return matched.map((row) => row.renderId);
    }

    removeMounts(terminalId: string, conversationKey: string, renderIds: readonly string[]): void {
        if (renderIds.length === 0) return;
        this.database
            .delete(agentChatHtmlRenders)
            .where(
                and(
                    eq(agentChatHtmlRenders.terminalId, terminalId),
                    eq(agentChatHtmlRenders.conversationKey, conversationKey),
                    inArray(agentChatHtmlRenders.renderId, [...renderIds]),
                ),
            )
            .run();
    }

    rebindConversationKey(
        terminalId: string,
        fromConversationKey: string,
        toConversationKey: string,
    ): void {
        if (fromConversationKey === toConversationKey) return;
        this.database.transaction((transaction) => {
            const rows = transaction
                .select()
                .from(agentChatHtmlRenders)
                .where(
                    and(
                        eq(agentChatHtmlRenders.terminalId, terminalId),
                        eq(agentChatHtmlRenders.conversationKey, fromConversationKey),
                    ),
                )
                .all();
            for (const row of rows) {
                transaction
                    .insert(agentChatHtmlRenders)
                    .values({ ...row, conversationKey: toConversationKey })
                    .onConflictDoNothing()
                    .run();
                transaction
                    .delete(agentChatHtmlRenders)
                    .where(
                        and(
                            eq(agentChatHtmlRenders.terminalId, terminalId),
                            eq(agentChatHtmlRenders.conversationKey, fromConversationKey),
                            eq(agentChatHtmlRenders.renderId, row.renderId),
                        ),
                    )
                    .run();
            }
        });
    }

    totalBlobBytes(): number {
        const row = this.database
            .select({ total: sql<number>`coalesce(sum(${htmlRenderBlobs.byteSize}), 0)` })
            .from(htmlRenderBlobs)
            .get();
        return row?.total ?? 0;
    }

    listBlobIds(): string[] {
        return this.database
            .select({ renderId: htmlRenderBlobs.renderId })
            .from(htmlRenderBlobs)
            .all()
            .map((row) => row.renderId);
    }

    /**
     * Deletes blob rows no longer referenced by any live mount or archived Chat version and returns their render IDs so
     * the caller can unlink the corresponding files on disk.
     */
    deleteUnreferencedBlobs(): string[] {
        return this.database.transaction((transaction) => {
            const liveMountQuery = transaction
                .select({ one: sql`1` })
                .from(agentChatHtmlRenders)
                .where(eq(agentChatHtmlRenders.renderId, htmlRenderBlobs.renderId));
            const versionMountQuery = transaction
                .select({ one: sql`1` })
                .from(agentChatVersionHtmlRenders)
                .where(eq(agentChatVersionHtmlRenders.renderId, htmlRenderBlobs.renderId));
            const unreferenced = and(notExists(liveMountQuery), notExists(versionMountQuery));
            const orphans = transaction
                .select({ renderId: htmlRenderBlobs.renderId })
                .from(htmlRenderBlobs)
                .where(unreferenced)
                .all();
            if (orphans.length === 0) return [];
            const ids = orphans.map((row) => row.renderId);
            const chunkSize = 500;
            for (let offset = 0; offset < ids.length; offset += chunkSize) {
                transaction
                    .delete(htmlRenderBlobs)
                    .where(inArray(htmlRenderBlobs.renderId, ids.slice(offset, offset + chunkSize)))
                    .run();
            }
            return ids;
        });
    }
}
