import type { KeyboardEvent } from 'react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';

import type { UserMessageSearchSnippet } from '@caxri/protocol';
import { snippetSegments } from '@caxri/protocol';

import { Skeleton } from '../../../components/ui/skeleton';
import { useTranslation } from '../../../i18n';
import { cn } from '../../../lib/utilities';
import type { AgentChatRailMark } from './agent-chat-rail-marks';
import {
    agentChatRailActiveTick,
    agentChatRailFocusStep,
    agentChatRailSampleIndices,
    agentChatRailSearchMarks,
    isAgentChatMessageRailShown,
} from './agent-chat-rail-marks';
import { AgentChatRailSearch } from './agent-chat-rail-search';
import { useAgentChatRailCapacity } from './hooks/use-agent-chat-rail-capacity';
import { useAgentChatRailPanel } from './hooks/use-agent-chat-rail-panel';

interface RailRowEntry {
    mark: AgentChatRailMark;
    snippet?: UserMessageSearchSnippet;
}

/**
 * One tick on the rail. It only draws: the list the rail opens on hover is what a pointer or the keyboard acts on.
 */
const RailTick = memo(({ isActive, width }: { isActive: boolean; width: number }) => (
    <div className="flex h-3 min-h-1.5 shrink items-center justify-end">
        <span
            className={cn('block h-0.5 rounded-full', isActive ? 'bg-foreground' : 'bg-muted/70')}
            style={{ width }}
        />
    </div>
));

/**
 * One row of the rail's list: the message's first words (or highlighted search snippet), right-aligned against a dash
 * as long as its tick.
 */
const RailRow = memo(
    ({
        id,
        isActive,
        isReady,
        isTabStop,
        position,
        preview,
        snippet,
        width,
        onFocusRow,
        onJump,
    }: {
        id: string;
        isActive: boolean;
        isReady: boolean;
        /**
         * The one row Tab reaches; arrow keys move focus among the rest.
         */
        isTabStop: boolean;
        position: number;
        preview: string;
        snippet?: UserMessageSearchSnippet;
        width: number;
        onFocusRow: (position: number) => void;
        onJump: (id: string, isKeyboard: boolean) => void;
    }) => {
        const { t } = useTranslation();
        const label = snippet?.text ?? preview;
        const segments = snippet && snippet.highlights.length > 0 ? snippetSegments(snippet) : null;
        return (
            <li className="flex shrink-0">
                <button
                    aria-current={isActive ? 'location' : undefined}
                    aria-label={
                        isReady
                            ? t('agentChat.rail.goToMessage', { preview: label })
                            : t('agentChat.rail.loadingPreview')
                    }
                    className="group/row flex h-7.5 w-full shrink-0 cursor-pointer items-center justify-end gap-2.5 rounded-md border-0 bg-transparent px-3 text-right outline-none hover:bg-[var(--selection)] focus-visible:bg-[var(--selection)]"
                    data-agent-chat-rail-row={id}
                    tabIndex={isTabStop ? 0 : -1}
                    type="button"
                    onClick={(event) => onJump(id, event.detail === 0)}
                    onFocus={() => onFocusRow(position)}
                    // A pointer jump leaves focus where it was, so the list it closes keeps no focused row behind.
                    onPointerDown={(event) => event.preventDefault()}
                >
                    {isReady ? (
                        <span
                            className={cn(
                                'min-w-0 truncate text-[13px]',
                                isActive
                                    ? 'font-medium text-foreground'
                                    : 'text-muted group-hover/row:text-foreground group-focus-visible/row:text-foreground',
                            )}
                        >
                            {segments
                                ? segments.map((segment, index) =>
                                      segment.isMatch ? (
                                          <mark
                                              className="bg-transparent font-semibold text-foreground underline decoration-accent decoration-2 underline-offset-2"
                                              key={index}
                                          >
                                              {segment.text}
                                          </mark>
                                      ) : (
                                          <span key={index}>{segment.text}</span>
                                      ),
                                  )
                                : label}
                        </span>
                    ) : (
                        <Skeleton className="h-2.5 w-32" />
                    )}
                    <span
                        aria-hidden="true"
                        className={cn(
                            'block h-0.5 shrink-0 rounded-full',
                            isActive ? 'bg-foreground' : 'bg-muted/70',
                        )}
                        style={{ width }}
                    />
                </button>
            </li>
        );
    },
);

/**
 * A column of ticks at the Chat's right edge, one per user message, modeled on LobeHub's chat minimap. Each tick is as
 * long as its message is long, so the rail sketches the conversation's shape, and the tick for the message being read
 * is dark while the rest stay faint. Resting the pointer on the rail, or Tabbing into it, opens one list of every
 * message in place of the ticks with a search bar pinned above it: each row is the message's first words (or a
 * highlighted snippet while searching) beside a dash as long as its tick, the one being read in medium weight, and
 * clicking a row (or Enter) jumps there. A conversation with one message has nowhere to jump, so the rail appears from
 * the second; a narrow Chat's transcript then widens its padding past the rail so content never runs under the ticks,
 * while a wide Chat's centering margin already clears them. The list is one Tab stop while closed: ArrowUp and
 * ArrowDown (Home, End) move among its rows, `/` focuses search, and Escape closes it. Ticks shrink together when a
 * long conversation would overflow the view, down to 6px each; past that each tick stands for a stretch of the
 * conversation, so the rail never scrolls. The list keeps every row and scrolls instead, and searching scans all loaded
 * user messages beyond the tick sample.
 */
export function AgentChatMessageRail({
    activeIndex,
    allMarks,
    earlierStatus = 'idle',
    marks,
    onJump,
    onLoadEarlier,
}: {
    activeIndex: number;
    allMarks?: readonly AgentChatRailMark[];
    earlierStatus?: 'failed' | 'idle' | 'loading';
    marks: readonly AgentChatRailMark[];
    onJump: (id: string) => void;
    onLoadEarlier?: () => void;
}) {
    const { t } = useTranslation();
    const [column, setColumn] = useState<HTMLElement | null>(null);
    const panelElement = useRef<HTMLDivElement>(null);
    const list = useRef<HTMLUListElement>(null);
    const searchInput = useRef<HTMLInputElement>(null);
    const capacity = useAgentChatRailCapacity(column);
    const indices = useMemo(
        () => agentChatRailSampleIndices(marks.length, capacity),
        [capacity, marks.length],
    );
    const panel = useAgentChatRailPanel();
    const [query, setQuery] = useState('');
    /**
     * The row keyboard focus last moved to while inside the list; outside it, Tab lands on the row being read.
     */
    const [focusedRow, setFocusedRow] = useState<number>();
    const activeQuery = panel.isOpen ? query : '';
    const trimmedQuery = activeQuery.trim();
    const searchableMarks = allMarks ?? marks;
    const searchResult = useMemo(
        () =>
            trimmedQuery === ''
                ? undefined
                : agentChatRailSearchMarks(searchableMarks, trimmedQuery),
        [searchableMarks, trimmedQuery],
    );
    const rows = useMemo<readonly RailRowEntry[]>(
        () => searchResult?.items ?? marks.map((mark) => ({ mark })),
        [marks, searchResult],
    );
    useEffect(() => {
        if (!panel.isOpen) return;
        // Open on the message being read, however far down a long list it is.
        list.current
            ?.querySelector('[aria-current="location"]')
            ?.scrollIntoView({ block: 'nearest' });
    }, [panel.isOpen]);
    useEffect(() => {
        if (trimmedQuery !== '' && list.current) list.current.scrollTop = 0;
    }, [trimmedQuery]);
    if (!isAgentChatMessageRailShown(marks)) return null;
    const activeTick = agentChatRailActiveTick(indices, activeIndex);
    const activeId = activeIndex >= 0 ? marks[activeIndex]?.id : undefined;
    const defaultTabStop = searchResult ? 0 : activeIndex === -1 ? marks.length - 1 : activeIndex;
    const tabStop =
        focusedRow !== undefined && focusedRow < rows.length ? focusedRow : defaultTabStop;
    const closeAndBlur = (): void => {
        panel.close();
        setQuery('');
        setFocusedRow(undefined);
        if (panelElement.current?.contains(document.activeElement))
            (document.activeElement as HTMLElement | null)?.blur();
    };
    const jump = (id: string, isKeyboard: boolean): void => {
        onJump(id);
        // Keyboard Enter on a row keeps the list open for repeated jumps; pointer clicks and search Enter close it.
        if (!isKeyboard) closeAndBlur();
    };
    const onListKeyDown = (event: KeyboardEvent<HTMLUListElement>): void => {
        if (event.key === '/') {
            event.preventDefault();
            searchInput.current?.focus();
            return;
        }
        if (event.key === 'Escape') {
            event.preventDefault();
            closeAndBlur();
            return;
        }
        const next = agentChatRailFocusStep(tabStop, rows.length, event.key);
        if (next === undefined) return;
        event.preventDefault();
        const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>(
            '[data-agent-chat-rail-row]',
        );
        if (next >= 0 && next < buttons.length) buttons[next].focus();
    };
    const submitSearch = (): void => {
        const targetId = searchResult
            ? searchResult.items[0]?.mark.id
            : (marks[tabStop]?.id ?? marks[0]?.id);
        if (targetId) jump(targetId, false);
    };
    return (
        <nav
            aria-label={t('agentChat.rail.label')}
            className="pointer-events-none absolute inset-y-12 right-3 z-10 flex items-center"
            data-agent-chat-message-rail=""
            ref={setColumn}
        >
            {/*
             * Not positioned, so the list below centers on the whole column rather than on the ticks. `pl-1` keeps the
             * hover zone inside the transcript's 32px rail clearance (12px inset + up to 16px tick + 4px padding), so
             * pointing at a breakout table's top-right Copy/Full Screen pill never opens the rail over it.
             */}
            <div
                className="pointer-events-auto flex max-h-full flex-col items-end pl-1"
                onPointerEnter={(event) => {
                    if (event.pointerType !== 'mouse') {
                        return;
                    }

                    if (query !== '' && !panel.isOpen) setQuery('');
                    panel.pointerEnter();
                }}
                onPointerLeave={(event) => {
                    if (event.pointerType === 'mouse') panel.pointerLeave();
                }}
            >
                <div
                    aria-hidden="true"
                    className={cn(
                        'flex max-h-full flex-col items-end transition-opacity duration-(--motion-overlay-enter) motion-reduce:transition-none',
                        panel.isOpen && 'opacity-0',
                    )}
                    data-agent-chat-rail-ticks=""
                >
                    {indices.map((index, position) => (
                        <RailTick
                            isActive={position === activeTick}
                            key={marks[index].id}
                            width={marks[index].width}
                        />
                    ))}
                </div>
                <div
                    className={cn(
                        'absolute top-1/2 right-0 flex max-h-full w-max max-w-90 min-w-60 origin-right -translate-y-1/2 flex-col overflow-hidden rounded-md bg-elevated shadow-[0_0_0_1px_var(--border),0_8px_24px_var(--shadow)] transition-[opacity,scale] duration-(--motion-overlay-enter) ease-(--motion-ease-enter) motion-reduce:transition-none',
                        panel.isOpen ? 'scale-100' : 'pointer-events-none scale-96 opacity-0',
                    )}
                    data-agent-chat-rail-list=""
                    data-state={panel.isOpen ? 'open' : 'closed'}
                    ref={panelElement}
                    onBlur={(event) => {
                        if (event.currentTarget.contains(event.relatedTarget)) return;
                        setQuery('');
                        setFocusedRow(undefined);
                        panel.setKeyboardOpen(false);
                    }}
                    onFocus={(event) => {
                        // Clicking the search field or Tabbing into a row locks the panel open until blur or close.
                        if (!(
                            event.target instanceof HTMLInputElement ||
                            event.target.matches(':focus-visible')
                        )) {
                            return;
                        }

                        if (query !== '' && !panel.isOpen) setQuery('');
                        panel.setKeyboardOpen(true);
                    }}
                >
                    <AgentChatRailSearch
                        earlierStatus={earlierStatus}
                        inputReference={searchInput}
                        isOpen={panel.isOpen}
                        matchCount={searchResult?.totalMatches}
                        query={activeQuery}
                        totalCount={searchableMarks.length}
                        onClear={() => {
                            setQuery('');
                            setFocusedRow(undefined);
                        }}
                        onClose={closeAndBlur}
                        onFocusFirstRow={() =>
                            list.current
                                ?.querySelector<HTMLButtonElement>('[data-agent-chat-rail-row]')
                                ?.focus()
                        }
                        onLoadEarlier={onLoadEarlier}
                        onQueryChange={(value) => {
                            setQuery(value);
                            setFocusedRow(undefined);
                        }}
                        onSubmit={submitSearch}
                    />
                    <ul
                        className="flex min-h-0 flex-1 [scrollbar-width:thin] flex-col overflow-y-auto p-1"
                        ref={list}
                        onKeyDown={onListKeyDown}
                    >
                        {rows.length > 0 ? (
                            rows.map(({ mark, snippet }, position) => (
                                <RailRow
                                    id={mark.id}
                                    isActive={mark.id === activeId}
                                    isReady={mark.isReady}
                                    isTabStop={position === tabStop}
                                    key={mark.id}
                                    position={position}
                                    preview={mark.preview}
                                    snippet={snippet}
                                    width={mark.width}
                                    onFocusRow={setFocusedRow}
                                    onJump={jump}
                                />
                            ))
                        ) : (
                            <li
                                className="px-3 py-4 text-center text-[12px] text-muted"
                                data-agent-chat-rail-empty=""
                            >
                                {t(
                                    onLoadEarlier
                                        ? 'agentChat.rail.noMatchesLoaded'
                                        : 'agentChat.rail.noMatches',
                                )}
                            </li>
                        )}
                    </ul>
                </div>
            </div>
        </nav>
    );
}
