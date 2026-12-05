import { describe, expect, it, vi } from 'vitest';

import { harness, pullRequestJson } from './session-pull-requests.fixture';

/**
 * `gh pr list --head=<branch>` matches the branch name in any fork, so a contributor's fork PR from a same-named branch
 * (typically an integration branch such as `canary`) must not become the Session's pull request.
 */
describe('SessionPullRequestService fork heads', () => {
    it('ignores a fork pull request whose head branch only shares the Session branch name', async () => {
        const gh = vi.fn((arguments_: readonly string[]) =>
            Promise.resolve(
                arguments_[1] === 'list'
                    ? `[${pullRequestJson({ number: 7, state: 'OPEN', isCrossRepository: true })}]`
                    : pullRequestJson({ number: 7, state: 'OPEN' }),
            ),
        );
        const { service } = await harness({ gh });
        await service.refresh();
        expect(service.snapshot().pullRequests['session-1']).toBeUndefined();
        expect(gh).toHaveBeenCalledTimes(1);
    });

    it('picks the same-repository pull request over an open fork one on the same branch name', async () => {
        const gh = vi.fn((arguments_: readonly string[]) => {
            if (arguments_[1] === 'list')
                return Promise.resolve(
                    `[${pullRequestJson({ number: 8, state: 'OPEN', isCrossRepository: true })},${pullRequestJson(
                        { number: 3, state: 'MERGED' },
                    )}]`,
                );
            expect(arguments_[2]).toBe('3');
            return Promise.resolve(pullRequestJson({ number: 3, state: 'MERGED' }));
        });
        const { service } = await harness({ gh });
        await service.refresh();
        expect(service.snapshot().pullRequests['session-1']).toMatchObject({
            number: 3,
            state: 'merged',
        });
    });
});
