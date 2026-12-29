import { useCallback, useEffect, useRef, useState } from 'react';

import type { PendingPreviewOpenHandle } from '../preview-open-resolution';
import { pendingPreviewOpenStore } from '../preview-open-resolution';

export type BrowserInitialTarget =
    | { retry?: () => void; status: 'failed' }
    | { status: 'pending' }
    | { status: 'ready'; url: string };

/**
 * Resolves the opening URL of `InAppBrowserScreen`: synchronous for an ordinary `url` route parameter, or asynchronous
 * when a Preview tap navigated immediately with `previewOpenId` while `mobile.preview.open` was still in flight. On
 * failure the screen stays mounted and exposes `retry` to re-invoke `mobile.preview.open` in place.
 */
export const useBrowserInitialTarget = ({
    initialUrl,
    previewOpenId,
}: {
    initialUrl: string | undefined;
    previewOpenId: string | undefined;
}): BrowserInitialTarget => {
    const [resolvedPreview, setResolvedPreview] = useState<{
        attempt: number;
        id: string;
        url: string | null;
    } | null>(null);
    const [attempt, setAttempt] = useState(0);
    const handleReference = useRef<{ handle: PendingPreviewOpenHandle; id: string } | null>(null);
    const isActiveReference = useRef(true);

    useEffect(() => {
        if (!previewOpenId || initialUrl) {
            handleReference.current = null;
            return;
        }
        isActiveReference.current = true;
        const handle = pendingPreviewOpenStore.acquire(previewOpenId);
        handleReference.current = { handle, id: previewOpenId };
        void handle.promise.then((result) => {
            if (!isActiveReference.current || handleReference.current?.id !== previewOpenId) return;
            setResolvedPreview({ attempt: 0, id: previewOpenId, url: result?.url ?? null });
        });
        return () => {
            isActiveReference.current = false;
            handleReference.current = null;
            handle.release();
        };
    }, [initialUrl, previewOpenId]);

    const retry = useCallback((): void => {
        if (!previewOpenId) return;
        const current = handleReference.current;
        if (!current || current.id !== previewOpenId) return;
        const nextAttempt = attempt + 1;
        setAttempt(nextAttempt);
        setResolvedPreview(null);
        void current.handle.retry().then((result) => {
            if (!isActiveReference.current || handleReference.current?.id !== previewOpenId) return;
            setResolvedPreview({
                attempt: nextAttempt,
                id: previewOpenId,
                url: result?.url ?? null,
            });
        });
    }, [attempt, previewOpenId]);

    if (initialUrl) return { status: 'ready', url: initialUrl };
    if (!previewOpenId) return { status: 'ready', url: 'about:blank' };
    if (resolvedPreview?.id !== previewOpenId || resolvedPreview.attempt !== attempt)
        return { status: 'pending' };
    return resolvedPreview.url
        ? { status: 'ready', url: resolvedPreview.url }
        : { retry, status: 'failed' };
};
