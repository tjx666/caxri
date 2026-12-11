import type { GitRepositorySummary } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { logEventCatalog } from '@caxri/system';
import { describe, expect, it, vi } from 'vitest';

import type { ExternalStatusRunner } from '../../external-status';
import { ExternalStatusCliError } from '../../external-status';
import { chooseMergeMethod } from '../../external-status/merge-method';
import { mergeGitHubPullRequest, mergeGitHubPullRequestAt } from '../pull-request-merge';

const HEAD = 'a'.repeat(40);
const repo = { rootPath: '/workspace/widget' } as GitRepositorySummary;

function harness(
    settings: Record<string, boolean>,
    mergeFailure?: Error,
    view?: { headRefOid: string; state: string },
): {
    forget: ReturnType<typeof vi.fn>;
    run: ReturnType<typeof vi.fn<ExternalStatusRunner>>;
    merge: () => ReturnType<typeof mergeGitHubPullRequest>;
    failureRecords: () => unknown[];
    successRecords: () => unknown[];
} {
    const forget = vi.fn();
    const write = vi.fn<StructuredLogger['write']>();
    const run = vi.fn<ExternalStatusRunner>((_source, arguments_) => {
        if (arguments_[0] === 'repo') return Promise.resolve(JSON.stringify(settings));
        if (arguments_[1] === 'view')
            return view
                ? Promise.resolve(JSON.stringify(view))
                : Promise.reject(new ExternalStatusCliError('gh', 'network', 'offline'));
        return mergeFailure ? Promise.reject(mergeFailure) : Promise.resolve('');
    });
    return {
        forget,
        run,
        merge: () =>
            mergeGitHubPullRequest(
                repo,
                { number: 42, headSha: HEAD },
                {
                    forget,
                    logger: { write } as unknown as StructuredLogger,
                    originRemote: () => Promise.resolve('git@github.com:acme/widget.git'),
                    run,
                },
            ),
        successRecords: () =>
            write.mock.calls
                .filter(([, event]) => event === logEventCatalog.git.githubCommand)
                .map((call) => call[2]),
        failureRecords: () =>
            write.mock.calls
                .filter(([, event]) => event === logEventCatalog.git.githubCommandFailed)
                .map((call) => call[2]),
    };
}

describe('chooseMergeMethod', () => {
    it('prefers squash, then a merge commit, then rebase', () => {
        expect(
            chooseMergeMethod({
                squashMergeAllowed: true,
                mergeCommitAllowed: true,
                rebaseMergeAllowed: true,
            }),
        ).toBe('squash');
        expect(chooseMergeMethod({ mergeCommitAllowed: true, rebaseMergeAllowed: true })).toBe(
            'merge',
        );
        expect(chooseMergeMethod({ rebaseMergeAllowed: true })).toBe('rebase');
        expect(chooseMergeMethod({})).toBeUndefined();
    });
});

describe('mergeGitHubPullRequest', () => {
    it('merges with the allowed method pinned to the head the user saw, without deleting the branch', async () => {
        const { forget, merge, run } = harness({
            squashMergeAllowed: false,
            mergeCommitAllowed: true,
        });

        await expect(merge()).resolves.toEqual({
            method: 'merge',
            url: 'https://github.com/acme/widget/pull/42',
        });

        expect(run).toHaveBeenLastCalledWith(
            'gh',
            ['pr', 'merge', '42', '--repo', 'acme/widget', '--merge', '--match-head-commit', HEAD],
            '/workspace/widget',
            { timeoutMs: 60_000 },
        );
        expect(run.mock.calls.flatMap(([, arguments_]) => arguments_)).not.toContain(
            '--delete-branch',
        );
        expect(forget).toHaveBeenCalledWith('acme', 'widget', 42);
    });

    it("reports GitHub's own reason and still drops the stale record when the merge is refused", async () => {
        const { forget, merge } = harness(
            { squashMergeAllowed: true },
            new ExternalStatusCliError(
                'gh',
                'other',
                'X Pull request acme/widget#42 is not mergeable: the base branch policy prohibits the merge.\n',
            ),
        );

        await expect(merge()).rejects.toMatchObject({
            code: 'GIT',
            message:
                'GitHub refused the merge: Pull request acme/widget#42 is not mergeable: the base branch policy prohibits the merge.',
        });
        expect(forget).toHaveBeenCalledWith('acme', 'widget', 42);
    });

    it('reports success when GitHub merged the pull request after `gh pr merge` timed out', async () => {
        const { failureRecords, merge, successRecords } = harness(
            { squashMergeAllowed: true },
            new ExternalStatusCliError('gh', 'timeout', 'Command failed'),
            { headRefOid: HEAD, state: 'MERGED' },
        );

        await expect(merge()).resolves.toEqual({
            method: 'squash',
            url: 'https://github.com/acme/widget/pull/42',
        });
        expect(failureRecords()).toEqual([]);
        expect(successRecords()).toEqual([
            expect.objectContaining({
                fields: { operation: 'pr.merge', method: 'squash', recoveredFrom: 'timeout' },
            }),
        ]);
    });

    it('keeps the merge failure when GitHub still shows the pull request open', async () => {
        const { failureRecords, merge } = harness(
            { squashMergeAllowed: true },
            new ExternalStatusCliError('gh', 'timeout', 'Command failed'),
            { headRefOid: HEAD, state: 'OPEN' },
        );

        await expect(merge()).rejects.toMatchObject({ code: 'GIT' });
        expect(failureRecords()).toEqual([
            expect.objectContaining({
                fields: {
                    operation: 'pr.merge',
                    step: 'pr.merge',
                    reason: 'timeout',
                    exitCode: null,
                },
            }),
        ]);
    });

    it('keeps the merge failure when a different head was merged', async () => {
        const { merge } = harness(
            { squashMergeAllowed: true },
            new ExternalStatusCliError('gh', 'timeout', 'Command failed'),
            { headRefOid: 'b'.repeat(40), state: 'MERGED' },
        );

        await expect(merge()).rejects.toMatchObject({ code: 'GIT' });
    });

    it('retries the merge-settings read once when the network dropped it, then merges', async () => {
        const { failureRecords, merge, run } = harness({ squashMergeAllowed: true });
        const settingsRead = run.getMockImplementation()!;
        run.mockImplementationOnce(() =>
            Promise.reject(
                new ExternalStatusCliError(
                    'gh',
                    'network',
                    'Post "https://api.github.com/graphql": EOF',
                    1,
                ),
            ),
        ).mockImplementation(settingsRead);

        await expect(merge()).resolves.toMatchObject({ method: 'squash' });
        expect(run.mock.calls.map(([, arguments_]) => arguments_.slice(0, 2))).toEqual([
            ['repo', 'view'],
            ['repo', 'view'],
            ['pr', 'merge'],
        ]);
        expect(failureRecords()).toEqual([]);
    });

    it('names an unreachable GitHub instead of a Git failure when the retry also fails', async () => {
        const { failureRecords, merge, run } = harness({ squashMergeAllowed: true });
        run.mockImplementation(() =>
            Promise.reject(
                new ExternalStatusCliError(
                    'gh',
                    'network',
                    'Post "https://api.github.com/graphql": EOF',
                    1,
                ),
            ),
        );

        await expect(merge()).rejects.toMatchObject({
            code: 'UNAVAILABLE',
            message: 'Could not reach GitHub; check the network and merge again',
        });
        expect(run).toHaveBeenCalledTimes(2);
        expect(failureRecords()).toEqual([
            expect.objectContaining({
                fields: {
                    operation: 'pr.merge',
                    step: 'repo.view',
                    reason: 'network',
                    exitCode: 1,
                },
            }),
        ]);
    });

    it('never retries the merge call itself after a network failure', async () => {
        const { merge, run } = harness(
            { squashMergeAllowed: true },
            new ExternalStatusCliError(
                'gh',
                'network',
                'Post "https://api.github.com/graphql": EOF',
            ),
            { headRefOid: HEAD, state: 'OPEN' },
        );

        await expect(merge()).rejects.toMatchObject({ code: 'UNAVAILABLE' });
        expect(run.mock.calls.filter(([, arguments_]) => arguments_[1] === 'merge')).toHaveLength(
            1,
        );
    });

    it('refuses before calling GitHub when the repository allows no merge method', async () => {
        const { failureRecords, merge, run } = harness({});

        await expect(merge()).rejects.toMatchObject({
            message: 'This repository does not allow any merge method',
        });
        expect(run).toHaveBeenCalledTimes(1);
        expect(failureRecords()).toEqual([
            expect.objectContaining({
                fields: {
                    operation: 'pr.merge',
                    step: 'repo.view',
                    reason: 'no-merge-method',
                    exitCode: null,
                },
            }),
        ]);
    });

    /**
     * `gh` stderr, which the runner's error carries as its message, names the repository, the Pull Request, and
     * GitHub's policy text; `git.github_command_failed` keeps only the closed step, reason, and exit code.
     */
    it('logs the closed failure cause of a refused merge without the CLI message or argv', async () => {
        const { failureRecords, merge } = harness(
            { squashMergeAllowed: true },
            new ExternalStatusCliError(
                'gh',
                'other',
                'X Pull request acme/widget#42 is not mergeable: the base branch policy prohibits the merge.\n',
                1,
            ),
        );

        await expect(merge()).rejects.toMatchObject({ code: 'GIT' });

        expect(failureRecords()).toEqual([
            expect.objectContaining({
                fields: {
                    operation: 'pr.merge',
                    step: 'pr.merge',
                    reason: 'other',
                    refusal: 'base-policy',
                    exitCode: 1,
                },
            }),
        ]);
        const serialized = JSON.stringify(failureRecords());
        expect(serialized).not.toContain('acme');
        expect(serialized).not.toContain('widget');
        expect(serialized).not.toContain('base branch policy');
    });

    it.each([
        [
            'GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)',
            'head-moved',
        ],
        [
            'GraphQL: Required status check "guards" is expected. (mergePullRequest)',
            'required-check',
        ],
        [
            'GraphQL: At least 1 approving review is required by reviewers with write access. (mergePullRequest)',
            'review-required',
        ],
        ['GraphQL: Repository rule violations found (mergePullRequest)', 'rule-violation'],
        [
            'X Pull request acme/widget#42 is not mergeable: the merge commit cannot be cleanly created.',
            'conflict',
        ],
        [
            'X Pull request acme/widget#42 is not mergeable: the head branch is not up to date with the base branch.',
            'behind',
        ],
        ['GraphQL: Pull Request is not mergeable (mergePullRequest)', 'not-mergeable'],
        ['GraphQL: Something new (mergePullRequest)', 'unrecognized'],
    ])('logs the refusal %j as the closed category %s', async (stderr, refusal) => {
        const { failureRecords, merge } = harness(
            { squashMergeAllowed: true },
            new ExternalStatusCliError('gh', 'other', stderr, 1),
        );

        await expect(merge()).rejects.toMatchObject({ code: 'GIT' });

        const [record] = failureRecords() as Array<{ fields: { refusal?: string } }>;
        expect(record.fields.refusal).toBe(refusal);
    });

    it('does not call a failed merge-settings read a GitHub refusal', async () => {
        const write = vi.fn<StructuredLogger['write']>();
        await expect(
            mergeGitHubPullRequest(
                repo,
                { number: 42, headSha: HEAD },
                {
                    forget: vi.fn(),
                    logger: { write } as unknown as StructuredLogger,
                    originRemote: () => Promise.resolve('git@github.com:acme/widget.git'),
                    run: () =>
                        Promise.reject(
                            new ExternalStatusCliError(
                                'gh',
                                'other',
                                'GraphQL: Something broke',
                                1,
                            ),
                        ),
                },
            ),
        ).rejects.toMatchObject({ code: 'GIT', message: 'GraphQL: Something broke' });

        expect(write).toHaveBeenCalledWith(
            'warn',
            logEventCatalog.git.githubCommandFailed,
            expect.objectContaining({
                fields: { operation: 'pr.merge', step: 'repo.view', reason: 'other', exitCode: 1 },
            }),
        );
    });

    it('logs an unreadable merge-settings response as a closed invalid-response cause', async () => {
        const forget = vi.fn();
        const write = vi.fn();
        await expect(
            mergeGitHubPullRequest(
                repo,
                { number: 42, headSha: HEAD },
                {
                    forget,
                    logger: { write } as unknown as StructuredLogger,
                    originRemote: () => Promise.resolve('git@github.com:acme/widget.git'),
                    run: () => Promise.resolve('{"squashMergeAllowed": "acme/widget"'),
                },
            ),
        ).rejects.toMatchObject({ code: 'GIT' });

        expect(write).toHaveBeenCalledWith(
            'warn',
            logEventCatalog.git.githubCommandFailed,
            expect.objectContaining({
                fields: {
                    operation: 'pr.merge',
                    step: 'repo.view',
                    reason: 'invalid-response',
                    exitCode: null,
                },
            }),
        );
        expect(JSON.stringify(write.mock.calls)).not.toContain('acme/widget');
    });
});

describe('mergeGitHubPullRequestAt without headSha', () => {
    it('omits --match-head-commit when merging a pull request link without a pinned head SHA', async () => {
        const forget = vi.fn();
        const write = vi.fn<StructuredLogger['write']>();
        const run = vi.fn<ExternalStatusRunner>((_source, arguments_) => {
            if (arguments_[0] === 'repo')
                return Promise.resolve(JSON.stringify({ squashMergeAllowed: true }));
            return Promise.resolve('');
        });

        await expect(
            mergeGitHubPullRequestAt(
                { cwd: '/workspace/widget', number: 77, owner: 'acme', repo: 'other' },
                { forget, logger: { write } as unknown as StructuredLogger, run },
            ),
        ).resolves.toEqual({
            method: 'squash',
            url: 'https://github.com/acme/other/pull/77',
        });

        expect(run).toHaveBeenLastCalledWith(
            'gh',
            ['pr', 'merge', '77', '--repo', 'acme/other', '--squash'],
            '/workspace/widget',
            { timeoutMs: 60_000 },
        );
        expect(forget).toHaveBeenCalledWith('acme', 'other', 77);
    });

    it('recovers from a timed-out merge when GitHub reports MERGED and headSha was omitted', async () => {
        const forget = vi.fn();
        const write = vi.fn<StructuredLogger['write']>();
        const run = vi.fn<ExternalStatusRunner>((_source, arguments_) => {
            if (arguments_[0] === 'repo')
                return Promise.resolve(JSON.stringify({ squashMergeAllowed: true }));
            if (arguments_[1] === 'view')
                return Promise.resolve(JSON.stringify({ headRefOid: HEAD, state: 'MERGED' }));
            return Promise.reject(new ExternalStatusCliError('gh', 'timeout', 'timed out'));
        });

        await expect(
            mergeGitHubPullRequestAt(
                { cwd: '/workspace/widget', number: 77, owner: 'acme', repo: 'other' },
                { forget, logger: { write } as unknown as StructuredLogger, run },
            ),
        ).resolves.toEqual({
            method: 'squash',
            url: 'https://github.com/acme/other/pull/77',
        });
        expect(forget).toHaveBeenCalledWith('acme', 'other', 77);
    });
});
