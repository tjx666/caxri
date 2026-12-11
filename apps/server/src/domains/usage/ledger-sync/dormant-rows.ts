import type { AgentSessionUsageRow } from '../../db';

/**
 * A transcript whose stored fingerprint shows no write for this long counts as dormant: locating and stat-ing it again
 * on every full pass almost never finds a change, and a pass over thousands of rows spends seconds on exactly those
 * checks.
 */
export const DORMANT_AFTER_MS = 24 * 3_600_000;

/**
 * How long a dormant row, or a row whose transcript was missing, is left alone between full passes. A conversation
 * resumed outside Caxri after being dormant reaches the Usage report within this window; a resume inside Caxri reads
 * the Session's rows directly (`SessionRowSync`) and rebinds the row, which ends the skip at once.
 */
export const DORMANT_RECHECK_MS = 6 * 3_600_000;

type RowOutcome = 'scanned' | 'unchanged' | 'unavailable' | 'failed';

interface Settled {
    outcome: 'unchanged' | 'unavailable';
    checkedAt: number;
    fingerprint: string | null;
    boundAt: number;
    terminalId: string;
    cwd: string;
}

type DormantKey = Pick<AgentSessionUsageRow, 'provider' | 'agentSessionId'>;
type DormantRow = DormantKey &
    Pick<
        AgentSessionUsageRow,
        'sourceFingerprint' | 'boundAt' | 'terminalId' | 'cwd' | 'usageJson'
    >;

const keyOf = (row: DormantKey) => `${row.provider}:${row.agentSessionId}`;

/**
 * The main file's modification time, the second field of a stored fingerprint (`v<version>|<size>:<mtime>|...`).
 */
function fingerprintMtime(fingerprint: string | null): number | undefined {
    const mtime = Number(fingerprint?.split('|', 2)[1]?.split(':', 2)[1]);
    return Number.isFinite(mtime) && mtime > 0 ? mtime : undefined;
}

/**
 * Remembers, for the life of the process, which ledger rows the last full pass found unable to change, so the next pass
 * skips locating and stat-ing them.
 *
 * Production: 155 passes over ~3,700 rows took p50 6.5 s and up to 85 s, while a typical pass rescanned 15 rows and
 * found 3,173 unchanged and 552 unavailable; the time was all in per-row `locate` and `lstat`.
 *
 * A row is skipped only when its previous check in this process found it unchanged with a transcript quiet for
 * {@link DORMANT_AFTER_MS}, or found no transcript, and that check is younger than {@link DORMANT_RECHECK_MS}. Any
 * difference from the remembered row (a rescan or invalidation changing the fingerprint, a new binding, another cwd)
 * ends the skip, so the first pass after a restart always checks everything.
 */
export class DormantRows {
    private readonly settled = new Map<string, Settled>();

    constructor(private readonly now: () => number) {}

    /**
     * The rows a full pass still has to check.
     */
    due<Row extends DormantRow>(rows: readonly Row[]): Row[] {
        return rows.filter((row) => !this.isDormant(row));
    }

    /**
     * Whether a full pass may leave `row` unchecked.
     */
    isDormant(row: DormantRow): boolean {
        const known = this.settled.get(keyOf(row));
        if (!known) return false;
        const current = this.now();
        const age = current - known.checkedAt;
        // A clock that moved backward counts as expired.
        if (age < 0 || age >= DORMANT_RECHECK_MS) return false;
        if (
            known.fingerprint !== row.sourceFingerprint ||
            known.boundAt !== row.boundAt ||
            known.terminalId !== row.terminalId ||
            known.cwd !== row.cwd
        )
            return false;
        if (known.outcome === 'unavailable') return true;
        const mtime = fingerprintMtime(row.sourceFingerprint);
        return (
            row.usageJson !== null &&
            mtime !== undefined &&
            known.checkedAt - mtime >= DORMANT_AFTER_MS
        );
    }

    /**
     * Notes the result of checking `row` (as it was before the check). Scanned and failed rows are forgotten: they just
     * changed or may change again.
     */
    record(row: DormantRow, outcome: RowOutcome): void {
        const key = keyOf(row);
        if (outcome !== 'unchanged' && outcome !== 'unavailable') {
            this.settled.delete(key);
            return;
        }
        this.settled.set(key, {
            outcome,
            checkedAt: this.now(),
            fingerprint: row.sourceFingerprint,
            boundAt: row.boundAt,
            terminalId: row.terminalId,
            cwd: row.cwd,
        });
    }
}
