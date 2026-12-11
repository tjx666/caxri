import type {
    GitRepositorySummary as GitRepoSummary,
    ServerOperationParameters,
    ServerOperationResult,
} from '@caxri/protocol';
import { CaxriError, errorMessage } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { logEventCatalog } from '@caxri/system';
import { parseGitHubRemote } from '@caxri/utils';
import { z } from 'zod';

import type { CliFailureKind, ExternalStatusRunner } from '../external-status';
import {
    chooseMergeMethod,
    ExternalStatusCliError,
    REPO_MERGE_SETTINGS_FIELDS,
    repoMergeSettingsSchema,
} from '../external-status';

type MergeMethod = ServerOperationResult<'git.mergePullRequest'>['method'];

/**
 * Budget for `gh pr merge` itself. The shared 8-second status-read budget is too tight: GitHub's merge regularly takes
 * about 5 seconds and sometimes longer, and killing `gh` does not cancel the merge, so the user saw "could not merge"
 * for a pull request GitHub had already merged.
 */
const MERGE_TIMEOUT_MS = 60_000;

const mergedStateSchema = z.object({ headRefOid: z.string(), state: z.string() });

/**
 * The `gh` call a merge failed in: reading the repository's allowed methods, or the merge itself.
 */
type MergeStep = 'pr.merge' | 'repo.view';

/**
 * Closed cause of a failed merge for `git.github_command_failed`. A `gh` failure keeps the shared CLI classifier's
 * kind; the others are outcomes this flow decides itself. Deliberately never the fault message: `gh` stderr names the
 * repository, the Pull Request, and GitHub's policy text, and an exec fault repeats the argv with the head SHA.
 */
type MergeFailureReason = CliFailureKind | 'invalid-response' | 'no-merge-method' | 'unknown';

/**
 * A repository whose settings allow no merge method is a policy answer, not a `gh` failure, so it carries its own class
 * for the log classification while still reaching the caller as an ordinary `GIT` error.
 */
class NoMergeMethodError extends CaxriError {
    constructor() {
        super('GIT', 'This repository does not allow any merge method');
    }
}

/**
 * Closed category of GitHub's own refusal text for a `gh pr merge` that failed for a non-transport reason. The shared
 * CLI classifier files every such refusal under `other`, so production logs could not tell a branch policy block from a
 * moved head or a conflict, and the user's report "the web page merges but Caxri does not" had nothing to go on.
 */
type MergeRefusal =
    | 'already-merged'
    | 'base-policy'
    | 'behind'
    | 'conflict'
    | 'head-moved'
    | 'not-mergeable'
    | 'required-check'
    | 'review-required'
    | 'rule-violation'
    | 'unrecognized';

/**
 * Ordered most specific first: GitHub's generic "is not mergeable" prefix also introduces the policy, behind, and
 * conflict sentences `gh` prints.
 */
const MERGE_REFUSALS: ReadonlyArray<readonly [RegExp, MergeRefusal]> = [
    [/Head branch was modified/iu, 'head-moved'],
    [/already merged/iu, 'already-merged'],
    [/base branch policy prohibits/iu, 'base-policy'],
    [/not up to date with the base branch/iu, 'behind'],
    [/cannot be cleanly created|merge conflict/iu, 'conflict'],
    [/status checks? .*(?:expected|required|failing)/iu, 'required-check'],
    [/review is required|approving review/iu, 'review-required'],
    [/rule violations?/iu, 'rule-violation'],
    [/not mergeable/iu, 'not-mergeable'],
];

function classifyMergeRefusal(message: string): MergeRefusal {
    return MERGE_REFUSALS.find(([pattern]) => pattern.test(message))?.[1] ?? 'unrecognized';
}

/**
 * Prefix of the `GIT` error message that carries GitHub's refusal sentence. The Renderer quotes the sentence after it
 * in every locale, because no translated reason says more than GitHub's own words; matched by text until merge failures
 * carry a structured reason (https://github.com/tjx666/caxri/issues/1921).
 */
const GITHUB_MERGE_REFUSED_PREFIX = 'GitHub refused the merge: ';

function mergeFailureReason(error: unknown): MergeFailureReason {
    if (error instanceof ExternalStatusCliError) return error.kind;
    if (error instanceof NoMergeMethodError) return 'no-merge-method';
    if (error instanceof SyntaxError || error instanceof z.ZodError) return 'invalid-response';
    return 'unknown';
}

export interface GitPullRequestMergeDependencies {
    logger: StructuredLogger;
    /**
     * Drops the shared pull-request record so every surface reads the merged state on its next refresh instead of
     * serving the open record until its TTL expires.
     */
    forget(owner: string, repo: string, number: number): void;
    originRemote(rootPath: string): Promise<string>;
    /**
     * The Server-wide external CLI runner, so a merge is governed by the same `gh` quota circuit as every status read.
     */
    run: ExternalStatusRunner;
}

/**
 * `gh` prefixes its failures with a status glyph and may append usage text; the first meaningful line is what GitHub
 * actually said, such as "the base branch policy prohibits the merge".
 */
function githubFailureMessage(error: unknown): string {
    const raw = error instanceof Error ? error.message : errorMessage(error, '');
    const line = raw
        .split('\n')
        .map((candidate) => candidate.replace(/^[X!✗]\s+/u, '').trim())
        .find(Boolean);
    return line ?? 'GitHub did not accept the merge';
}

/**
 * Whether GitHub merged the pull request at the expected head even though `gh pr merge` reported a failure, such as a
 * timeout after GitHub accepted the merge. Any read failure answers no, so the original merge error stands.
 */
async function isMergedDespiteFailure(
    target: GitHubPullRequestMergeTarget,
    slug: string,
    run: ExternalStatusRunner,
): Promise<boolean> {
    try {
        const output = await run(
            'gh',
            ['pr', 'view', String(target.number), '--repo', slug, '--json', 'state,headRefOid'],
            target.cwd,
        );
        const view = mergedStateSchema.parse(JSON.parse(output));
        return (
            view.state === 'MERGED' &&
            (target.headSha === undefined || view.headRefOid === target.headSha)
        );
    } catch {
        return false;
    }
}

/**
 * Reads the repository's allowed merge methods, retrying once after a network failure. The read changes nothing, and a
 * local proxy dropping one request made the user's merge click fail in 0.1 seconds while the next click merged. The
 * merge call itself is never retried: GitHub may have accepted it before the connection dropped.
 */
async function readMergeSettings(
    slug: string,
    cwd: string,
    run: ExternalStatusRunner,
): Promise<string> {
    const read = () => run('gh', ['repo', 'view', slug, '--json', REPO_MERGE_SETTINGS_FIELDS], cwd);
    try {
        return await read();
    } catch (error) {
        if (!(error instanceof ExternalStatusCliError) || error.kind !== 'network') throw error;
        return read();
    }
}

function mergeFailure(error: unknown, step: MergeStep): CaxriError {
    if (error instanceof ExternalStatusCliError) {
        if (error.kind === 'network')
            return new CaxriError(
                'UNAVAILABLE',
                'Could not reach GitHub; check the network and merge again',
            );
        if (error.kind === 'not-found')
            return new CaxriError('UNAVAILABLE', 'GitHub CLI is not available on PATH');
        if (error.kind === 'not-logged-in')
            return new CaxriError(
                'UNAVAILABLE',
                'GitHub CLI is not logged in; run `gh auth login`',
            );
        if (error.kind === 'rate-limited')
            return new CaxriError(
                'UNAVAILABLE',
                'GitHub API rate limit reached; retry after it resets',
            );
    }
    // Only the merge call itself is GitHub refusing the merge; a failed settings read keeps its bare message.
    const prefix = step === 'pr.merge' ? GITHUB_MERGE_REFUSED_PREFIX : '';
    return new CaxriError('GIT', `${prefix}${githubFailureMessage(error)}`);
}

/**
 * A GitHub pull request named by its repository slug rather than a local checkout, plus an optional head it must still
 * have. `cwd` only gives `gh` a working directory; `--repo` decides which repository is merged.
 */
export interface GitHubPullRequestMergeTarget {
    cwd: string;
    headSha?: string;
    number: number;
    owner: string;
    repo: string;
}

/**
 * Merges one repository's GitHub pull request. Reads the repository's allowed merge methods first because `gh pr merge`
 * refuses to pick one non-interactively, then pins the merge to the head the user saw with `--match-head-commit`. A
 * failed merge call is checked against GitHub once more, because the merge may have completed after `gh` gave up.
 * Deliberately never passes `--delete-branch`: that would also delete the local branch, which a linked worktree may
 * still have checked out, and the repository's own auto-delete setting already covers the remote branch.
 */
export async function mergeGitHubPullRequestAt(
    target: GitHubPullRequestMergeTarget,
    dependencies: Omit<GitPullRequestMergeDependencies, 'originRemote'>,
): Promise<ServerOperationResult<'git.mergePullRequest'>> {
    const slug = `${target.owner}/${target.repo}`;
    const startedAt = performance.now();
    let method: MergeMethod | undefined;
    let step: MergeStep = 'repo.view';
    /**
     * Closed cause of a `gh pr merge` failure after which GitHub still reported the pull request merged.
     */
    let recoveredFrom: MergeFailureReason | undefined;
    try {
        const settings = repoMergeSettingsSchema.parse(
            JSON.parse(await readMergeSettings(slug, target.cwd, dependencies.run)),
        );
        method = chooseMergeMethod(settings);
        if (!method) throw new NoMergeMethodError();
        step = 'pr.merge';
        try {
            const mergeArguments = [
                'pr',
                'merge',
                String(target.number),
                '--repo',
                slug,
                `--${method}`,
                ...(target.headSha !== undefined ? ['--match-head-commit', target.headSha] : []),
            ];
            await dependencies.run('gh', mergeArguments, target.cwd, {
                timeoutMs: MERGE_TIMEOUT_MS,
            });
        } catch (error) {
            if (!(await isMergedDespiteFailure(target, slug, dependencies.run))) throw error;
            recoveredFrom = mergeFailureReason(error);
        }
    } catch (error) {
        const reason = mergeFailureReason(error);
        dependencies.logger.write('warn', logEventCatalog.git.githubCommandFailed, {
            durationMs: performance.now() - startedAt,
            fields: {
                operation: 'pr.merge',
                step,
                reason,
                // Only the closed category: the refusal text itself names the repository and the pull request.
                ...(step === 'pr.merge' &&
                    reason === 'other' && {
                        refusal: classifyMergeRefusal(githubFailureMessage(error)),
                    }),
                exitCode: error instanceof ExternalStatusCliError ? error.exitCode : null,
            },
        });
        throw error instanceof CaxriError ? error : mergeFailure(error, step);
    } finally {
        // A rejected merge may still have changed GitHub's view (a stale head, a new conflict), so the next read must
        // not serve the record that made the merge look possible.
        dependencies.forget(target.owner, target.repo, target.number);
    }
    dependencies.logger.write('info', logEventCatalog.git.githubCommand, {
        durationMs: performance.now() - startedAt,
        fields: { operation: 'pr.merge', method, ...(recoveredFrom && { recoveredFrom }) },
    });
    return { method, url: `https://github.com/${slug}/pull/${target.number}` };
}

/**
 * Merges the pull request of a local repository's GitHub `origin`.
 */
export async function mergeGitHubPullRequest(
    repo: GitRepoSummary,
    parameters: Pick<ServerOperationParameters<'git.mergePullRequest'>, 'headSha' | 'number'>,
    dependencies: GitPullRequestMergeDependencies,
): Promise<ServerOperationResult<'git.mergePullRequest'>> {
    const remote = parseGitHubRemote(await dependencies.originRemote(repo.rootPath));
    if (!remote) throw new CaxriError('UNAVAILABLE', 'This repository has no GitHub origin remote');
    return mergeGitHubPullRequestAt(
        { ...remote, cwd: repo.rootPath, headSha: parameters.headSha, number: parameters.number },
        dependencies,
    );
}
