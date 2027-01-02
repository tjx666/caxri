import type { ReactNode } from 'react';

import { botAgentSchema } from '@caxri/protocol';
import { HandHelping, MessageSquareWarning, PanelLeft } from 'lucide-react';

import { Button } from '../../components/ui/button';
import { Toggle } from '../../components/ui/toggle';
import { Tooltip } from '../../components/ui/tooltip';
import { useTranslation } from '../../i18n';
import { cn } from '../../lib/utilities';
import { useIsFullScreen, useTerminal } from '../../stores/selectors';
import { AgentSurfaceToggle } from '../terminal/agent-surface-toggle';
import { canSwitchTerminalSurface } from '../terminal/terminal-surface-commands';
import { BotAgentMenu } from './bot-agent-menu';
import { setBotBoardVisible, useBotBoardUiStore } from './bot-board-store';
import { useCaxriBotStore } from './bot-client';
import { openBotHandover } from './bot-handover-store';
import { openBotInboxCount } from './bot-inbox';
import { setBotInboxVisible, useBotInboxUiStore } from './bot-inbox-store';
import { BotMoreMenu } from './bot-more-menu';
import { useBotInbox } from './hooks/use-bot-inbox';

/**
 * The Caxri Bot view's 36px top chrome band and drag region, spanning from `x = 0` so the native traffic lights sit
 * cleanly inside it while the persistent 48px Navigation Rail starts directly beneath it. In fullscreen the traffic
 * lights are gone and `AppStage` paints the brand mark over the Rail slot, so the title clears the Rail inset instead.
 * The column toggles follow the layout from left to right (Sessions, then Needs you), and the `Terminal | Chat` switch
 * follows so Caxri Bot opens as either surface with the same control and shortcut.
 */
export function CaxriBotHeader({ hasNavigationRail }: { hasNavigationRail: boolean }) {
    const { t } = useTranslation();
    const workspacePath = useCaxriBotStore((state) => state.workspacePath);
    const terminalId = useCaxriBotStore((state) => state.identity?.terminalId);
    const terminal = useTerminal(terminalId ?? '');
    const isBoardVisible = useBotBoardUiStore((state) => state.isVisible);
    const isFullScreen = useIsFullScreen();
    const agent = botAgentSchema.safeParse(terminal?.provider).data;
    const leadingPadding = isFullScreen
        ? hasNavigationRail
            ? 'pl-(--navigation-rail-inset)'
            : 'pl-3'
        : 'pl-(--traffic-light-clearance)';
    return (
        <header
            className={cn(
                'caxri-bot-header flex h-9 flex-none items-center gap-2 bg-title-bar-active-background pr-3 text-title-bar-active-foreground [-webkit-app-region:drag] window-inactive:bg-title-bar-inactive-background window-inactive:text-title-bar-inactive-foreground',
                leadingPadding,
            )}
        >
            {/*
             * Caxri Bot's folder is a generated one whose name (`caxri-bot`) read as a raw slug beside the
             * title, so the bar shows only the title and the folder's path waits in its tooltip. The title opts out of
             * the drag region when it has a tooltip: a drag region swallows the hover a tooltip needs.
             */}
            {workspacePath ? (
                <Tooltip content={workspacePath}>
                    <h1 className="caxri-bot-title m-0 flex-none text-[13px] font-semibold [-webkit-app-region:no-drag]">
                        {t('caxriBot.window.title')}
                    </h1>
                </Tooltip>
            ) : (
                <h1 className="caxri-bot-title m-0 flex-none text-[13px] font-semibold">
                    {t('caxriBot.window.title')}
                </h1>
            )}
            {agent && (
                <div className="flex-none [-webkit-app-region:no-drag]">
                    <BotAgentMenu agent={agent} />
                </div>
            )}
            <div className="ml-auto flex flex-none items-center gap-2 [-webkit-app-region:no-drag]">
                <BotColumnToggle
                    className="caxri-bot-board-toggle"
                    icon={<PanelLeft size={13} />}
                    isVisible={isBoardVisible}
                    label={t('caxriBot.window.sessionsLabel')}
                    onVisibleChange={setBotBoardVisible}
                />
                <InboxToggle />
                <Tooltip content={t('caxriBot.handover.openTooltip')}>
                    <Button
                        variant="ghost"
                        size="sm"
                        className="caxri-bot-handover text-muted"
                        onClick={() => openBotHandover()}
                    >
                        <HandHelping size={13} />
                        {t('caxriBot.handover.openEllipsis')}
                    </Button>
                </Tooltip>
                {terminal && canSwitchTerminalSurface(terminal) && (
                    <AgentSurfaceToggle terminal={terminal} />
                )}
                <BotMoreMenu />
            </div>
        </header>
    );
}

/**
 * Shows or hides one of the columns beside the Terminal. The visible label names the column and stays the accessible
 * name, `aria-pressed` carries whether it is open, and the tooltip says what a click does next.
 *
 * An open column reads as the shared Toggle's pressed fill plus a border, the same treatment as the `Terminal | Chat`
 * switch beside it: the shared Toggle paints hover and pressed alike, so without the border a hovered closed column
 * would look open.
 */
function BotColumnToggle({
    badge,
    className,
    icon,
    isVisible,
    label,
    onVisibleChange,
}: {
    badge?: ReactNode;
    className: string;
    icon: ReactNode;
    isVisible: boolean;
    label: string;
    onVisibleChange: (isVisible: boolean) => void;
}) {
    const { t } = useTranslation();
    return (
        <Tooltip
            content={t(isVisible ? 'caxriBot.window.hideColumn' : 'caxriBot.window.showColumn', {
                column: label,
            })}
        >
            <Toggle
                size="dense"
                className={cn(className, 'gap-2 text-[11px] data-pressed:border-border')}
                pressed={isVisible}
                onPressedChange={onVisibleChange}
            >
                {icon}
                {label}
                {badge}
            </Toggle>
        </Tooltip>
    );
}

/**
 * The Inbox column's toggle, counting the open items so a hidden Inbox still says that something waits. Its flagged
 * message is the Bot Inbox's own glyph: the `Inbox` tray marks the Peer Inbox's held peer messages, and the bell
 * belongs to the status bar's notification center.
 */
function InboxToggle() {
    const { t } = useTranslation();
    const isVisible = useBotInboxUiStore((state) => state.isVisible);
    const { data } = useBotInbox();
    const dismissingIds = useBotInboxUiStore((state) => state.dismissingIds);
    const count = data ? openBotInboxCount(data.items, dismissingIds) : 0;
    return (
        <BotColumnToggle
            badge={
                count > 0 && (
                    <span className="caxri-bot-inbox-count rounded-full bg-badge px-1.5 text-[10px] leading-4 text-badge-foreground tabular-nums">
                        {count}
                    </span>
                )
            }
            className="caxri-bot-inbox-toggle"
            icon={<MessageSquareWarning size={13} />}
            isVisible={isVisible}
            label={t('caxriBot.window.needsYou')}
            onVisibleChange={setBotInboxVisible}
        />
    );
}
