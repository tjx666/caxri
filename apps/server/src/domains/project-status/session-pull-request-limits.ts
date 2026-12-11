import type { AppSettings, ServerEvent, SessionPullRequest, SessionRecord } from '@caxri/protocol';

import type { BackgroundLoadGate } from '../../observability/machine-load';
import type { AgentEnvironment } from '../agents';
import type { GitHubPullRequestStore } from '../external-status';
import type { SessionTranscriptContext } from '../session';
import { isSettled } from './session-pull-request-entries';
import type { VercelDeploymentStore } from './vercel';
import { isDormantSession } from './watch';

/**
 * Cache lifetimes, concurrency, and query bounds for the Session pull-request service.
 */
/**
 * Merge state moves on human timescales, so an open PR refreshes once a minute while a merged or closed one only
 * re-confirms every fifteen minutes. A branch with no PR is re-queried every five minutes: the Agent usually opens the
 * PR from inside its own transcript, which the cheap local scan catches on the next sweep without any `gh` call.
 */
export const OPEN_TTL_MS = 60_000;
const SETTLED_TTL_MS = 15 * 60_000;
export const MISSING_TTL_MS = 5 * 60_000;
/**
 * A failed lookup retries on the status-bar's minute cadence so recovery clears the unknown state automatically.
 * Rate-limited calls still use the source-level circuit breaker to avoid wasteful requests.
 */
export const FAILURE_TTL_MS = 60_000;
export const MAX_CONCURRENT_LOOKUPS = 4;
/**
 * How old a shared pull-request record a forced Session refresh still accepts. The focus refresh re-reads the Status
 * panel first, which refetches the same pull request moments earlier; accepting that record avoids paying a second `gh
 * pr view` for it while still rejecting anything fetched before the window regained focus.
 */
export const FORCED_RECORD_MAX_AGE_MS = 5_000;
export const MAX_PULL_REQUEST_ENTRIES = 256;
/**
 * Integration branches never carry the Session's own delivery, and querying them would cost a `gh` call per sweep.
 */
export const INTEGRATION_BRANCHES = new Set(['main', 'master', 'develop', 'dev', 'trunk', 'HEAD']);
/**
 * Branch discovery only has to answer "which pull request is this branch's?", so it asks for identity and nothing else.
 * `statusCheckRollup` here used to multiply the query's GraphQL cost by every candidate returned; the selected pull
 * request's checks now come from the shared record, which the Status panel and status bar read too. `isCrossRepository`
 * is identity too: `--head` matches a branch name in any fork, so a contributor's fork PR from a same-named branch
 * would otherwise become this Session's pull request.
 */
export const BRANCH_DISCOVERY_JSON_FIELDS = 'number,state,isDraft,isCrossRepository';
/**
 * Enough candidates to rank an open pull request above a merged and a closed one for the same branch, without paying
 * for a page of history nobody renders.
 */
export const MAX_BRANCH_CANDIDATES = '5';

/**
 * Overrides tests pass to {@link pullRequestTtlMs}; production uses the constants above.
 */
export interface PullRequestTtlOverrides {
    openTtlMs?: number;
    settledTtlMs?: number;
    missingTtlMs?: number;
}

/**
 * How long one resolved projection stays fresh: open, settled (merged or closed), or no pull request at all.
 */
export function pullRequestTtlMs(
    value: SessionPullRequest | undefined,
    overrides: PullRequestTtlOverrides,
): number {
    if (!value) return overrides.missingTtlMs ?? MISSING_TTL_MS;
    return isSettled(value)
        ? (overrides.settledTtlMs ?? SETTLED_TTL_MS)
        : (overrides.openTtlMs ?? OPEN_TTL_MS);
}

/**
 * How often the sidebar sweep re-confirms a dormant Session's pull request: often enough that a merge done elsewhere
 * still lands on its row the same hour, rare enough that hundreds of old rows cost tens of queries an hour, not
 * thousands.
 */
const DORMANT_SWEEP_INTERVAL_MS = 60 * 60_000;
/**
 * A merged pull request never reopens, so a dormant Session that settled on one only needs a daily re-check (for a
 * successor on the same branch). Production re-resolved about 2,000 dormant rows every hour, each costing a cold Git
 * summary plus a transcript scan, and found `changed: 0` every time.
 */
const DORMANT_TERMINAL_SWEEP_INTERVAL_MS = 24 * 60 * 60_000;

/**
 * How long a dormant Session's last projection may stand: not at all when nobody vouches for it (no projection, a
 * failure, or a forced refresh), daily once its pull request merged, hourly otherwise.
 */
export function dormantDeferral(
    isForced: boolean,
    entry: { unavailable?: unknown; value?: Pick<SessionPullRequest, 'state'> } | undefined,
): 'daily' | 'hourly' | 'never' {
    if (isForced || !entry || entry.unavailable) return 'never';
    return entry.value?.state === 'merged' ? 'daily' : 'hourly';
}

function dormantIntervalMs(deferral: 'daily' | 'hourly' | 'never'): number {
    if (deferral === 'never') return 0;
    return deferral === 'daily' ? DORMANT_TERMINAL_SWEEP_INTERVAL_MS : DORMANT_SWEEP_INTERVAL_MS;
}

/**
 * Picks the Sessions a sidebar pull-request sweep resolves. An active Session is always due and its entries' own TTLs
 * decide whether that costs a query. A dormant Session is resolved at most once per {@link DORMANT_SWEEP_INTERVAL_MS},
 * whatever those TTLs say, provided `deferral` vouches for its last projection (it has one, it is not a failure, and
 * nobody forced a refresh).
 */
export class DormantSweeps {
    private readonly sweptAt = new Map<string, number>();

    select<
        T extends Pick<SessionRecord, 'createdAt' | 'id' | 'lastVisitedAt' | 'sessionActivityAt'>,
    >(
        sessions: readonly T[],
        now: number,
        deferral: (session: T) => 'daily' | 'hourly' | 'never',
    ): T[] {
        const liveIds = new Set(sessions.map((session) => session.id));
        for (const sessionId of this.sweptAt.keys())
            if (!liveIds.has(sessionId)) this.sweptAt.delete(sessionId);
        return sessions.filter((session) => {
            if (!isDormantSession(session, now)) {
                this.sweptAt.delete(session.id);
                return true;
            }
            const sweptAt = this.sweptAt.get(session.id);
            if (sweptAt !== undefined && now - sweptAt < dormantIntervalMs(deferral(session)))
                return false;
            this.sweptAt.set(session.id, now);
            return true;
        });
    }

    /**
     * Makes every dormant Session due on the next sweep, for a change (such as new ignored-check rules) that
     * invalidates every projection at once.
     */
    clear(): void {
        this.sweptAt.clear();
    }
}

export interface SessionPullRequestServiceOptions extends PullRequestTtlOverrides {
    agentEnvironment?: AgentEnvironment;
    emit?: (event: ServerEvent) => void;
    /**
     * Reads `projectStatus.ignoredChecks` so the sidebar's CI badge aggregates exactly the checks the Status panel
     * shows. Without it the two surfaces would disagree the moment a user ignores a permanently failing job.
     */
    settings?: () => AppSettings;
    /**
     * Server-wide pull-request projection shared with the Status panel, the status bar, and Source Control.
     */
    github?: GitHubPullRequestStore;
    now?: () => number;
    /**
     * Load gate for the stale-entry sweep a snapshot starts. Defaults to the machine-wide monitor; injected by tests.
     */
    load?: BackgroundLoadGate;
    /**
     * Hears each Session whose resolved pull request changed lifecycle state or identity, with the previous projection
     * (absent the first time this Server Core resolved the Session, so a pull request that was already merged before
     * Caxri started never reads as a fresh merge). Called synchronously after the projection is stored; a throwing
     * listener never fails the sweep.
     */
    onPullRequestChanged?: (
        sessionId: string,
        previous: SessionPullRequest | undefined,
        next: SessionPullRequest | undefined,
    ) => void;
    /**
     * Reads the Session's transcript clues, shared with every other clue consumer so a transcript is scanned once.
     * Without it the Service scans through a private reader.
     */
    sessionContext?: (session: SessionRecord) => Promise<SessionTranscriptContext>;
    /**
     * Server-wide Vercel projection shared with the Status panel, so one production query serves every Session pointing
     * at the same repository.
     */
    vercel?: VercelDeploymentStore;
}
