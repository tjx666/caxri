import { useCallback } from 'react';

import type { MobilePreviewTarget } from '@caxri/protocol';

import { showToast } from '../../../components/toast-store';
import { useTranslation } from '../../../i18n';
import type { useSessionPreviews } from './use-session-previews';

export type SessionPreviews = ReturnType<typeof useSessionPreviews>;

/**
 * Opens one previewable port in the in-app browser. Failures after pushing `/browser` render inline with a Retry button
 * inside `InAppBrowserScreen`; only a refusal before navigation falls back to a Toast.
 */
export const useOpenPreview = (
    previews: SessionPreviews,
): ((target: MobilePreviewTarget) => Promise<void>) => {
    const { t } = useTranslation();
    const { open } = previews;
    return useCallback(
        async (target) => {
            if (!(await open(target))) {
                showToast(
                    'error',
                    t('browser.preview.openFailedTitle'),
                    t('browser.preview.openFailedBody'),
                );
            }
        },
        [open, t],
    );
};
