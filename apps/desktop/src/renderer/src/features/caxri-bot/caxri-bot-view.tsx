import { useEffect } from 'react';

import { SurfaceErrorBoundary } from '../../components/surface-error-boundary';
import { useTranslation } from '../../i18n';
import { cn } from '../../lib/utilities';
import { PanelDivider } from '../workbench/panel-divider';
import {
    BOT_BOARD_DEFAULT_WIDTH,
    BOT_BOARD_MAX_WIDTH,
    BOT_BOARD_MIN_WIDTH,
    setBotBoardWidth,
    useBotBoardUiStore,
} from './bot-board-store';
import { BotBoardView } from './bot-board-view';
import { useCaxriBotStore } from './bot-client';
import { BotInboxColumn } from './bot-inbox-column';
import { BotTerminal } from './bot-terminal';
import { CaxriBotHeader } from './caxri-bot-header';
import { useCaxriBot } from './hooks/use-caxri-bot';

/**
 * Top-level Caxri Bot Rail view: mounts lazily on first activation, stays mounted while Bot has an active runtime so
 * its live Terminal/Chat stream, scroll position, and column state survive switching views, and unmounts cleanly once
 * Stop Caxri Bot clears that runtime and returns to Chat. Its 36px header spans from `x = 0` across the traffic-light
 * inset, while its body clears the 48px Navigation Rail.
 */
export function CaxriBotView({
    hasNavigationRail,
    isActive,
}: {
    hasNavigationRail: boolean;
    isActive: boolean;
}) {
    const hasRuntime = useCaxriBotStore((state) => state.identity !== undefined);
    if (!isActive && !hasRuntime) return null;
    return (
        <div
            className="caxri-bot caxri-bot-view navigation-view-host absolute inset-0 z-10 flex flex-col bg-background text-foreground"
            data-navigation-view="bot"
            hidden={!isActive}
        >
            <SurfaceErrorBoundary resetKey="caxri-bot" scope="caxri-bot">
                <CaxriBotViewContent hasNavigationRail={hasNavigationRail} isActive={isActive} />
            </SurfaceErrorBoundary>
        </div>
    );
}

function CaxriBotViewContent({
    hasNavigationRail,
    isActive,
}: {
    hasNavigationRail: boolean;
    isActive: boolean;
}) {
    const { t } = useTranslation();
    const { retry, start, status } = useCaxriBot();
    const isBoardVisible = useBotBoardUiStore((state) => state.isVisible);
    const boardWidth = useBotBoardUiStore((state) => state.width);
    useEffect(() => {
        document.documentElement.style.setProperty('--bot-board-width', `${boardWidth}px`);
    }, [boardWidth]);
    return (
        <>
            <CaxriBotHeader hasNavigationRail={hasNavigationRail} />
            <div
                className={cn(
                    'relative flex min-h-0 flex-1',
                    hasNavigationRail && 'pl-(--navigation-rail-width)',
                )}
            >
                {isBoardVisible && (
                    <>
                        <aside
                            aria-label={t('caxriBot.window.sessionsLabel')}
                            className="caxri-bot-board flex w-[var(--bot-board-width,360px)] flex-none flex-col bg-surface"
                        >
                            <BotBoardView isActive={isActive} />
                        </aside>
                        {/* The same seam as the Inbox column's: drag, arrow keys, and a double-click reset. */}
                        <div className="flex flex-none">
                            <PanelDivider
                                ariaLabel={t('caxriBot.window.resizeSessions')}
                                size={boardWidth}
                                min={BOT_BOARD_MIN_WIDTH}
                                max={BOT_BOARD_MAX_WIDTH}
                                defaultSize={BOT_BOARD_DEFAULT_WIDTH}
                                cssVariable="--bot-board-width"
                                growDirection={1}
                                orientation="vertical"
                                onCommit={setBotBoardWidth}
                            />
                        </div>
                    </>
                )}
                <main className="caxri-bot-terminal relative min-h-0 min-w-0 flex-1">
                    <BotTerminal
                        isActive={isActive}
                        onRetry={retry}
                        onStart={start}
                        status={status}
                    />
                </main>
                <BotInboxColumn />
            </div>
        </>
    );
}
