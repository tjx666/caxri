import type {
    PullRequestUnavailable,
    SessionPullRequest,
    SessionRecord,
    TerminalRecord,
} from '@caxri/protocol';

import { agentProviderStateRoot } from '../agents';
import { listRetiredChildSessionIds } from '../db';

/**
 * Entry shapes the Session pull-request service caches, and the pure predicates over them, split out so the service
 * file stays reviewable.
 */

export interface GitHubRemote {
    branch: string;
    owner: string;
    repo: string;
    rootPath: string;
}

export interface PullRequestReference {
    number: number;
    owner: string;
    repo: string;
}

export interface PullRequestEntry {
    expiresAt: number;
    value?: SessionPullRequest;
}

export interface BranchLookupEntry {
    expiresAt: number;
    value?: SessionPullRequest;
    unavailable?: PullRequestUnavailable;
}

export interface SessionEntry {
    expiresAt: number;
    /**
     * Identity of the transcript reference this entry was resolved from, so a transcript that switches PRs invalidates
     * immediately. Absent when the entry came from branch discovery alone. It is not always the identity of `value`:
     * once the transcript's pull request is settled, a different one found on the Session's branch takes the row while
     * the key keeps tracking the transcript that must still invalidate it.
     */
    key?: string;
    /**
     * Identity of a transcript `mentioned` pull request that did not apply to this Session (foreign repository,
     * integration branch, or merged before the Session existed). Remembering it lets repeated sweeps within TTL skip
     * calling `git.summary` just to reject the same mention again.
     */
    rejectedMentionKey?: string;
    value?: SessionPullRequest;
    unavailable?: PullRequestUnavailable;
}

export interface ScopedSessionEntry extends SessionEntry {
    context: string;
}

/**
 * What resolving one Session did. `rebound`: its root or Agent changed mid-lookup, so the result was discarded.
 */
export interface SessionUpdate {
    lookedUp: boolean;
    outcome: 'changed' | 'gone' | 'rebound' | 'unchanged';
}

export function pullRequestKey(reference: PullRequestReference): string {
    return `${reference.owner}/${reference.repo}#${reference.number}`;
}

export function isCachedMentionFresh(
    previous: SessionEntry | undefined,
    mentionedKey: string,
    now: number,
    isForced: boolean,
): previous is SessionEntry {
    return Boolean(
        !isForced &&
        previous &&
        previous.expiresAt > now &&
        (previous.key === mentionedKey ||
            (previous.key === undefined && previous.rejectedMentionKey === mentionedKey)),
    );
}

export function isCachedBranchFallbackFresh(
    previous: SessionEntry | undefined,
    rejectedMentionKey: string | undefined,
    now: number,
    isForced: boolean,
): previous is SessionEntry {
    return Boolean(
        !isForced &&
        previous &&
        previous.key === undefined &&
        previous.expiresAt > now &&
        previous.rejectedMentionKey === rejectedMentionKey,
    );
}

export function isMatchingGitHubRemote(
    remote: GitHubRemote | undefined,
    reference: PullRequestReference,
): boolean {
    return Boolean(
        remote &&
        remote.owner.toLowerCase() === reference.owner.toLowerCase() &&
        remote.repo.toLowerCase() === reference.repo.toLowerCase(),
    );
}

export function isCachedCreatedFresh(
    previous: SessionEntry | undefined,
    key: string,
    now: number,
    isForced: boolean,
): previous is SessionEntry {
    return !isForced && previous?.key === key && previous.expiresAt > now;
}

export function branchFallbackEntry(
    branch: { expiresAt: number; value?: SessionPullRequest; unavailable?: PullRequestUnavailable },
    createdAt: number,
    rejectedMentionKey: string | undefined,
): SessionEntry {
    return {
        expiresAt: branch.expiresAt,
        ...(rejectedMentionKey !== undefined && { rejectedMentionKey }),
        value: wasSettledBefore(branch.value, createdAt) ? undefined : branch.value,
        unavailable: branch.unavailable,
    };
}

export function isSettled<T extends Pick<SessionPullRequest, 'state'>>(
    value: T | undefined,
): value is T {
    return value?.state === 'merged' || value?.state === 'closed';
}

/**
 * Whether `value` merged before `createdAt`. A Session cannot have delivered a pull request that landed before it
 * existed, so a merely mentioned one is background the Agent cited (a related fix, an earlier change), not this
 * Session's delivery. Attributing it would also attach that merge's production deployment and Linear issues to an
 * unrelated branch, including a days-old failed deployment with a Fix action.
 */
export function wasMergedBefore(value: SessionPullRequest | undefined, createdAt: number): boolean {
    return value?.state === 'merged' && value.mergedAt !== undefined && value.mergedAt < createdAt;
}

/**
 * Whether `value` was merged or closed before `createdAt`. A Session opened on a checkout still sitting on a finished
 * branch did not deliver that branch's pull request, so the branch fallback must not badge the new row as merged.
 * Applied per Session after the branch lookup, because that lookup is cached per checkout branch and shared by older
 * Sessions.
 */
export function wasSettledBefore(
    value: SessionPullRequest | undefined,
    createdAt: number,
): boolean {
    const settledAt = value?.closedAt ?? value?.mergedAt;
    return isSettled(value) && settledAt !== undefined && settledAt < createdAt;
}

export type TerminalLookup = (terminalId: string) => TerminalRecord | undefined;

/**
 * Root and in-place Agent rebinding invalidate pull request discovery without changing the cached PR's TTL, so each
 * stored projection carries the key of the binding it was computed for.
 *
 * A NUL-joined key rather than `JSON.stringify`: the key is rebuilt for every Session on each snapshot, and none of
 * these fields (paths, ids, provider names) can contain NUL.
 */
export function sessionDiscoveryContext(session: SessionRecord, lookup: TerminalLookup): string {
    const terminal = session.primaryAgentTerminalId
        ? lookup(session.primaryAgentTerminalId)
        : undefined;
    return [
        session.rootPath,
        session.workbenchRootProjectId,
        session.primaryAgentTerminalId,
        terminal?.provider,
        terminal?.agentSessionId,
        terminal ? agentProviderStateRoot(terminal) : undefined,
    ].join('\u{0}');
}

function activePullRequestSessions(database: {
    listVisibleSessions(): readonly SessionRecord[];
}): SessionRecord[] {
    const allSessions = database.listVisibleSessions();
    const retiredIds = listRetiredChildSessionIds(allSessions);
    return allSessions.filter(
        (session) => session.archivedAt === undefined && !retiredIds.has(session.id),
    );
}

export function loadActivePullRequestContext(database: {
    listVisibleSessions(): readonly SessionRecord[];
    listTerminals(): readonly TerminalRecord[];
    listTerminalsBySessionIds?(sessionIds: readonly string[]): readonly TerminalRecord[];
}): { lookup: TerminalLookup; sessions: SessionRecord[] } {
    const sessions = activePullRequestSessions(database);
    return {
        sessions,
        lookup: bulkTerminalLookup(
            database,
            sessions.map((session) => session.id),
        ),
    };
}

/**
 * Reads Terminals for a pass over active Sessions. Prefers the chunked `session_id IN (...)` query when the database
 * exposes it so retired and archived Terminals are never hydrated; falls back to `listTerminals()` for minimal test
 * doubles.
 */
function bulkTerminalLookup(
    database: {
        listTerminals(): readonly TerminalRecord[];
        listTerminalsBySessionIds?(sessionIds: readonly string[]): readonly TerminalRecord[];
    },
    sessionIds?: readonly string[],
): TerminalLookup {
    const records =
        sessionIds !== undefined && database.listTerminalsBySessionIds
            ? database.listTerminalsBySessionIds(sessionIds)
            : database.listTerminals();
    const terminals = new Map(records.map((terminal) => [terminal.id, terminal]));
    return (id) => terminals.get(id);
}
