import type { AgentProvider } from '@caxri/protocol';
import { and, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';

import type { CaxriDrizzleDatabase } from '../../connection';
import { terminals } from '../../schema';

/**
 * Matches SQLite's bound-parameter headroom (`project-visibility.ts` uses the same chunk size).
 */
const SESSION_ID_CHUNK = 500;

type TerminalRow = typeof terminals.$inferSelect;

/**
 * Prepared and chunked lookup queries over `terminals` extracted from `TerminalsModel` so `models/terminals.ts` stays
 * under the source-size ratchet without circular imports.
 */
export class TerminalQueries {
    private claimedIdsStatement?: ReturnType<TerminalQueries['prepareClaimedIds']>;
    private claimedIdsExcludingStatement?: ReturnType<
        TerminalQueries['prepareClaimedIdsExcluding']
    >;
    private isClaimedByOtherStatement?: ReturnType<TerminalQueries['prepareIsClaimedByOther']>;

    constructor(private readonly database: CaxriDrizzleDatabase) {}

    private prepareClaimedIds() {
        const providerMatch = eq(terminals.provider, sql.placeholder('provider'));
        return this.database
            .select({ agentSessionId: terminals.agentSessionId })
            .from(terminals)
            .where(and(providerMatch, isNotNull(terminals.agentSessionId)))
            .prepare();
    }

    private prepareClaimedIdsExcluding() {
        const providerMatch = eq(terminals.provider, sql.placeholder('provider'));
        const excludingMatch = ne(terminals.id, sql.placeholder('excludingTerminalId'));
        return this.database
            .select({ agentSessionId: terminals.agentSessionId })
            .from(terminals)
            .where(and(providerMatch, isNotNull(terminals.agentSessionId), excludingMatch))
            .prepare();
    }

    private prepareIsClaimedByOther() {
        const sessionMatch = eq(terminals.agentSessionId, sql.placeholder('agentSessionId'));
        const providerMatch = eq(terminals.provider, sql.placeholder('provider'));
        const excludingMatch = ne(terminals.id, sql.placeholder('excludingTerminalId'));
        return this.database
            .select({ id: terminals.id })
            .from(terminals)
            .where(and(sessionMatch, providerMatch, excludingMatch))
            .limit(1)
            .prepare();
    }

    /**
     * Chunked fetch preserving the same `(session_id, order_index)` binary collation order as `TerminalsModel.list`.
     */
    listBySessionIds<T>(sessionIds: readonly string[], mapRow: (row: TerminalRow) => T): T[] {
        if (sessionIds.length === 0) return [];
        const unique = [...new Set(sessionIds)];
        const rows: TerminalRow[] = [];
        for (let start = 0; start < unique.length; start += SESSION_ID_CHUNK) {
            const chunk = unique.slice(start, start + SESSION_ID_CHUNK);
            rows.push(
                ...this.database
                    .select()
                    .from(terminals)
                    .where(inArray(terminals.sessionId, chunk))
                    .all(),
            );
        }
        return rows
            .toSorted((left, right) =>
                left.sessionId < right.sessionId
                    ? -1
                    : left.sessionId > right.sessionId
                      ? 1
                      : left.orderIndex - right.orderIndex,
            )
            .map(mapRow);
    }

    /**
     * Reads only `agent_session_id` for one provider so heuristic claim exclusion avoids hydrating every Terminal row.
     */
    listClaimedAgentSessionIds(provider: AgentProvider, excludingTerminalId?: string): string[] {
        const rows =
            excludingTerminalId === undefined
                ? (this.claimedIdsStatement ??= this.prepareClaimedIds()).all({ provider })
                : (this.claimedIdsExcludingStatement ??= this.prepareClaimedIdsExcluding()).all({
                      provider,
                      excludingTerminalId,
                  });
        const claimed: string[] = [];
        for (const row of rows) if (row.agentSessionId) claimed.push(row.agentSessionId);
        return claimed;
    }

    /**
     * Point lookup through `terminals_agent_session` checking whether another Terminal of the same provider already
     * holds `agentSessionId`.
     */
    isAgentSessionClaimedByOther(
        provider: AgentProvider,
        agentSessionId: string,
        excludingTerminalId: string,
    ): boolean {
        return (
            (this.isClaimedByOtherStatement ??= this.prepareIsClaimedByOther()).get({
                provider,
                agentSessionId,
                excludingTerminalId,
            }) !== undefined
        );
    }
}
