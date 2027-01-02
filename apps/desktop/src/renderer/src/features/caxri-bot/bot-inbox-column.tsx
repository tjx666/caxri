import type { KeyboardEvent } from 'react';
import { useEffect } from 'react';

import { useTranslation } from '../../i18n';
import { isImeComposing } from '../../lib/ime';
import { cn } from '../../lib/utilities';
import { PanelDivider } from '../workbench/panel-divider';
import { useBotBoardUiStore } from './bot-board-store';
import {
    BOT_INBOX_DEFAULT_WIDTH,
    BOT_INBOX_MAX_WIDTH,
    BOT_INBOX_MIN_WIDTH,
    setBotInboxVisible,
    setBotInboxWidth,
    useBotInboxUiStore,
} from './bot-inbox-store';
import { BotInboxView } from './bot-inbox-view';

/**
 * Below these window widths the column overlays the Terminal as a drawer and hides its resize edge. The thresholds
 * include the 48px Navigation Rail (`1080 + 48 = 1128px` with the board open; `720 + 48 = 768px` with the board
 * collapsed). Tailwind needs each breakpoint as a literal.
 */
const INBOX_DRAWER_CLASS_NAMES = {
    withBoard: {
        edge: 'max-[1128px]:hidden',
        column: 'max-[1128px]:absolute max-[1128px]:inset-y-0 max-[1128px]:right-0 max-[1128px]:z-20 max-[1128px]:max-w-[calc(100%-48px)] max-[1128px]:border-l max-[1128px]:border-border max-[1128px]:shadow-[0_8px_24px_var(--shadow)]',
        query: '(max-width: 1128px)',
    },
    withoutBoard: {
        edge: 'max-[768px]:hidden',
        column: 'max-[768px]:absolute max-[768px]:inset-y-0 max-[768px]:right-0 max-[768px]:z-20 max-[768px]:max-w-[calc(100%-48px)] max-[768px]:border-l max-[768px]:border-border max-[768px]:shadow-[0_8px_24px_var(--shadow)]',
        query: '(max-width: 768px)',
    },
} as const;

/**
 * The resizable "Needs you" column on the right of the Caxri Bot window. When the window cannot fit it beside the
 * Terminal (see {@link INBOX_DRAWER_CLASS_NAMES}), it overlays the Terminal as a drawer instead of squeezing it.
 */
export function BotInboxColumn() {
    const { t } = useTranslation();
    const isVisible = useBotInboxUiStore((state) => state.isVisible);
    const isBoardVisible = useBotBoardUiStore((state) => state.isVisible);
    const width = useBotInboxUiStore((state) => state.width);
    useEffect(() => {
        document.documentElement.style.setProperty('--bot-inbox-width', `${width}px`);
    }, [width]);
    if (!isVisible) return null;
    const drawer = INBOX_DRAWER_CLASS_NAMES[isBoardVisible ? 'withBoard' : 'withoutBoard'];
    /**
     * As a drawer the column covers the Terminal, so Escape inside it closes it, as it closes any overlay. Beside the
     * Terminal it is a column the user arranged, and Escape leaves it alone. A key the reply box already handled (its
     * `@` picker's own Escape) is not a request to close.
     */
    const closeDrawerOnEscape = (event: KeyboardEvent<HTMLElement>): void => {
        if (event.key !== 'Escape' || event.defaultPrevented || isImeComposing(event)) return;
        if (!matchMedia(drawer.query).matches) return;
        event.preventDefault();
        setBotInboxVisible(false);
    };
    return (
        <>
            <div className={cn('flex flex-none', drawer.edge)}>
                <PanelDivider
                    ariaLabel={t('caxriBot.window.resizeNeedsYou')}
                    size={width}
                    min={BOT_INBOX_MIN_WIDTH}
                    max={BOT_INBOX_MAX_WIDTH}
                    defaultSize={BOT_INBOX_DEFAULT_WIDTH}
                    cssVariable="--bot-inbox-width"
                    growDirection={-1}
                    orientation="vertical"
                    onCommit={setBotInboxWidth}
                />
            </div>
            <aside
                aria-label={t('caxriBot.window.needsYou')}
                className={cn(
                    'caxri-bot-inbox flex w-[var(--bot-inbox-width,352px)] flex-none flex-col bg-surface',
                    drawer.column,
                )}
                onKeyDown={closeDrawerOnEscape}
            >
                <BotInboxView />
            </aside>
        </>
    );
}
