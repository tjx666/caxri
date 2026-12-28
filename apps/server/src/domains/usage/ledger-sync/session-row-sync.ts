import { delegatedDescendants } from '../../agent-delegation';
import type { AgentSessionUsageRow, CaxriDatabase } from '../../db';
import { LEDGER_READ_MIN_INTERVAL_MS } from '../ledger-read-throttle';
import { SCAN_CONCURRENCY } from '../scan-progress';
import type { UsageTranscriptLocator } from '../scanner';
import { waitBriefly } from '../wait-briefly';

/**
 * Passes one sync makes: the second rescans the transcripts the first found to be copies of a source it indexed later.
 */
export const MAX_SYNC_PASSES = 2;

/**
 * The key a ledger row has in the usage key index and in {@link SessionRowSync}.
 */
export function ledgerReference(
    row: Pick<AgentSessionUsageRow, 'provider' | 'agentSessionId'>,
): string {
    return `ledger:${row.provider}:${row.agentSessionId}`;
}

interface SessionRowSyncDependencies {
    database: Pick<CaxriDatabase, 'agentDelegations' | 'agentSessionUsage'>;
    now: () => number;
    createLocator: () => UsageTranscriptLocator;
    /**
     * Checks one row against its transcript and stores a changed aggregate.
     */
    syncRow: (row: AgentSessionUsageRow, locator: UsageTranscriptLocator) => Promise<string>;
    /**
     * References of rows the key index invalidated since the set was last cleared.
     */
    staleRows: Set<string>;
}

/**
 * Brings the ledger rows of a few Sessions up to date for a per-Session read, instead of a pass over the whole ledger.
 *
 * A per-Session read used to start (or join) a pass over every ledger row. On a history of thousands of rows that pass
 * stats every transcript for seconds, and every read arriving meanwhile waited the full report budget on it, so the
 * sidebar cards and the Delegated Sessions strip each held a request slot for a second. A Session's own rows are all
 * such a read prices. A full pass may check the same row at the same time; both store the same aggregate.
 */
export class SessionRowSync {
    /**
     * When each row was last checked by any pass, keyed by {@link ledgerReference}. A failed read is not recorded, so
     * the next read retries it.
     */
    private readonly syncedAt = new Map<string, number>();
    /**
     * Syncs in flight, keyed by the rows they cover, so concurrent identical reads share one.
     */
    private readonly flights = new Map<string, Promise<void>>();

    constructor(private readonly dependencies: SessionRowSyncDependencies) {}

    private async runThenForget(rows: AgentSessionUsageRow[], key: string): Promise<void> {
        try {
            await this.syncRows(rows);
        } finally {
            this.flights.delete(key);
        }
    }

    /**
     * Checks only `rows`, the per-Session counterpart of a full ledger pass. A copy of a source indexed later is
     * rescanned within the same set; a row outside it waits for the next full pass.
     */
    private async syncRows(rows: AgentSessionUsageRow[]): Promise<void> {
        const { database, createLocator, syncRow, staleRows } = this.dependencies;
        const ledger = database.agentSessionUsage;
        const locator = createLocator();
        const scope = new Set(rows.map((row) => ledgerReference(row)));
        const sessionIds = [...new Set(rows.map((row) => row.sessionId))];
        let queue = rows;
        for (let pass = 0; pass < MAX_SYNC_PASSES && queue.length > 0; pass++) {
            // Only this set's marks are cleared: a full pass running at the same time owns the rest.
            for (const reference of scope) staleRows.delete(reference);
            const work = [...queue];
            const worker = async () => {
                for (let row = work.shift(); row; row = work.shift())
                    // eslint-disable-next-line no-await-in-loop -- each worker parses one transcript at a time
                    if ((await syncRow(row, locator)) !== 'failed') this.markSynced(row);
            };
            // eslint-disable-next-line no-await-in-loop -- the next pass rescans what this one invalidated
            await Promise.all(Array.from({ length: SCAN_CONCURRENCY }, worker));
            queue = ledger
                .listForSessions(sessionIds)
                .filter(
                    (row) => scope.has(ledgerReference(row)) && staleRows.has(ledgerReference(row)),
                );
        }
    }

    markSynced(row: Pick<AgentSessionUsageRow, 'provider' | 'agentSessionId'>): void {
        this.syncedAt.set(ledgerReference(row), this.dependencies.now());
    }

    /**
     * Checks the rows of a Session and the Sessions it delegated to that no pass has checked within
     * {@link LEDGER_READ_MIN_INTERVAL_MS}, waiting briefly. When `extraBoundKeys` is supplied (`provider:agentSessionId`
     * strings bound to Terminals of `sessionId`), resumed conversations owned by another Session are included too. When
     * `force` is true, every matched row is re-checked immediately regardless of the freshness interval. Returns
     * whether the sync was still running after the wait; a Session whose rows are fresh costs one indexed query and
     * returns false.
     */
    async syncTree(
        sessionId: string,
        options: { force?: boolean; extraBoundKeys?: Iterable<string> } = {},
    ): Promise<boolean> {
        const { database, now } = this.dependencies;
        const ledger = database.agentSessionUsage;
        const { branchOf } = delegatedDescendants(database, sessionId);
        const sessionIds = [sessionId, ...branchOf.keys()];
        const current = now();
        ledger.recordBindings(undefined, current);
        const rowsByKey = new Map<string, AgentSessionUsageRow>();
        for (const row of ledger.listForSessions(sessionIds))
            rowsByKey.set(`${row.provider}:${row.agentSessionId}`, row);
        const extraKeys = options.extraBoundKeys ? new Set(options.extraBoundKeys) : undefined;
        if (extraKeys && extraKeys.size > 0) {
            for (const row of ledger.list()) {
                const key = `${row.provider}:${row.agentSessionId}`;
                if (extraKeys.has(key) && !rowsByKey.has(key)) rowsByKey.set(key, row);
            }
        }
        const stale = rowsByKey
            .values()
            .filter((row) => {
                if (options.force) return true;
                const syncedAt = this.syncedAt.get(ledgerReference(row));
                // A clock that moved backward counts as expired.
                return (
                    syncedAt === undefined ||
                    syncedAt > current ||
                    current - syncedAt >= LEDGER_READ_MIN_INTERVAL_MS
                );
            })
            .toArray();
        if (stale.length === 0) return false;
        const key = stale
            .map((row) => ledgerReference(row))
            .toSorted((a, b) => a.localeCompare(b))
            .join('\n');
        let flight = this.flights.get(key);
        if (!flight) {
            flight = this.runThenForget(stale, key);
            this.flights.set(key, flight);
        }
        await waitBriefly(flight);
        return this.flights.has(key);
    }
}
