import { MessageSquare, Settings } from 'lucide-react';

import { Tooltip } from '../../components/ui/tooltip';
import { useTranslation } from '../../i18n';
import { useCommandShortcut } from '../../lib/keybindings';
import { cn } from '../../lib/utilities';
import { useNavigationViewStore } from '../../stores/navigation/navigation-view';
import { useAgentAttentionCount } from '../agent-activity/hooks/use-agent-attention-count';
import { activateChatRailItem, toggleSettingsNavigationView } from './navigation-commands';

const railButtonClassName =
    'relative flex size-9 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted transition-colors duration-(--motion-feedback) hover:bg-state-hover hover:text-foreground focus-visible:shadow-[0_0_0_2px_var(--state-focus-ring)] focus-visible:outline-none';

const railButtonActiveClassName = 'bg-elevated text-foreground hover:bg-elevated';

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
