import type {
    ProjectStatusState,
    PullRequestUnavailable,
    SessionPullRequest,
} from '@caxri/protocol';
import { z } from 'zod';

import { parseGitHubPullRequest } from './parse';

const branchCandidatesSchema = z.array(
    z.looseObject({
        number: z.number().int().positive(),
        state: z.string(),
        isDraft: z.boolean().optional(),
        isCrossRepository: z.boolean().optional(),
    }),
);

/**
 * Parses the `gh pr list --head=<branch>` discovery output: which pull requests a branch has, not their full state.
 *
 * `--head` filters by branch name only, so a contributor's fork PR from a same-named branch (an integration branch such
 * as `canary` is the common case) matches too. Candidates GitHub reports as cross-repository are dropped, the same rule
 * the Status panel applies in `external-status/github.ts`. Discovery always requests `isCrossRepository`, so an absent
 * field only occurs in hand-written fixtures.
 */
export function parseBranchCandidates(output: string): z.infer<typeof branchCandidatesSchema> {
    return branchCandidatesSchema
        .parse(JSON.parse(output))
        .filter((candidate) => candidate.isCrossRepository !== true);
}

/**
 * Pure projections from GitHub CLI output to the sidebar's per-Session pull-request row.
 */

export function projectedChecks(
    checks: ReadonlyArray<{ state: ProjectStatusState }> | undefined,
    aggregate: ProjectStatusState | undefined,
): ProjectStatusState | undefined {
    return checks && checks.length > 0 ? aggregate : undefined;
}

export function parseSessionPullRequest(
    output: string,
    source: SessionPullRequest['source'],
    ignoredChecks: readonly string[],
): SessionPullRequest | undefined {
    const {
        changedFiles,
        closedAt,
        mergedAt,
        pullRequest: parsed,
    } = parseGitHubPullRequest(output, ignoredChecks);
    if (!parsed) return undefined;
    const state = parsed.lifecycle;
    if (!state) return undefined;
    return {
        number: parsed.number,
        title: parsed.title,
        url: parsed.url,
        state,
        checks: projectedChecks(parsed.checks, parsed.state),
        source,
        // GitHub reports 0 for a pull request it has not computed yet; a count of nothing is shown as unknown.
        ...(changedFiles !== undefined && changedFiles > 0 && { changedFiles }),
        ...(state === 'merged' && mergedAt !== undefined && { mergedAt }),
        ...((state === 'merged' || state === 'closed') && closedAt !== undefined && { closedAt }),
    };
}

/**
 * Picks the PR that best represents a branch when several exist: a live open PR outranks the merged one that already
 * landed, which outranks an abandoned closed one.
 */
export function selectBranchPullRequest<T extends { state: string; isDraft?: boolean }>(
    candidates: readonly T[],
): T | undefined {
    const rank = (candidate: T): number => {
        switch (candidate.state.toUpperCase()) {
            case 'OPEN':
                return 0;
            case 'MERGED':
                return 1;
            default:
                return 2;
        }
    };
    let best: T | undefined;
    for (const candidate of candidates) if (!best || rank(candidate) < rank(best)) best = candidate;
    return best;
}

/**
 * One Session's pull request as its sidebar row shows it: `value` when one was found, `unavailable` when the last
 * lookup failed, neither when the Session has none.
 */
export interface SessionPullRequestResolution {
    unavailable?: PullRequestUnavailable;
    value?: SessionPullRequest;
}

/**
 * Whether a re-resolved row differs from the last one in anything the sidebar draws, which is what earns a
 * `sessionPullRequests.changed` event.
 */
export function isRowChanged(
    next: SessionPullRequestResolution,
    previous: SessionPullRequestResolution | undefined,
): boolean {
    return (
        next.value?.state !== previous?.value?.state ||
        next.value?.checks !== previous?.value?.checks ||
        next.value?.url !== previous?.value?.url ||
        next.value?.changedFiles !== previous?.value?.changedFiles ||
        next.value?.deployment?.state !== previous?.value?.deployment?.state ||
        next.unavailable?.reason !== previous?.unavailable?.reason
    );
}
