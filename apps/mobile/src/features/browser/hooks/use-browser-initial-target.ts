import { useEffect, useRef, useState } from 'react';

import { pendingPreviewOpenStore } from '../preview-open-resolution';

export type BrowserInitialTarget =
    { status: 'failed' } | { status: 'pending' } | { status: 'ready'; url: string };

/**
 * Resolves the opening URL of `InAppBrowserScreen`: synchronous for an ordinary `url` route parameter, or asynchronous
 * when a Preview tap navigated immediately with `previewOpenId` while `mobile.preview.open` was still in flight.
 */
export const useBrowserInitialTarget = ({
    initialUrl,
    onPreviewFailed,
    previewOpenId,
}: {
    initialUrl: string | undefined;
    onPreviewFailed: () => void;
    previewOpenId: string | undefined;
}): BrowserInitialTarget => {
    const [resolvedPreview, setResolvedPreview] = useState<{
        id: string;
        url: string | null;
    } | null>(null);
    const onPreviewFailedReference = useRef(onPreviewFailed);

    useEffect(() => {
        onPreviewFailedReference.current = onPreviewFailed;
    }, [onPreviewFailed]);

    useEffect(() => {
        if (!previewOpenId || initialUrl) return;
        let isActive = true;
        const handle = pendingPreviewOpenStore.acquire(previewOpenId);
        void handle.promise.then((result) => {
            if (!isActive) return;
            setResolvedPreview({ id: previewOpenId, url: result?.url ?? null });
            if (!result) onPreviewFailedReference.current();
        });
        return () => {
            isActive = false;
            handle.release();
        };
    }, [initialUrl, previewOpenId]);

    if (initialUrl) return { status: 'ready', url: initialUrl };
    if (!previewOpenId) return { status: 'ready', url: 'about:blank' };
    if (resolvedPreview?.id !== previewOpenId) return { status: 'pending' };
    return resolvedPreview.url
        ? { status: 'ready', url: resolvedPreview.url }
        : { status: 'failed' };
};
