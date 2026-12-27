import type { TerminalReferencePreview } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import {
    mergePullRequestLink,
    pullRequestReferenceKey,
    referencePreviewStaleTime,
    shouldRefetchReferencePreviewOnFocus,
} from '../reference-preview-query';

function github(overrides: Partial<Extract<TerminalReferencePreview, { kind: 'github' }>>) {
    return {
        kind: 'github',
        author: 'a',
        createdAt: 0,
        isDraft: false,
        isMerged: false,
        isPullRequest: true,
        number: 1,
        state: 'open',
        title: 't',
        url: 'https://github.com/o/r/pull/1',
        ...overrides,
    } satisfies TerminalReferencePreview;
}

describe('referencePreviewStaleTime', () => {
    it('re-reads an open, draft, or unanswered pull request after a minute', () => {
        expect(referencePreviewStaleTime(github({}))).toBe(60_000);
        expect(referencePreviewStaleTime(github({ isDraft: true }))).toBe(60_000);
        expect(referencePreviewStaleTime(undefined)).toBe(60_000);
        expect(
            referencePreviewStaleTime({ kind: 'unavailable', reason: 'unreadable' } as never),
        ).toBe(60_000);
    });

    it('trusts a merged or closed pull request and an issue for thirty minutes', () => {
        expect(referencePreviewStaleTime(github({ isMerged: true, state: 'closed' }))).toBe(
            1_800_000,
        );
        expect(referencePreviewStaleTime(github({ state: 'closed' }))).toBe(1_800_000);
        expect(referencePreviewStaleTime(github({ isPullRequest: false }))).toBe(1_800_000);
    });

    it('refetches on window focus only for visible non-settled previews', () => {
        const open = github({});
        const merged = github({ isMerged: true, state: 'closed' });
        expect(shouldRefetchReferencePreviewOnFocus(open, true)).toBe(true);
        expect(shouldRefetchReferencePreviewOnFocus(open, false)).toBe(false);
        expect(shouldRefetchReferencePreviewOnFocus(merged, true)).toBe(false);
        expect(shouldRefetchReferencePreviewOnFocus(merged, false)).toBe(false);
        expect(shouldRefetchReferencePreviewOnFocus(undefined, true)).toBe(true);
        expect(shouldRefetchReferencePreviewOnFocus(undefined, false)).toBe(false);
    });
});

describe('mergePullRequestLink', () => {
    const reference = { owner: 'acme', repo: 'widget', number: 42 };

    it('formats the reference key consistently', () => {
        expect(pullRequestReferenceKey(reference)).toBe('acme/widget#42');
    });

    it('merges once, notifies on success, deduplicates concurrent calls, and invalidates previews', async () => {
        const deferred = Promise.withResolvers<{ method: 'squash'; url: string }>();
        const request = vi.fn(() => deferred.promise);
        const invalidate = vi.fn(() => Promise.resolve());
        const notifyMerged = vi.fn();

        const first = mergePullRequestLink(reference, 'term-1', {
            invalidate,
            notifyMerged,
            request,
        });
        const duplicate = await mergePullRequestLink(reference, 'term-1', {
            invalidate,
            notifyMerged,
            request,
        });

        expect(duplicate).toBeUndefined();
        expect(request).toHaveBeenCalledTimes(1);
        expect(request).toHaveBeenCalledWith({
            owner: 'acme',
            repo: 'widget',
            number: 42,
            terminalId: 'term-1',
        });

        const merged = { method: 'squash' as const, url: 'https://github.com/acme/widget/pull/42' };
        deferred.resolve(merged);
        await expect(first).resolves.toEqual(merged);
        expect(notifyMerged).toHaveBeenCalledWith('acme/widget#42');
        expect(invalidate).toHaveBeenCalledTimes(1);
    });

    it('invalidates previews and skips the success notice when the merge fails', async () => {
        const request = vi.fn(() => Promise.reject(new Error('GitHub refused the merge: blocked')));
        const invalidate = vi.fn(() => Promise.resolve());
        const notifyMerged = vi.fn();

        await expect(
            mergePullRequestLink(reference, undefined, { invalidate, notifyMerged, request }),
        ).resolves.toBeUndefined();

        expect(request).toHaveBeenCalledWith({ owner: 'acme', repo: 'widget', number: 42 });
        expect(notifyMerged).not.toHaveBeenCalled();
        expect(invalidate).toHaveBeenCalledTimes(1);
    });
});
