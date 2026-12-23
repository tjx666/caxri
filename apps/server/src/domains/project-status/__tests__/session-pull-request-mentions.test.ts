import { describe, expect, it, vi } from 'vitest';

import {
    createdPullRequestLines,
    gitSummary,
    harness,
    pullRequestJson,
    session,
} from './session-pull-requests.fixture';

/**
 * A pull request link the Agent merely wrote in its prose, as opposed to one its own `gh pr create` returned.
 */
describe('SessionPullRequestService mentioned pull requests', () => {
    it('trusts a merely mentioned PR link only for the Session repository', async () => {
        const gh = vi.fn((arguments_: readonly string[]) => {
            if (arguments_[1] === 'view') return Promise.resolve(pullRequestJson({ number: 7 }));
            return Promise.resolve('[]');
        });
        const mention = (url: string): string =>
            JSON.stringify({
                type: 'assistant',
                message: { content: [{ type: 'text', text: `See ${url}.` }] },
            });
        const { service, setTranscript } = await harness({ gh });
        await setTranscript([mention('https://github.com/stranger/repo/pull/7')]);
        await service.refresh();
        expect(gh.mock.calls.map(([arguments_]) => arguments_[1])).toEqual(['list']);
        expect(service.snapshot().pullRequests['session-1']).toBeUndefined();

        await setTranscript([
            mention('https://github.com/stranger/repo/pull/7'),
            mention('https://github.com/example/example/pull/7'),
        ]);
        await service.refresh();
        expect(service.snapshot().pullRequests['session-1']).toMatchObject({
            number: 7,
            source: 'agent',
        });
    });

    it('ignores a mentioned PR that merged before the Session existed, but keeps a created one', async () => {
        const createdAt = Date.parse('2026-10-23T00:00:00Z');
        const gh = vi.fn((arguments_: readonly string[]) => {
            if (arguments_[1] === 'view')
                return Promise.resolve(
                    pullRequestJson({ number: 7, mergedAt: '2026-10-19T06:11:53Z' }),
                );
            return Promise.resolve('[]');
        });
        const { service, setTranscript } = await harness({
            gh,
            sessions: [session({ createdAt, primaryAgentTerminalId: 'terminal-1' })],
        });
        const mention = JSON.stringify({
            type: 'assistant',
            message: {
                content: [
                    { type: 'text', text: 'Related: https://github.com/example/example/pull/7.' },
                ],
            },
        });
        await setTranscript([mention]);
        await service.refreshSession('session-1');
        expect(service.snapshot().pullRequests['session-1']).toBeUndefined();
        expect(gh.mock.calls.map(([arguments_]) => arguments_[1])).toEqual(['view', 'list']);

        await setTranscript([mention, ...createdPullRequestLines]);
        await service.refreshSession('session-1');
        expect(service.snapshot().pullRequests['session-1']).toMatchObject({
            number: 7,
            state: 'merged',
        });
    });

    it('does not re-run git.summary for a cached matching or rejected mentioned PR within TTL', async () => {
        let now = Date.parse('2026-10-23T00:00:00Z');
        const summary = vi.fn(() => Promise.resolve(gitSummary('feat/x')));
        const gh = vi.fn((arguments_: readonly string[]) => {
            if (arguments_[1] === 'view')
                return Promise.resolve(pullRequestJson({ number: 7, state: 'OPEN' }));
            return Promise.resolve('[]');
        });
        const mention = (url: string): string =>
            JSON.stringify({
                type: 'assistant',
                message: { content: [{ type: 'text', text: `See ${url}.` }] },
            });
        const { service, setTranscript } = await harness({ gh, now: () => now, summary });

        await setTranscript([mention('https://github.com/stranger/repo/pull/7')]);
        await service.refresh();
        const afterFirstForeign = summary.mock.calls.length;
        expect(afterFirstForeign).toBeGreaterThan(0);

        now += 30_000;
        await service.refresh();
        expect(summary).toHaveBeenCalledTimes(afterFirstForeign);

        // Changing the mentioned PR invalidates the cached rejection immediately.
        await setTranscript([
            mention('https://github.com/stranger/repo/pull/7'),
            mention('https://github.com/example/example/pull/7'),
        ]);
        await service.refresh();
        const afterMatch = summary.mock.calls.length;
        expect(afterMatch).toBeGreaterThan(afterFirstForeign);
        expect(service.snapshot().pullRequests['session-1']).toMatchObject({
            number: 7,
            source: 'agent',
        });

        now += 30_000;
        await service.refresh();
        expect(summary).toHaveBeenCalledTimes(afterMatch);
    });
});

/**
 * A Session with no pull request of its own falls back to its checkout's branch, which may still sit on a branch whose
 * pull request landed long before the Session was opened.
 */
describe('SessionPullRequestService branch pull requests that predate the Session', () => {
    const createdAt = Date.parse('2026-10-23T00:00:00Z');
    const branchGh = (pullRequest: Record<string, unknown>) =>
        vi.fn((arguments_: readonly string[]) =>
            Promise.resolve(
                arguments_[1] === 'list'
                    ? `[${pullRequestJson({ number: 7, state: pullRequest.state })}]`
                    : pullRequestJson({ number: 7, ...pullRequest }),
            ),
        );

    it.each([
        [
            'merged',
            { state: 'MERGED', mergedAt: '2026-10-19T06:11:53Z', closedAt: '2026-10-19T06:11:53Z' },
        ],
        ['closed', { state: 'CLOSED', closedAt: '2026-10-19T06:11:53Z' }],
    ])('ignores a branch pull request %s before the Session existed', async (_, pullRequest) => {
        const { service } = await harness({
            gh: branchGh(pullRequest),
            sessions: [session({ createdAt, primaryAgentTerminalId: 'terminal-1' })],
        });

        await service.refreshSession('session-1');

        expect(service.snapshot().pullRequests['session-1']).toBeUndefined();
    });

    it('keeps a branch pull request merged after the Session was created', async () => {
        const { service } = await harness({
            gh: branchGh({
                state: 'MERGED',
                mergedAt: '2026-10-24T06:11:53Z',
                closedAt: '2026-10-24T06:11:53Z',
            }),
            sessions: [session({ createdAt, primaryAgentTerminalId: 'terminal-1' })],
        });

        await service.refreshSession('session-1');

        expect(service.snapshot().pullRequests['session-1']).toMatchObject({
            number: 7,
            source: 'branch',
            state: 'merged',
        });
    });
});
