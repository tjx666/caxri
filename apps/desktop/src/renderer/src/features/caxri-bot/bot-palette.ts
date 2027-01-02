import type { BotAgent } from '@caxri/protocol';
import { botAgentIds } from '@caxri/protocol';

import type { Translate } from '../../i18n';
import type { BotBoardScope } from './bot-board';
import { setBotBoardScope, setBotBoardVisible } from './bot-board-store';
import { botAgentName, switchBotAgent } from './bot-data-commands';
import { openBotClearData } from './bot-dialogs-store';
import { setBotInboxVisible } from './bot-inbox-store';

/**
 * The facts Caxri Bot's dynamic palette rows depend on, read when the Workbench Command Palette opens while Caxri Bot
 * is active. Static commands (Hand Over, Stop Caxri Bot, Settings, Terminal/Chat commands) live in the shared catalog.
 */
export interface BotPaletteContext {
    /**
     * The Agent CLI Caxri Bot's Terminal runs, once it exists.
     */
    agent: BotAgent | undefined;
    boardScope: BotBoardScope;
    isBoardVisible: boolean;
    isInboxVisible: boolean;
}

export type BotPaletteAction =
    | { kind: 'boardScope'; scope: BotBoardScope }
    | { kind: 'boardVisible'; isVisible: boolean }
    | { kind: 'clearData' }
    | { kind: 'inboxVisible'; isVisible: boolean }
    | { kind: 'switchAgent'; agent: BotAgent };

export interface BotPaletteCommand {
    /**
     * Unique within the Bot palette group; `cmdk` tracks the highlighted row by `bot:<id>`.
     */
    id: string;
    title: string;
    /**
     * Extra words the filter matches but the row does not show, such as the other names users search for.
     */
    keywords: string;
    action: BotPaletteAction;
}

/**
 * Dynamic Caxri Bot rows offered in the Workbench Command Palette while Caxri Bot is active. A row appears only when
 * its action would change state: the Agent Caxri Bot already runs is omitted, and each toggle names its target state.
 */
export function botPaletteCommands(context: BotPaletteContext, t: Translate): BotPaletteCommand[] {
    const switchAgents = botAgentIds
        .filter((agent) => agent !== context.agent)
        .map((agent): BotPaletteCommand => ({
            id: `switchAgent.${agent}`,
            title: t('caxriBot.palette.switchAgent', { agent: botAgentName(agent) }),
            keywords: t('caxriBot.palette.switchAgentKeywords'),
            action: { kind: 'switchAgent', agent },
        }));
    const sessions = t('caxriBot.window.sessionsLabel');
    const needsYou = t('caxriBot.window.needsYou');
    return [
        ...switchAgents,
        {
            id: 'clearData',
            title: t('caxriBot.palette.clearData'),
            keywords: t('caxriBot.palette.clearDataKeywords'),
            action: { kind: 'clearData' },
        },
        {
            id: 'boardVisible',
            title: t(
                context.isBoardVisible
                    ? 'caxriBot.window.hideColumn'
                    : 'caxriBot.window.showColumn',
                { column: sessions },
            ),
            keywords: t('caxriBot.palette.boardKeywords'),
            action: { kind: 'boardVisible', isVisible: !context.isBoardVisible },
        },
        {
            id: 'boardScope',
            title: t(
                context.boardScope === 'all'
                    ? 'caxriBot.palette.showBotSessions'
                    : 'caxriBot.palette.showAllSessions',
            ),
            keywords: t('caxriBot.palette.boardKeywords'),
            action: {
                kind: 'boardScope',
                scope: context.boardScope === 'all' ? 'bot' : 'all',
            },
        },
        {
            id: 'inboxVisible',
            title: t(
                context.isInboxVisible
                    ? 'caxriBot.window.hideColumn'
                    : 'caxriBot.window.showColumn',
                { column: needsYou },
            ),
            keywords: t('caxriBot.palette.inboxKeywords'),
            action: { kind: 'inboxVisible', isVisible: !context.isInboxVisible },
        },
    ];
}

/**
 * Runs one dynamic Caxri Bot palette action after the shared Command Palette closes.
 */
export function runBotPaletteAction(action: BotPaletteAction, agent: BotAgent | undefined): void {
    switch (action.kind) {
        case 'boardScope':
            setBotBoardScope(action.scope);
            setBotBoardVisible(true);
            return;
        case 'boardVisible':
            setBotBoardVisible(action.isVisible);
            return;
        case 'clearData':
            openBotClearData();
            return;
        case 'inboxVisible':
            setBotInboxVisible(action.isVisible);
            return;
        case 'switchAgent':
            void switchBotAgent(agent, action.agent);
    }
}
