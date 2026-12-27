import type { ReactNode, RefObject } from 'react';
import { useEffect, useRef } from 'react';

import { Button } from '@/components/ui/button';

import { useTranslation } from '../../../i18n';
import { AGENT_CHAT_HISTORY_HEAD_ATTRIBUTE } from './agent-chat-history';

/**
 * How far above the view the next page starts loading, so a reader scrolling back at a steady pace rarely reaches the
 * top before it arrives.
 */
const PRELOAD_MARGIN_PX = 1600;

/**
 * The top of a Chat transcript whose conversation goes back further than the pane holds: it loads the previous page
 * once the reader scrolls near it, says so while a page is on its way or failed, and says when the rest cannot be shown
 * in Chat at all. Between pages it offers a `Load earlier messages` button, so a keyboard or screen reader user who
 * never scrolls the view still reaches older history.
 */
export function AgentChatHistoryHead({
    hasFailed,
    hasMore,
    isAutoLoadEnabled = true,
    isLoading,
    isUnavailable,
    loadedCount,
    onLoad,
    onOpenAsTerminal,
    providerName,
    scrollReference,
}: {
    hasFailed: boolean;
    hasMore: boolean;
    /**
     * Disabled while tail-first mount is still filling or the Chat is hidden so the observer cannot race startup.
     */
    isAutoLoadEnabled?: boolean;
    isLoading: boolean;
    /**
     * Older history exists that Chat cannot show.
     */
    isUnavailable: boolean;
    /**
     * Items read back so far. Observing again after each page loads the next one when the reader is still near the top,
     * which a lasting intersection would not report a second time.
     */
    loadedCount: number;
    onLoad: () => void;
    onOpenAsTerminal: (() => void) | undefined;
    providerName: string;
    scrollReference: RefObject<HTMLDivElement | null>;
}): ReactNode {
    const { t } = useTranslation();
    const sentinelReference = useRef<HTMLDivElement | null>(null);
    const canLoad = hasMore && isAutoLoadEnabled && !isLoading && !hasFailed;
    useEffect(() => {
        const sentinel = sentinelReference.current;
        const root = scrollReference.current;
        if (!canLoad || !sentinel || !root) return;
        const observer = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) onLoad();
            },
            { root, rootMargin: `${PRELOAD_MARGIN_PX}px 0px 0px 0px` },
        );
        observer.observe(sentinel);
        return () => observer.disconnect();
    }, [canLoad, loadedCount, onLoad, scrollReference]);
    if (hasMore)
        return (
            <div
                {...{ [AGENT_CHAT_HISTORY_HEAD_ATTRIBUTE]: '' }}
                className="flex min-h-4 justify-center"
                ref={sentinelReference}
            >
                {hasFailed ? (
                    <p className="m-0 text-[11px] text-muted" role="status">
                        {t('agentChat.history.loadFailed')}{' '}
                        <Button
                            size="inline"
                            variant="link"
                            className="text-foreground"
                            onClick={onLoad}
                        >
                            {t('common.retry')}
                        </Button>
                    </p>
                ) : isLoading ? (
                    <p className="m-0 text-[11px] text-muted" role="status">
                        {t('agentChat.history.loading')}
                    </p>
                ) : (
                    <button
                        className="cursor-pointer rounded border-0 bg-transparent px-1 text-[11px] text-muted hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-accent"
                        type="button"
                        onClick={onLoad}
                    >
                        {t('agentChat.history.loadEarlier')}
                    </button>
                )}
            </div>
        );
    if (!isUnavailable) return null;
    return (
        <p
            {...{ [AGENT_CHAT_HISTORY_HEAD_ATTRIBUTE]: '' }}
            className="m-0 text-center text-[11px] text-muted"
        >
            {t('agentChat.history.unavailable', { provider: providerName })}
            {onOpenAsTerminal && (
                <>
                    {' '}
                    <Button
                        size="inline"
                        variant="link"
                        className="text-foreground"
                        onClick={onOpenAsTerminal}
                    >
                        {t('agentChat.dock.openAsTerminal')}
                    </Button>
                </>
            )}
        </p>
    );
}
