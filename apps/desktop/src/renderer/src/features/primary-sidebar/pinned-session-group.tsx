import { Fragment } from 'react';

import type { ProjectRecord, SessionRecord, TerminalRecord } from '@caxri/protocol';
import { ChevronDown, ChevronRight, Pin } from 'lucide-react';

import { DisclosureMotion } from '../../components/disclosure-motion';
import { Tooltip } from '../../components/ui/tooltip';
import { useTranslation } from '../../i18n';
import { cn } from '../../lib/utilities';
import { useWorkbenchStore } from '../../stores/workbench';
import { sessionAgentTerminal } from '../session/session-agent-terminal';
import type { DelegatedHostSummary } from './delegated/delegated-child-window';
import { delegatedHostRowProperties as delegatedHostRowProperties } from './delegated/delegated-child-window';
import type { RenderDelegatedRows } from './delegated/delegated-session-rows';
import { useHeldModifierChord } from './hooks/use-held-modifier-chord';
import type { SessionOrderController } from './hooks/use-session-order';
import { useVisibleSessionIds } from './hooks/use-visible-session-ids';
import { MemoizedActiveSessionRow } from './memoized-active-session-row';
import { pinnedShortcutCommand, pinnedShortcutHint } from './pinned-shortcut-hints';
import { focusDisclosureRow } from './primary-sidebar-focus';
import {
    PINNED_GROUP_ROW_ID,
    primarySidebarPinnedRowId,
    primarySidebarRevealRowId,
    primarySidebarShowFewerRowId,
} from './primary-sidebar-tree';
import { ProjectAgentSummary } from './project-agent-summary';
import { describePinnedHeading, summarizeGroupHeadingStatuses } from './project-heading';
import { SessionRevealRow } from './session-reveal-row';
import { rovingSubagentRowId } from './session-subagents';

const PINNED_DISCLOSURE_ID = 'pinned-sessions-group';

interface PinnedSessionGroupProperties {
    animate: boolean;
    /**
     * Nested Sessions whose permission request or escalated question waits on the user.
     */
    approvalSessionIds?: ReadonlySet<string>;
    expanded: boolean;
    focusRenameInput: (element: HTMLInputElement | null) => void;
    /**
     * Whether the collapsed heading hides the selected Session's row and so wears its selection fill instead
     * (`shouldHeadingHoldSelection`).
     */
    holdsSelection: boolean;
    /**
     * Pinned Sessions the window hides; a positive count puts the reveal row on screen.
     */
    hiddenSessionCount: number;
    nextRevealCount: number;
    onBeginRename: (sessionId: string, title: string, rowId: string) => void;
    onBlurRename: () => void;
    onCancelRename: () => void;
    onCommitRename: () => void;
    onSuggestRename: (sessionId: string, title: string, rowId: string) => void;
    onRenameValueChange: (value: string) => void;
    onRevealMoreSessions: () => void;
    onShowFewerSessions: () => void;
    /**
     * Index in `visibleSessions` the `Show fewer` row precedes; absent until the window passed its default rows.
     */
    showFewerIndex?: number;
    onToggle: () => void;
    /**
     * What each host row says about its nested Sessions, keyed by host Session id.
     */
    delegatedSummaries?: ReadonlyMap<string, DelegatedHostSummary>;
    /**
     * Renders the Sessions nested under a host Session, right after the host's row.
     */
    renderDelegatedRows?: RenderDelegatedRows;
    /**
     * Owning Project keyed by Session id. Every pinned Session needs one: the group spans Projects, so the row has to
     * say which one it came from, and the context menu's Project actions act on it.
     */
    projects: Record<string, ProjectRecord | undefined>;
    renameError?: string;
    renameSuggestingSessionId?: string;
    renameValue: string;
    renamingRowId?: string;
    /**
     * Id of the row that currently owns the tree's single roving Tab stop.
     */
    rovingRowId?: string;
    selectedSessionId?: string;
    sessionOrder: SessionOrderController;
    /**
     * Every pinned Session in Pinned order (frozen while dragging), window included, so the heading's count is the real
     * membership rather than what happens to be on screen.
     */
    sessions: SessionRecord[];
    /**
     * Whether Chat Sessions list their subagents under them (`primarySidebar.showSubagents`).
     */
    showSubagents: boolean;
    /**
     * The Sessions the collapsed heading summarizes: every pinned Session plus the nested ones its hosts hold, which
     * fold out of sight with the group even though their own Project is another.
     */
    statusSessions: readonly SessionRecord[];
    terminals: TerminalRecord[];
    /**
     * The pinned Sessions the window currently renders.
     */
    visibleSessions: SessionRecord[];
    worktreeProjects?: Record<string, ProjectRecord>;
}

/**
 * The global Pinned group, above every Project. Pinning moves a Session here and takes it out of its own Project group,
 * so the sidebar lists it once; unpinning returns it to its Project in that group's own order. Sessions nested under a
 * pinned host stay under it here, wherever their own Projects are.
 *
 * The heading is a `treeitem` at level 1 like a Project heading (it is a collapsible group the arrow keys walk) but it
 * carries no drag source and no Session count menu, because it owns nothing: its membership is a per-Session property,
 * not a list this group holds.
 */
export function PinnedSessionGroup({
    animate,
    approvalSessionIds,
    expanded,
    focusRenameInput,
    hiddenSessionCount,
    holdsSelection,
    nextRevealCount,
    onBeginRename,
    onBlurRename,
    onCancelRename,
    onCommitRename,
    onSuggestRename,
    onRenameValueChange,
    onRevealMoreSessions,
    onShowFewerSessions,
    showFewerIndex,
    onToggle,
    projects,
    delegatedSummaries,
    renderDelegatedRows,
    renameError,
    renameSuggestingSessionId,
    renameValue,
    renamingRowId,
    rovingRowId,
    selectedSessionId,
    sessionOrder,
    sessions,
    showSubagents,
    statusSessions,
    terminals,
    visibleSessions,
    worktreeProjects,
}: PinnedSessionGroupProperties) {
    const visibleSessionIds = useVisibleSessionIds(visibleSessions);
    const { t } = useTranslation();
    /**
     * Holding the Switch to Pinned Session modifier reveals each row's chord in place of its status, the way a browser
     * reveals tab numbers: the binding is otherwise invisible, and its target depends on the group's current order.
     */
    const heldChord = useHeldModifierChord();
    const keybindings = useWorkbenchStore((state) => state.bootstrap?.keybindings);
    if (sessions.length === 0) return null;
    const revealRowId = primarySidebarRevealRowId(PINNED_GROUP_ROW_ID);
    const showFewerRowId = primarySidebarShowFewerRowId(PINNED_GROUP_ROW_ID);
    const agentSummary = expanded
        ? undefined
        : summarizeGroupHeadingStatuses(statusSessions, sessions, terminals, t, approvalSessionIds);
    return (
        <section className="pinned-session-group relative mb-2" data-pinned-group="">
            <div
                className={cn(
                    'pinned-heading group/pinned-heading flex min-h-7 items-center gap-1 rounded-md text-foreground hover:bg-state-hover',
                    holdsSelection && 'bg-elevated hover:bg-elevated',
                )}
                data-holds-selection={holdsSelection || undefined}
            >
                <Tooltip
                    content={t(
                        expanded
                            ? 'primarySidebar.pinned.collapse'
                            : 'primarySidebar.pinned.expand',
                    )}
                >
                    <button
                        className="pinned-disclosure grid h-7 w-4 flex-none cursor-pointer place-items-center border-0 bg-transparent p-0 text-muted hover:text-foreground"
                        aria-controls={PINNED_DISCLOSURE_ID}
                        aria-expanded={expanded}
                        aria-label={t(
                            expanded
                                ? 'primarySidebar.pinned.collapse'
                                : 'primarySidebar.pinned.expand',
                        )}
                        tabIndex={-1}
                        onClick={(event) => {
                            onToggle();
                            focusDisclosureRow(event.currentTarget);
                        }}
                    >
                        {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    </button>
                </Tooltip>
                <button
                    className="pinned-select flex min-h-7 min-w-0 flex-1 cursor-pointer items-center gap-1.5 border-0 bg-transparent px-1 text-left text-inherit focus-visible:ring-1 focus-visible:ring-foreground focus-visible:outline-none"
                    role="treeitem"
                    aria-controls={PINNED_DISCLOSURE_ID}
                    aria-expanded={expanded}
                    aria-level={1}
                    aria-selected={false}
                    // The heading shows no digit; the group is short by construction and the rows themselves are the
                    // answer, so the membership reaches assistive technology here instead, where a collapsed group
                    // would otherwise announce nothing about what it holds. When collapsed, the decorative Agent
                    // summary is named here the same way a collapsed Project heading names its own.
                    aria-label={describePinnedHeading(
                        sessions.length,
                        agentSummary,
                        t,
                        holdsSelection,
                    )}
                    data-row-id={PINNED_GROUP_ROW_ID}
                    tabIndex={PINNED_GROUP_ROW_ID === rovingRowId ? 0 : -1}
                    onClick={onToggle}
                >
                    <Pin aria-hidden="true" className="flex-none text-muted" size={13} />
                    <strong className="overflow-fade min-w-0 flex-1 text-[13px] font-medium [--overflow-fade-size:16px]">
                        {t('primarySidebar.pinned.title')}
                    </strong>
                    {agentSummary && <ProjectAgentSummary summary={agentSummary} />}
                </button>
            </div>
            <DisclosureMotion
                animate={animate}
                className="pinned-session-disclosure"
                expanded={expanded}
                id={PINNED_DISCLOSURE_ID}
                kind="pinned"
            >
                {() => (
                    <div
                        aria-label={t('primarySidebar.pinned.listAriaLabel')}
                        className="session-list pb-1 pl-4"
                        role="group"
                    >
                        {visibleSessions.map((session, index) => {
                            const project = projects[session.id];
                            if (!project) return null;
                            const rowId = primarySidebarPinnedRowId(session.id);
                            const shortcutHint = pinnedShortcutHint(
                                keybindings,
                                pinnedShortcutCommand(
                                    sessions.findIndex(({ id }) => id === session.id),
                                    sessions.length,
                                ),
                                heldChord,
                            );
                            return (
                                <Fragment key={session.id}>
                                    {index === showFewerIndex && (
                                        <SessionRevealRow
                                            direction="fewer"
                                            roving={showFewerRowId === rovingRowId}
                                            rowId={showFewerRowId}
                                            onReveal={onShowFewerSessions}
                                        />
                                    )}
                                    <MemoizedActiveSessionRow
                                        focusRenameInput={focusRenameInput}
                                        onBeginRename={onBeginRename}
                                        onBlurRename={onBlurRename}
                                        onCancelRename={onCancelRename}
                                        onCommitRename={onCommitRename}
                                        onSuggestRename={onSuggestRename}
                                        onRenameValueChange={onRenameValueChange}
                                        projectTitle={project.title}
                                        projectIcon={project.icon}
                                        projectId={project.id}
                                        projectRootPath={project.rootPath}
                                        renameError={renameError}
                                        renameSuggesting={session.id === renameSuggestingSessionId}
                                        renameValue={renameValue}
                                        renaming={rowId === renamingRowId}
                                        roving={rowId === rovingRowId}
                                        inPinnedGroup
                                        {...delegatedHostRowProperties(
                                            delegatedSummaries,
                                            session.id,
                                        )}
                                        rowId={rowId}
                                        selected={session.id === selectedSessionId}
                                        session={session}
                                        sessionOrder={sessionOrder}
                                        shortcutHint={shortcutHint}
                                        showHostMark
                                        showProjectName
                                        showSubagents={showSubagents}
                                        subagentRovingRowId={rovingSubagentRowId(
                                            rovingRowId,
                                            session.id,
                                        )}
                                        terminal={sessionAgentTerminal(session, terminals)}
                                        visibleSessionIds={visibleSessionIds}
                                        worktreeProject={worktreeProjects?.[session.id]}
                                    />
                                    {renderDelegatedRows?.(session, sessionOrder)}
                                </Fragment>
                            );
                        })}
                        {hiddenSessionCount > 0 && (
                            // Same reveal row a Project group uses: a long Pinned list would push every Project off the screen.
                            <SessionRevealRow
                                count={nextRevealCount}
                                roving={revealRowId === rovingRowId}
                                rowId={revealRowId}
                                onReveal={onRevealMoreSessions}
                            />
                        )}
                    </div>
                )}
            </DisclosureMotion>
        </section>
    );
}
