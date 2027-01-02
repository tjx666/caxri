import { useState } from 'react';

import type { ViewCatalogSnapshot } from '@caxri/protocol';
import { botAgentSchema, commandDefinitions } from '@caxri/protocol';
import { useCommandState } from 'cmdk';

import { executeCommand, isCommandAvailable } from '../../commands/execute';
import { ShortcutBadge } from '../../components/shortcut-badge';
import {
    Command,
    CommandEmpty,
    CommandGroup,
    CommandInput,
    CommandItem,
    CommandList,
} from '../../components/ui/command';
import { Dialog, DialogTitle, PickerDialogContent } from '../../components/ui/dialog';
import { useTranslation } from '../../i18n';
import { commandCategory, commandDescription, commandTitle } from '../../lib/command-labels';
import { useCommandShortcut } from '../../lib/keybindings';
import { useCaxriQuery } from '../../queries/client';
import { setPaletteOpen, useDialogStore } from '../../stores/dialogs';
import { useIsLocalOnlyAvailable, useIsSshHost } from '../../stores/environment';
import { useNavigationViewStore } from '../../stores/navigation/navigation-view';
import {
    useProjects,
    useSelectedSession,
    useSessions,
    useTerminal,
    useTerminals,
} from '../../stores/selectors';
import { useBotBoardUiStore } from '../caxri-bot/bot-board-store';
import { useCaxriBotStore } from '../caxri-bot/bot-client';
import { useBotInboxUiStore } from '../caxri-bot/bot-inbox-store';
import { botPaletteCommands, runBotPaletteAction } from '../caxri-bot/bot-palette';
import { revealChatWorkspace } from '../navigation-rail/navigation-commands';
import { placedPinnedSessions } from '../primary-sidebar/delegated/delegated-order';
import { topLevelProjects } from '../primary-sidebar/project-visibility';
import { activeSessionsInSidebarOrder } from '../session/session-activity-order';
import { hasDetachedAgentTerminal, hasLiveAgentTerminal } from '../session/session-agent-commands';
import {
    didSelectSession,
    selectProject,
    SESSION_PULL_REQUESTS_REFETCH_INTERVAL_MS,
} from '../session/session-commands';
import { sessionTitleForDisplay } from '../session/session-title';
import { canRestartResumeAgent } from '../terminal/agent-restart-commands';
import { didExecuteViewCatalogCommand } from '../view-containers/view-container-commands';
import { useActivePaneTab } from '../workbench/pane-actions';
import type { CommandTitleContext } from './command-palette-commands';
import {
    botPaletteWhenContext,
    dynamicCommandSearchEntry,
    getPaletteExtensionCommands,
    isCommandVisibleInPalette,
    paletteCommandTitle,
    staticCommandSearchEntry,
} from './command-palette-commands';
import type { PaletteSearchEntry } from './palette-search';
import { paletteSearchScore } from './palette-search';
import { loadRecentCommands, recordRecentCommand, visibleRecentCommands } from './recent-commands';

const NO_RECORDS: never[] = [];

/**
 * The Recently Used group, shown only for an empty query. Once the user types, results are ranked by relevance and a
 * second copy of a command above them would only repeat it.
 */
function RecentCommandsGroup({
    commands,
    titleContext,
}: {
    commands: ReadonlyArray<(typeof commandDefinitions)[number]>;
    titleContext: CommandTitleContext;
}) {
    const { t } = useTranslation();
    const search = useCommandState((state) => state.search);
    if (search.trim() !== '' || commands.length === 0) return null;
    return (
        <CommandGroup heading={t('palette.group.recent')}>
            {commands.map((command) => (
                <CommandRow
                    key={command.id}
                    command={command}
                    titleContext={titleContext}
                    valuePrefix="recent"
                />
            ))}
        </CommandGroup>
    );
}

function PaletteFooter() {
    const { t } = useTranslation();
    return (
        <div
            className="flex items-center gap-3 border-t border-border px-3 py-1.5 text-[11px] text-muted"
            data-palette-footer=""
        >
            <span className="flex items-center gap-1">
                <ShortcutBadge compact shortcut="arrowup" />
                <ShortcutBadge compact shortcut="arrowdown" /> {t('palette.footer.navigate')}
            </span>
            <span className="flex items-center gap-1">
                <ShortcutBadge compact shortcut="enter" /> {t('palette.footer.run')}
            </span>
            <span className="flex items-center gap-1">
                <ShortcutBadge compact shortcut="escape" /> {t('palette.footer.close')}
            </span>
        </div>
    );
}

const commandItemMetaClassName = 'inline-flex flex-none items-center gap-2 text-[11px] text-muted';

/**
 * Every command already carries a plain-language `description` in the shared catalog (e.g. Screencast Mode's explains
 * it overlays clicks/keystrokes without hiding anything), but nothing in the palette ever rendered it. Showing it as a
 * secondary line benefits every command, not just the ones whose title alone is ambiguous.
 */
function CommandRow({
    command,
    titleContext,
    valuePrefix = 'command',
}: {
    command: (typeof commandDefinitions)[number];
    titleContext: CommandTitleContext;
    /**
     * Cmdk tracks the highlighted row by `value`, so the Recently Used copy of a command needs a key of its own or both
     * rows would highlight together.
     */
    valuePrefix?: 'command' | 'recent';
}) {
    const { t } = useTranslation();
    const shortcut = useCommandShortcut(command.id);
    return (
        <CommandItem
            value={`${valuePrefix}:${command.id}`}
            onSelect={() => {
                setPaletteOpen(false);
                recordRecentCommand(command.id);
                executeCommand(command.id);
            }}
        >
            <span className="flex min-w-0 flex-col gap-0.5">
                <span>{paletteCommandTitle(command, titleContext, t)}</span>
                <span className="truncate text-[11px] text-muted">
                    {commandDescription(command, t)}
                </span>
            </span>
            <small className={commandItemMetaClassName}>
                {commandCategory(command.category, t)}
                {shortcut && (
                    <ShortcutBadge
                        compact
                        keyClassName="group-data-[selected=true]:bg-[var(--selection)]"
                        shortcut={shortcut}
                    />
                )}
            </small>
        </CommandItem>
    );
}

function DynamicCommandRow({
    catalog,
    command,
}: {
    catalog: ViewCatalogSnapshot;
    command: { id: string; title: string; description?: string };
}) {
    const { t } = useTranslation();
    return (
        <CommandItem
            value={`extension:${command.id}`}
            onSelect={() => {
                setPaletteOpen(false);
                didExecuteViewCatalogCommand(catalog, command.id);
            }}
        >
            <span className="flex min-w-0 flex-col gap-0.5">
                <span>{commandTitle(command, t)}</span>
                {command.description && (
                    <span className="truncate text-[11px] text-muted">{command.description}</span>
                )}
            </span>
            <small className={commandItemMetaClassName}>{t('palette.source.extension')}</small>
        </CommandItem>
    );
}

/**
 * The palette is mounted for the app's lifetime, so only its open flag is read here. Base UI's Portal renders nothing
 * while the dialog is closed, so the body's store reads and result derivations only run while it is open: the Session
 * ordering and the live/detached-agent checks below scan every Terminal, which the Workbench updates several times a
 * second while an agent runs. The Server queries were already gated on `isOpen`; this puts the local work on the same
 * footing.
 */
export function CommandPalette() {
    const isOpen = useDialogStore((state) => state.paletteOpen);
    return (
        <Dialog open={isOpen} onOpenChange={setPaletteOpen}>
            <PickerDialogContent>
                <CommandPaletteBody />
            </PickerDialogContent>
        </Dialog>
    );
}

function CommandPaletteBody() {
    const { t } = useTranslation();
    const onOpenChange = setPaletteOpen;
    const projects = useProjects() ?? NO_RECORDS;
    /**
     * Only the Projects group filters. Selecting an auto-registered worktree Project does nothing (it can never own a
     * Session) so offering it is a dead result. Session ordering and the Session subtitles below stay on the full list,
     * or a Session working in a worktree would lose its Project name.
     */
    const projectResults = topLevelProjects(projects);
    const catalog = useCaxriQuery('viewContainers.catalog', {}).data;
    /**
     * Shares the PrimarySidebar's polled snapshot, so the palette offers Open Pull Request exactly when the row shows a
     * glyph. The `staleTime` matches the sidebar's poll cadence so an open never pulls the Server's `gh` sweep forward
     * while the sidebar is mounted, yet a hidden sidebar still leaves the palette refreshing at that same rate.
     */
    const pullRequests = useCaxriQuery('session.pullRequests', undefined, {
        staleTime: SESSION_PULL_REQUESTS_REFETCH_INTERVAL_MS,
    }).data;
    const allSessions = useSessions() ?? NO_RECORDS;
    const sessions = activeSessionsInSidebarOrder(projects, allSessions);
    const selectedSession = useSelectedSession();
    const terminals = useTerminals();
    const activeView = useNavigationViewStore((state) => state.activeView);
    const botTerminalId = useCaxriBotStore((state) => state.identity?.terminalId);
    const botTerminal = useTerminal(botTerminalId ?? '');
    const isBotBoardVisible = useBotBoardUiStore((state) => state.isVisible);
    const botBoardScope = useBotBoardUiStore((state) => state.scope);
    const isBotInboxVisible = useBotInboxUiStore((state) => state.isVisible);
    const activeResource = useActivePaneTab()?.resource;
    const activeTerminal =
        activeView === 'bot'
            ? botTerminal
            : activeResource?.kind === 'terminal'
              ? terminals.find((terminal) => terminal.id === activeResource.terminalId)
              : undefined;
    const titleContext: CommandTitleContext = {
        activeTerminalRestartsAgent: canRestartResumeAgent(activeTerminal),
    };
    const isLocalOnlyAvailable = useIsLocalOnlyAvailable();
    const isSshHost = useIsSshHost();
    const isSettingsPageOpen = useDialogStore((state) => state.settingsPageOpen);
    const botAgent = botAgentSchema.safeParse(botTerminal?.provider).data;
    const botCommands =
        activeView === 'bot' && isLocalOnlyAvailable
            ? botPaletteCommands(
                  {
                      agent: botAgent,
                      boardScope: botBoardScope,
                      isBoardVisible: isBotBoardVisible,
                      isInboxVisible: isBotInboxVisible,
                  },
                  t,
              )
            : NO_RECORDS;
    /**
     * Read fresh on each open, as the Session row menu does: Caxri Bot takes and returns Sessions without a Workbench
     * record change. The cache entry is the one the Session row markers share.
     */
    const managedSessionIds = useCaxriQuery(
        'bot.managedSessions',
        {},
        { enabled: isLocalOnlyAvailable, staleTime: 0 },
    ).data?.sessionIds;
    const whenContext = {
        ...botPaletteWhenContext({
            isLocalOnlyAvailable,
            managedSessionIds,
            selectedSessionId: selectedSession?.id,
        }),
        localMachine: isLocalOnlyAvailable,
        pinnedSessions: placedPinnedSessions(projects, allSessions, selectedSession?.id).length > 0,
        settingsPageOpen: isSettingsPageOpen,
        sshHost: isSshHost,
        sessionHasLiveAgent:
            selectedSession !== undefined && hasLiveAgentTerminal(selectedSession.id, terminals),
        sessionHasDetachedAgent:
            selectedSession !== undefined &&
            hasDetachedAgentTerminal(selectedSession.id, terminals),
        sessionHasPullRequest:
            selectedSession !== undefined &&
            pullRequests?.pullRequests[selectedSession.id] !== undefined,
        /**
         * Read once as the palette opens: the active tab cannot change while the palette holds focus, and the composer
         * registers its controls before the user can reach the palette.
         */
        agentChatModels: isCommandAvailable('agentChat.changeModel'),
        agentChatPermissionModes: isCommandAvailable('agentChat.changePermissionMode'),
        agentChatPlanMode: isCommandAvailable('agentChat.togglePlanMode'),
        agentChatSideChat: isCommandAvailable('agentChat.openSideChat'),
        agentChatWaiting: isCommandAvailable('agentChat.focusWaitingRequest'),
        agentChatApproval: isCommandAvailable('agentChat.allowRequest'),
    };
    const paletteCommands = commandDefinitions.filter(
        (command) => !command.requiresArguments && isCommandVisibleInPalette(command, whenContext),
    );
    const extensionCommands = getPaletteExtensionCommands(catalog);
    /**
     * Read once per open: the body only mounts while the palette is open, and a command run from here closes it.
     */
    const [recentIds] = useState(loadRecentCommands);
    const recentCommands = visibleRecentCommands(
        recentIds,
        new Set(paletteCommands.map((command) => command.id)),
    ).flatMap((id) => paletteCommands.filter((command) => command.id === id));
    /**
     * Each row's `value` is a stable `kind:id` key: cmdk tracks the selected row by `value`, so two Sessions sharing a
     * title and Project must still differ. What the search matches lives here, keyed by that value.
     */
    const searchEntries = new Map<string, PaletteSearchEntry>([
        ...projectResults.map((project): [string, PaletteSearchEntry] => [
            `project:${project.id}`,
            { titles: [project.title], details: [project.rootPath] },
        ]),
        ...sessions.map((session): [string, PaletteSearchEntry] => {
            const project = projects.find((item) => item.id === session.projectId);
            return [
                `session:${session.id}`,
                {
                    titles: [sessionTitleForDisplay(session.title, t), session.title],
                    details: [project?.title ?? '', project?.rootPath ?? '', session.id],
                },
            ];
        }),
        ...paletteCommands.map((command): [string, PaletteSearchEntry] => [
            `command:${command.id}`,
            staticCommandSearchEntry(command, t, titleContext),
        ]),
        ...botCommands.map((command): [string, PaletteSearchEntry] => [
            `bot:${command.id}`,
            { titles: [command.title], details: [command.keywords] },
        ]),
        ...extensionCommands.map((command): [string, PaletteSearchEntry] => [
            `extension:${command.id}`,
            dynamicCommandSearchEntry(command, t),
        ]),
    ]);
    return (
        <>
            <DialogTitle className="sr-only">{t('palette.title')}</DialogTitle>
            <Command
                data-command-palette=""
                label={t('palette.title')}
                className="w-full"
                filter={(value, search) => paletteSearchScore(searchEntries.get(value), search)}
            >
                <CommandInput autoFocus placeholder={t('palette.searchPlaceholder')} />
                <CommandList>
                    <CommandEmpty>{t('palette.empty')}</CommandEmpty>
                    <RecentCommandsGroup commands={recentCommands} titleContext={titleContext} />
                    {projectResults.length > 0 && (
                        <CommandGroup heading={t('palette.group.projects')}>
                            {projectResults.map((project) => (
                                <CommandItem
                                    key={project.id}
                                    value={`project:${project.id}`}
                                    onSelect={() => {
                                        onOpenChange(false);
                                        revealChatWorkspace();
                                        selectProject(project.id);
                                    }}
                                >
                                    {/* No trailing "Project" tag: the group heading already says it on every row. */}
                                    <span>{project.title}</span>
                                </CommandItem>
                            ))}
                        </CommandGroup>
                    )}
                    {sessions.length > 0 && (
                        <CommandGroup heading={t('palette.group.sessions')}>
                            {sessions.map((session) => {
                                const project = projects.find(
                                    (item) => item.id === session.projectId,
                                );
                                return (
                                    <CommandItem
                                        key={session.id}
                                        value={`session:${session.id}`}
                                        onSelect={() => {
                                            onOpenChange(false);
                                            revealChatWorkspace();
                                            void didSelectSession(session.id);
                                        }}
                                    >
                                        <span>{sessionTitleForDisplay(session.title, t)}</span>
                                        <small className={commandItemMetaClassName}>
                                            {project?.title ?? t('palette.source.session')}
                                        </small>
                                    </CommandItem>
                                );
                            })}
                        </CommandGroup>
                    )}
                    {botCommands.length > 0 && (
                        <CommandGroup heading={t('caxriBot.palette.group.bot')}>
                            {botCommands.map((command) => (
                                <CommandItem
                                    key={command.id}
                                    value={`bot:${command.id}`}
                                    onSelect={() => {
                                        onOpenChange(false);
                                        runBotPaletteAction(command.action, botAgent);
                                    }}
                                >
                                    <span>{command.title}</span>
                                    <small className={commandItemMetaClassName}>
                                        {t('caxriBot.palette.group.bot')}
                                    </small>
                                </CommandItem>
                            ))}
                        </CommandGroup>
                    )}
                    <CommandGroup heading={t('palette.group.commands')}>
                        {paletteCommands.map((command) => (
                            <CommandRow
                                key={command.id}
                                command={command}
                                titleContext={titleContext}
                            />
                        ))}
                        {extensionCommands.map((command) => (
                            <DynamicCommandRow
                                key={command.id}
                                catalog={catalog!}
                                command={command}
                            />
                        ))}
                    </CommandGroup>
                </CommandList>
                <PaletteFooter />
            </Command>
        </>
    );
}
