import { Bot, MessageSquare, Settings } from 'lucide-react';

import { Tooltip } from '../../components/ui/tooltip';
import type { TranslationKey } from '../../i18n';
import { useTranslation } from '../../i18n';
import { useCommandShortcut } from '../../lib/keybindings';
import { cn } from '../../lib/utilities';
import { useCaxriQuery } from '../../queries/client';
import { useNavigationViewStore } from '../../stores/navigation/navigation-view';
import { useAgentAttentionCount } from '../agent-activity/hooks/use-agent-attention-count';
import { openBotInboxCount } from '../caxri-bot/bot-inbox';
import { useBotInboxUiStore } from '../caxri-bot/bot-inbox-store';
import { useBotInbox } from '../caxri-bot/hooks/use-bot-inbox';
import { AccountsRailItem } from './accounts-rail-item';
import {
    activateBotRailItem,
    activateChatRailItem,
    toggleSettingsNavigationView,
} from './navigation-commands';

const railButtonClassName =
    'relative flex size-9 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted transition-colors duration-(--motion-feedback) hover:bg-state-hover hover:text-foreground focus-visible:shadow-[0_0_0_2px_var(--state-focus-ring)] focus-visible:outline-none';

const railButtonActiveClassName = 'bg-elevated text-foreground hover:bg-elevated';

const BOT_RUNNING_STATE_LABELS: Record<
    'idle' | 'starting' | 'waiting' | 'working',
    TranslationKey
> = {
    starting: 'workbench.navigationRail.botState.starting',
    working: 'workbench.navigationRail.botState.working',
    waiting: 'workbench.navigationRail.botState.waiting',
    idle: 'workbench.navigationRail.botState.idle',
};

/**
 * Mounted only while the user is away from Chat so the Rail neither subscribes to the attention count nor duplicates
 * the Primary Side Bar's own attention indicators while Chat is visible.
 */
function ChatAttentionDot() {
    const attentionCount = useAgentAttentionCount();
    if (attentionCount === 0) return null;
    return (
        <span
            aria-hidden="true"
            className="navigation-rail-attention-dot absolute top-1.5 right-1.5 size-1.5 rounded-full bg-warning ring-2 ring-surface"
            data-attention-dot=""
        />
    );
}

function resolveBotRailLabel(
    isActive: boolean,
    inboxCount: number,
    runningState: keyof typeof BOT_RUNNING_STATE_LABELS | undefined,
): { key: TranslationKey; count?: number } {
    if (isActive) return { key: 'workbench.navigationRail.bot' };
    if (inboxCount > 0) {
        return {
            key:
                inboxCount === 1
                    ? 'workbench.navigationRail.botNeedsYouOne'
                    : 'workbench.navigationRail.botNeedsYouOther',
            count: inboxCount,
        };
    }
    if (runningState) return { key: BOT_RUNNING_STATE_LABELS[runningState] };
    return { key: 'workbench.navigationRail.bot' };
}

/**
 * Caxri Bot Rail entry: replaces the old status-bar Bot status and Inbox chips with a single persistent icon carrying a
 * compact Inbox count badge (when items await the user) or a subtle running-state dot while the user is in another
 * view.
 */
function BotRailItem({ isActive }: { isActive: boolean }) {
    const { t } = useTranslation();
    const botShortcut = useCommandShortcut('navigation.showBot');
    const status = useCaxriQuery('bot.status', {}, { enabled: !isActive }).data;
    const inbox = useBotInbox();
    const dismissingIds = useBotInboxUiStore((state) => state.dismissingIds);
    const inboxCount = inbox.data ? openBotInboxCount(inbox.data.items, dismissingIds) : 0;
    const runningState = status && status.state !== 'stopped' ? status.state : undefined;
    const descriptor = resolveBotRailLabel(isActive, inboxCount, runningState);
    const label =
        descriptor.count === undefined
            ? t(descriptor.key)
            : t(descriptor.key, { count: descriptor.count });
    const isShowingBadge = !isActive && inboxCount > 0;
    const isShowingDot = !isActive && inboxCount === 0 && runningState !== undefined;
    return (
        <Tooltip content={label} shortcut={botShortcut} side="right">
            <button
                aria-current={isActive ? 'page' : undefined}
                aria-label={label}
                className={cn(railButtonClassName, isActive && railButtonActiveClassName)}
                data-navigation-rail-item="bot"
                type="button"
                onClick={() => activateBotRailItem(inboxCount > 0)}
            >
                <Bot aria-hidden="true" size={18} />
                {isShowingBadge && (
                    <span
                        aria-hidden="true"
                        className="navigation-rail-bot-inbox-badge absolute top-0.5 right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-badge px-1 text-[10px] leading-none font-semibold text-badge-foreground tabular-nums ring-2 ring-surface"
                        data-bot-inbox-badge=""
                    >
                        {inboxCount > 9 ? '9+' : inboxCount}
                    </span>
                )}
                {isShowingDot && (
                    <span
                        aria-hidden="true"
                        className={cn(
                            'navigation-rail-bot-running-dot absolute top-1.5 right-1.5 size-1.5 rounded-full ring-2 ring-surface',
                            runningState === 'waiting' ? 'bg-warning' : 'bg-accent',
                        )}
                        data-bot-running-dot={runningState}
                    />
                )}
            </button>
        </Tooltip>
    );
}

/**
 * Persistent 48px icon-only left Navigation Rail pinned beneath the single 36px top chrome band (`y = 36px` to the top
 * of the 24px Status Bar). Strictly follows DESIGN.md principle 2: active state uses neutral selection elevation rather
 * than a competing `--accent` edge bar.
 */
export function NavigationRail() {
    const { t } = useTranslation();
    const activeView = useNavigationViewStore((state) => state.activeView);
    const chatShortcut = useCommandShortcut('navigation.showChat');
    const settingsShortcut = useCommandShortcut('settings.open');
    const isChatActive = activeView === 'chat';
    const isBotActive = activeView === 'bot';
    const isAccountsActive = activeView === 'accounts';
    const isSettingsActive = activeView === 'settings';

    return (
        <nav
            aria-label={t('workbench.navigationRail.ariaLabel')}
            className="navigation-rail absolute top-9 bottom-0 left-0 z-30 flex w-12 flex-col items-center border-r border-chrome-seam bg-surface px-1.5 py-2"
            data-navigation-rail=""
        >
            <div className="flex flex-col items-center gap-1">
                <Tooltip
                    content={t('workbench.navigationRail.chat')}
                    shortcut={chatShortcut}
                    side="right"
                >
                    <button
                        aria-current={isChatActive ? 'page' : undefined}
                        aria-label={t('workbench.navigationRail.chat')}
                        className={cn(
                            railButtonClassName,
                            isChatActive && railButtonActiveClassName,
                        )}
                        data-navigation-rail-item="chat"
                        type="button"
                        onClick={activateChatRailItem}
                    >
                        <MessageSquare aria-hidden="true" size={18} />
                        {!isChatActive && <ChatAttentionDot />}
                    </button>
                </Tooltip>
                <BotRailItem isActive={isBotActive} />
                <AccountsRailItem isActive={isAccountsActive} />
            </div>
            <div className="mt-auto flex flex-col items-center gap-1">
                <Tooltip
                    content={t('settings.page.heading')}
                    shortcut={settingsShortcut}
                    side="right"
                >
                    <button
                        aria-current={isSettingsActive ? 'page' : undefined}
                        aria-label={t('settings.page.heading')}
                        className={cn(
                            railButtonClassName,
                            isSettingsActive && railButtonActiveClassName,
                        )}
                        data-navigation-rail-item="settings"
                        type="button"
                        onClick={toggleSettingsNavigationView}
                    >
                        <Settings aria-hidden="true" size={18} />
                    </button>
                </Tooltip>
            </div>
        </nav>
    );
}
