import { useSyncExternalStore } from 'react';

import type {
    MethodResult,
    ServerOperationParameters,
    TerminalReferencePreview,
} from '@caxri/protocol';
import { notifyListeners } from '@caxri/utils';
import { useQuery } from '@tanstack/react-query';

import { useSurfaceVisibility } from '@/hooks/surface-visibility/use-surface-visibility';

import { translate } from '../../i18n';
import { bulkReadQueue } from '../../lib/bulk-read/bulk-read-queue';
import { caxri } from '../../lib/caxri';
import { pullRequestLinkState } from '../../lib/link-summary';
import { caxriQueryKey, queryClient } from '../../queries/client';
import { invalidateTerminalReferencePreview } from '../../queries/invalidation-delivery';
import { pushToast, tryCommand } from '../../stores/toasts';

export interface PullRequestReference {
    number: number;
    owner: string;
    repo: string;
}

/**
 * How long a settled reference (a merged or closed pull request, an issue) is trusted before a focus or remount
 * refetches it.
 */
const SETTLED_STALE_TIME_MS = 30 * 60_000;
/**
 * How long a pull request that can still change (open, draft, or not yet known) is trusted. A transcript can stay
 * mounted for hours, so a pull request merged in the browser must show as merged shortly after the user returns to
 * Caxri. The Server's reference cache for an open pull request is the same length (see `github-reference.ts`), so a
 * refetch after this window reads GitHub again instead of the Server's copy.
 */
const LIVE_STALE_TIME_MS = 60_000;

const mergingReferences = new Set<string>();
const mergeListeners = new Set<() => void>();

function emitMergingChange(): void {
    notifyListeners(mergeListeners, undefined);
}

function subscribeMerging(listener: () => void): () => void {
    mergeListeners.add(listener);
    return () => {
        mergeListeners.delete(listener);
    };
}

export function pullRequestReferenceKey({ number, owner, repo }: PullRequestReference): string {
    return `${owner}/${repo}#${number}`;
}

/**
 * Whether a merge triggered from a pull-request link hover card is currently in flight. Stored outside the card so
 * moving the pointer away and hovering again keeps the button disabled instead of allowing a duplicate merge.
 */
export function useIsPullRequestMergePending(reference: PullRequestReference | undefined): boolean {
    const key = reference ? pullRequestReferenceKey(reference) : undefined;
    return useSyncExternalStore(subscribeMerging, () =>
        key !== undefined ? mergingReferences.has(key) : false,
    );
}

export interface MergePullRequestLinkDependencies {
    invalidate?: () => Promise<void>;
    notifyMerged?: (pullRequest: string) => void;
    request?: (
        parameters: ServerOperationParameters<'git.mergeGitHubPullRequest'>,
    ) => Promise<MethodResult<'git.mergeGitHubPullRequest'>>;
}

/**
 * Merges a linked GitHub pull request through Server Core, reports success or refusal via toasts, and invalidates
 * mounted reference previews on both outcomes so the link reflects GitHub's latest state.
 */
export async function mergePullRequestLink(
    reference: PullRequestReference,
    terminalId: string | undefined,
    dependencies: MergePullRequestLinkDependencies = {},
): Promise<MethodResult<'git.mergeGitHubPullRequest'> | undefined> {
    const key = pullRequestReferenceKey(reference);
    if (mergingReferences.has(key)) return undefined;
    mergingReferences.add(key);
    emitMergingChange();
    const request =
        dependencies.request ??
        ((parameters) => caxri.request('git.mergeGitHubPullRequest', parameters));
    const invalidate =
        dependencies.invalidate ?? (() => invalidateTerminalReferencePreview(queryClient));
    const notifyMerged =
        dependencies.notifyMerged ??
        ((pullRequest: string) =>
            pushToast('success', translate('agentChat.link.merged', { pullRequest })));
    try {
        const result = await tryCommand(
            translate('agentChat.link.mergeFailed', { pullRequest: key }),
            () =>
                request({
                    owner: reference.owner,
                    repo: reference.repo,
                    number: reference.number,
                    ...(terminalId !== undefined && { terminalId }),
                }),
        );
        if (!result) return undefined;
        notifyMerged(key);
        return result;
    } finally {
        mergingReferences.delete(key);
        emitMergingChange();
        // Refresh on failure too: a rejected merge may mean the pull request was already merged or closed elsewhere.
        // Fire-and-forget: any refetch failure surfaces through query state.
        void invalidate();
    }
}

/**
 * Stale window for a `terminal.reference.preview` answer: short while the pull request can still change, long once it
 * is merged or closed, long for an issue whose title is all the preview carries, and short when the read has not
 * answered yet.
 */
export function referencePreviewStaleTime(preview: TerminalReferencePreview | undefined): number {
    if (preview?.kind !== 'github') return LIVE_STALE_TIME_MS;
    if (!preview.isPullRequest) return SETTLED_STALE_TIME_MS;
    const state = pullRequestLinkState(preview);
    return state === 'merged' || state === 'closed' ? SETTLED_STALE_TIME_MS : LIVE_STALE_TIME_MS;
}

/**
 * Whether window focus should re-read this preview: only visible surfaces showing a still-live preview refresh; hidden
 * kept-alive panes and settled PRs/issues stay quiet.
 */
export function shouldRefetchReferencePreviewOnFocus(
    preview: TerminalReferencePreview | undefined,
    isVisible: boolean,
): boolean {
    return isVisible && referencePreviewStaleTime(preview) === LIVE_STALE_TIME_MS;
}

/**
 * The one Terminal reference preview read behind a pull request link's icon and text, and the Chat's tracker card.
 * Sharing the query key and options lets them dedupe into one request and one targeted invalidation.
 */
export function useReferencePreview(
    terminalId: string | undefined,
    reference: PullRequestReference | undefined,
) {
    const { isVisible } = useSurfaceVisibility();
    const parameters = {
        terminalId: terminalId ?? '',
        reference: {
            kind: 'github' as const,
            ...(reference ?? { owner: '', repo: '', number: 1 }),
        },
    };
    return useQuery({
        queryKey: caxriQueryKey('terminal.reference.preview', parameters),
        // Every link in a long transcript reads on mount; the shared queue keeps that burst inside the Server's budget.
        queryFn: () =>
            bulkReadQueue.run(() => caxri.request('terminal.reference.preview', parameters)),
        enabled: terminalId !== undefined && reference !== undefined,
        refetchOnWindowFocus: (query) =>
            shouldRefetchReferencePreviewOnFocus(query.state.data, isVisible),
        retry: false,
        staleTime: (query) => referencePreviewStaleTime(query.state.data),
    });
}
