import type { KeyboardEvent, RefObject } from 'react';

import { Search, X } from 'lucide-react';

import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { Spinner } from '../../../components/ui/spinner';
import { useTranslation } from '../../../i18n';
import { isImeComposing } from '../../../lib/ime';

/**
 * Search header pinned at the top of the message rail's list, plus an optional load-earlier button when older history
 * pages are still available.
 */
export function AgentChatRailSearch({
    earlierStatus,
    inputReference,
    isOpen,
    matchCount,
    query,
    totalCount,
    onClear,
    onClose,
    onFocusFirstRow,
    onLoadEarlier,
    onQueryChange,
    onSubmit,
}: {
    earlierStatus: 'failed' | 'idle' | 'loading';
    inputReference: RefObject<HTMLInputElement | null>;
    isOpen: boolean;
    /**
     * Present while a non-empty search query is active; `undefined` while showing the unfiltered list.
     */
    matchCount: number | undefined;
    query: string;
    totalCount: number;
    onClear: () => void;
    onClose: () => void;
    onFocusFirstRow: () => void;
    onLoadEarlier?: () => void;
    onQueryChange: (value: string) => void;
    onSubmit: () => void;
}) {
    const { t } = useTranslation();
    const isLoadingEarlier = earlierStatus === 'loading';
    const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
        if (isImeComposing(event)) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            if (query !== '') onClear();
            else onClose();
            return;
        }
        if (event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            onSubmit();
            return;
        }
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            event.stopPropagation();
            onFocusFirstRow();
        }
    };
    return (
        <>
            <div
                aria-hidden={!isOpen || undefined}
                className="flex shrink-0 items-center gap-1.5 border-b border-border px-2.5 py-1.5"
            >
                <Search aria-hidden="true" className="shrink-0 text-muted" size={13} />
                <Input
                    appearance="embedded"
                    aria-label={t('agentChat.rail.searchLabel')}
                    className="h-auto flex-1 px-0 text-[12px] text-foreground [&::-webkit-search-cancel-button]:appearance-none"
                    data-agent-chat-rail-search=""
                    placeholder={t('agentChat.rail.searchPlaceholder')}
                    ref={inputReference}
                    size="dense"
                    spellCheck={false}
                    tabIndex={isOpen ? 0 : -1}
                    type="search"
                    value={query}
                    onChange={(event) => onQueryChange(event.currentTarget.value)}
                    onKeyDown={handleKeyDown}
                />
                {matchCount === undefined ? null : (
                    <>
                        <span
                            aria-live="polite"
                            className="shrink-0 text-[11px] text-muted tabular-nums"
                            data-agent-chat-rail-count=""
                        >
                            {matchCount}/{totalCount}
                        </span>
                        <Button
                            aria-label={t('agentChat.rail.clearSearch')}
                            className="size-5 shrink-0 rounded text-muted enabled:not-aria-disabled:hover:text-foreground"
                            data-agent-chat-rail-clear=""
                            size="icon"
                            tabIndex={isOpen ? 0 : -1}
                            variant="ghost"
                            onClick={() => {
                                onClear();
                                inputReference.current?.focus();
                            }}
                            onPointerDown={(event) => event.preventDefault()}
                        >
                            <X size={12} />
                        </Button>
                    </>
                )}
            </div>
            {onLoadEarlier ? (
                <div className="shrink-0 border-b border-border/60 px-2 py-1">
                    <Button
                        className="min-h-6 w-full gap-1.5 rounded text-muted enabled:not-aria-disabled:hover:text-foreground"
                        data-agent-chat-rail-load-earlier=""
                        disabled={isLoadingEarlier}
                        size="sm"
                        tabIndex={isOpen ? 0 : -1}
                        variant="ghost"
                        onClick={onLoadEarlier}
                        onPointerDown={(event) => event.preventDefault()}
                    >
                        {isLoadingEarlier ? <Spinner className="size-3" /> : null}
                        <span>
                            {t(
                                isLoadingEarlier
                                    ? 'agentChat.rail.loadingEarlier'
                                    : 'agentChat.rail.loadEarlier',
                            )}
                        </span>
                    </Button>
                </div>
            ) : null}
        </>
    );
}
