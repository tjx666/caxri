import type { DragEvent, KeyboardEvent } from 'react';
import { Fragment, useRef, useState } from 'react';

import type { ProjectRecord, SessionRecord, TerminalRecord } from '@caxri/protocol';
import { ChevronDown, ChevronRight, Paintbrush } from 'lucide-react';

import { executeCommand } from '../../commands/execute';
import { CommandTooltip } from '../../components/command-tooltip';
import { DisclosureMotion } from '../../components/disclosure-motion';
import { Tooltip } from '../../components/ui/tooltip';
import { useTranslation } from '../../i18n';
import { cn } from '../../lib/utilities';
import { CreateSessionMenu, EmptyProjectSessionMenu } from '../session/create-session-menu';
import { sessionAgentTerminal } from '../session/session-agent-terminal';
import { HostConnectionRows } from '../ssh-host/host-connection-rows';
import { ProjectHeadingHostMarks } from '../ssh-host/project-heading-host-marks';
import type { DelegatedHostSummary } from './delegated/delegated-child-window';
import { delegatedHostRowProperties as delegatedHostRowProperties } from './delegated/delegated-child-window';
import type { RenderDelegatedRows } from './delegated/delegated-session-rows';
import type { ProjectSessionWindow } from './hooks/use-project-session-windows';
import type { SessionOrderController } from './hooks/use-session-order';
import { useVisibleSessionIds } from './hooks/use-visible-session-ids';
import { MemoizedActiveSessionRow } from './memoized-active-session-row';
import { focusDisclosureRow } from './primary-sidebar-focus';
import {
    primarySidebarCreateSessionRowId,
    primarySidebarRevealRowId,
    primarySidebarShowFewerRowId,
} from './primary-sidebar-tree';
import { ProjectAgentSummary } from './project-agent-summary';
import { ProjectDetailsCard } from './project-details-card';
import { describeProjectSessionCount, summarizeGroupHeadingStatuses } from './project-heading';
import { ProjectIcon } from './project-icon';
import { sessionMemberLookup } from './project-merge';
import type { ProjectDropTarget } from './project-order';
import { hasProjectDragType, sidebarRowDragGuardProperties } from './project-order';
import { ProjectRowMenu } from './project-row-menu';
import { SessionRevealRow } from './session-reveal-row';
import { sessionRowActionButton } from './session-row-actions';
import { rovingSubagentRowId } from './session-subagents';

interface ProjectGroupProperties {
    sessionOrder: SessionOrderController;
    active: boolean;
    animateProject: boolean;
    /**
     * Nested Sessions whose permission request or escalated question waits on the user.
     */
    approvalSessionIds?: ReadonlySet<string>;
    dragged: boolean;
    expanded: boolean;
    /**
     * Whether the collapsed heading hides the selected Session's row and so wears its selection fill instead
     * (`shouldHeadingHoldSelection`).
     */
    holdsSelection: boolean;
    focusRenameInput: (element: HTMLInputElement | null) => void;
    /**
     * Sessions the window currently hides; a positive count renders the reveal row.
     */
    hiddenSessionCount: number;
    /**
     * Sessions the reveal row promises to add, so its label never overstates the final step.
     */
    nextRevealCount: number;
    onBeginRename: (sessionId: string, title: string, rowId: string) => void;
    onBlurRename: () => void;
    onCancelRename: () => void;
    onCommitRename: () => void;
    onSuggestRename: (sessionId: string, title: string, rowId: string) => void;
    onDragEnd: () => void;
    onProjectDragOver: (event: DragEvent<HTMLElement>, projectId: string) => void;
    onProjectDragStart: (event: DragEvent<HTMLElement>, projectId: string) => void;
    onProjectDrop: (event: DragEvent<HTMLElement>, projectId: string) => void;
    onProjectMove: (projectId: string, title: string, delta: -1 | 1) => void;
    onRenameValueChange: (value: string) => void;
    onRevealMoreSessions: (sessionWindow: ProjectSessionWindow) => void;
    onShowFewerSessions: (sessionWindow: ProjectSessionWindow) => void;
    /**
     * Index in `visibleSessions` the `Show fewer` row precedes; absent until the window passed its default rows.
     */
    showFewerIndex?: number;
    onToggleProject: (projectId: string) => void;
    project: ProjectRecord;
    sessionWindow: ProjectSessionWindow;
    /**
     * Every Project under this heading, `project` first: more than one for a repository checked out on several
     * machines, whose Sessions all list here, each row acting on its own machine's Project.
     */
    members?: readonly ProjectRecord[];
    /**
     * Every active Session in this Project, including those outside the reveal window.
     */
    projectSessions: readonly SessionRecord[];
    projectDropTarget?: ProjectDropTarget;
    /**
     * What each host row says about its nested Sessions, keyed by host Session id.
     */
    delegatedSummaries?: ReadonlyMap<string, DelegatedHostSummary>;
    /**
     * Renders the Sessions nested under a host Session, right after the host's row.
     */
    renderDelegatedRows?: RenderDelegatedRows;
    renameError?: string;
    renameSuggestingSessionId?: string;
    renameValue: string;
    renamingRowId?: string;
    /**
     * Id of the row that currently owns the tree's single roving Tab stop.
     */
    rovingRowId?: string;
    selectedSessionId?: string;
    /**
     * Whether Chat Sessions list their subagents under them (`primarySidebar.showSubagents`).
     */
    showSubagents: boolean;
    /**
     * The Sessions the collapsed heading summarizes: this Project's own plus the nested ones its hosts hold, which fold
     * out of sight with the group even though their own Project is another.
     */
    statusSessions: readonly SessionRecord[];
    terminals: TerminalRecord[];
    /**
     * Sessions the window renders, in durable sidebar order (frozen while dragging).
     */
    visibleSessions: SessionRecord[];
    /**
     * Workbench Root Projects keyed by Session id, for Sessions working in a linked worktree; absent entries render no
     * marker. Resolved against the full Project list, which still contains the hidden worktree rows.
     */
    worktreeProjects?: Record<string, ProjectRecord>;
}

/**
 * Opens the Project row menu from the keyboard. MacOS Chromium never turns Shift+F10 into a `contextmenu` event, and
 * the native menu opens at that event's coordinates, so the keyboard path synthesizes one anchored under the heading
 * instead of at the pointer.
 */
function openHeadingContextMenu(heading: HTMLElement | null): void {
    if (!heading) return;
    const bounds = heading.getBoundingClientRect();
    heading.dispatchEvent(
        new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            button: 2,
            clientX: bounds.left + 16,
            clientY: bounds.bottom,
        }),
    );
}

function handleHeadingKeyDown(
    event: KeyboardEvent<HTMLElement>,
    heading: HTMLElement | null,
    onMove: (delta: -1 | 1) => void,
): void {
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
        event.preventDefault();
        openHeadingContextMenu(heading);
        return;
    }
    if (!event.altKey) return;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        onMove(event.key === 'ArrowUp' ? -1 : 1);
    }
}

/**
 * The line that shows where a dragged Project lands, above or below this group.
 */
function ProjectDropMarker({ edge }: { edge: ProjectDropTarget['edge'] }) {
    return (
        <div
            className={cn(
                'project-drop-marker pointer-events-none absolute right-1 left-1 z-10 h-0.5 bg-accent',
                edge === 'before' ? '-top-1' : '-bottom-1',
            )}
            data-drop-edge={edge}
        >
            <span className="absolute top-1/2 -left-0.5 size-1.5 -translate-y-1/2 rounded-full bg-accent" />
        </div>
    );
}

/**
 * The off-screen element the heading's drag uses as its drag image.
 */
function ProjectDragPreview({ project }: { project: ProjectRecord }) {
    return (
        <div
            aria-hidden="true"
            className="project-drag-preview pointer-events-none fixed -top-[1000px] left-0 flex h-7 items-center gap-2 rounded-md bg-elevated px-2 text-foreground shadow-[0_8px_24px_var(--shadow)]"
        >
            <ProjectIcon icon={project.icon} />
            <span className="max-w-48 truncate text-[13px] font-medium">{project.title}</span>
        </div>
    );
}

function useProjectGroupModel({
    approvalSessionIds,
    expanded,
    members,
    project,
    projectSessions,
    statusSessions,
    terminals,
    visibleSessions,
}: {
    approvalSessionIds?: ReadonlySet<string>;
    expanded: boolean;
    members: readonly ProjectRecord[];
    project: ProjectRecord;
    projectSessions: readonly SessionRecord[];
    statusSessions: readonly SessionRecord[];
    terminals: TerminalRecord[];
    visibleSessions: SessionRecord[];
}) {
    const { t } = useTranslation();
    const [menuOpen, setMenuOpen] = useState(false);
    const headingReference = useRef<HTMLDivElement>(null);
    const visibleSessionIds = useVisibleSessionIds(visibleSessions);
    const disclosureLabel = t(
        expanded ? 'primarySidebar.project.collapse' : 'primarySidebar.project.expand',
        { title: project.title },
    );
    /**
     * A collapsed Project hides its rows, and with them every running arc and attention ring. Summarize them on the
     * heading so an Agent waiting on the user is never folded out of sight; an expanded Project shows the rows instead.
     * The Sessions nested under this Project's hosts count here, in the group that actually hides them.
     */
    const agentSummary = expanded
        ? undefined
        : summarizeGroupHeadingStatuses(
              statusSessions,
              projectSessions,
              terminals,
              t,
              approvalSessionIds,
          );
    return {
        agentSummary,
        createSessionRowId: primarySidebarCreateSessionRowId(project.id),
        disclosureLabel,
        headingReference,
        isMerged: members.length > 1,
        memberOf: sessionMemberLookup(project, members),
        menuOpen,
        projectDisclosureId: `project-sessions-${project.id}`,
        revealRowId: primarySidebarRevealRowId(project.id),
        setMenuOpen,
        showFewerRowId: primarySidebarShowFewerRowId(project.id),
        t,
        visibleSessionIds,
    };
}

export function ProjectGroup(properties: ProjectGroupProperties) {
    const {
        sessionOrder,
        active,
        animateProject,
        approvalSessionIds,
        dragged,
        expanded,
        holdsSelection,
        focusRenameInput,
        hiddenSessionCount,
        nextRevealCount,
        onBeginRename,
        onBlurRename,
        onCancelRename,
        onCommitRename,
        onSuggestRename,
        onDragEnd,
        onProjectDragOver,
        onProjectDragStart,
        onProjectDrop,
        onProjectMove,
        onRenameValueChange,
        onRevealMoreSessions,
        onShowFewerSessions,
        showFewerIndex,
        onToggleProject,
        project,
        sessionWindow,
        members = [project],
        projectSessions,
        projectDropTarget,
        delegatedSummaries,
        renderDelegatedRows,
        renameError,
        renameSuggestingSessionId,
        renameValue,
        renamingRowId,
        rovingRowId,
        selectedSessionId,
        showSubagents,
        statusSessions,
        terminals,
        visibleSessions,
        worktreeProjects,
    } = properties;
    const {
        agentSummary,
        createSessionRowId,
        disclosureLabel,
        headingReference,
        isMerged,
        memberOf,
        menuOpen,
        projectDisclosureId,
        revealRowId,
        setMenuOpen,
        showFewerRowId,
        t,
        visibleSessionIds,
    } = useProjectGroupModel({
        approvalSessionIds,
        expanded,
        members,
        project,
        projectSessions,
        statusSessions,
        terminals,
        visibleSessions,
    });
    return (
        <section
            data-project-id={project.id}
            className={cn(
                'project-group relative mb-2',
                active && 'active',
                dragged && 'opacity-40',
            )}
        >
            {projectDropTarget && <ProjectDropMarker edge={projectDropTarget.edge} />}
            <ProjectRowMenu members={members} project={project} onOpenChange={setMenuOpen}>
                {/*
                 * The Project drag source and the row's layout. Its tree semantics live on the `.project-select`
                 * button below, which is the element that owns the roving Tab stop: `aria-level`, `aria-selected`, and
                 * `aria-expanded` have to sit on the element focus reaches, not on the box around it.
                 */}
                <div
                    ref={headingReference}
                    className={cn(
                        'project-heading group/project-heading relative flex min-h-7 items-center gap-1 rounded-md text-foreground [--project-hover-actions:2.875rem] hover:bg-state-hover hover:pr-[var(--project-hover-actions)] has-focus-visible:pr-[var(--project-hover-actions)] has-[[data-popup-open]]:pr-[var(--project-hover-actions)]',
                        holdsSelection && 'bg-elevated hover:bg-elevated',
                    )}
                    data-holds-selection={holdsSelection || undefined}
                    data-project-id={project.id}
                    draggable
                    {...sidebarRowDragGuardProperties<HTMLDivElement>({
                        interactiveChildSelector: '.project-disclosure, .project-heading-actions',
                        onDragEnd,
                        onDragStart: (event) => onProjectDragStart(event, project.id),
                    })}
                    onDragOver={(event) => {
                        if (!hasProjectDragType(event.dataTransfer.types)) return;
                        onProjectDragOver(event, project.id);
                    }}
                    onDrop={(event) => {
                        if (!hasProjectDragType(event.dataTransfer.types)) return;
                        onProjectDrop(event, project.id);
                    }}
                >
                    <Tooltip content={disclosureLabel}>
                        <button
                            className="project-disclosure grid h-7 w-4 flex-none cursor-pointer place-items-center border-0 bg-transparent p-0 text-muted hover:text-foreground"
                            aria-controls={projectDisclosureId}
                            aria-expanded={expanded}
                            aria-label={disclosureLabel}
                            tabIndex={-1}
                            onClick={(event) => {
                                onToggleProject(project.id);
                                focusDisclosureRow(event.currentTarget);
                            }}
                        >
                            {/*
                             * The disclosure cue is this chevron, never the folder glyph beside it: a Project with a
                             * custom icon keeps that icon in both states, so an open/closed icon swap tells a user who
                             * customized their Projects nothing at all. Same twistie-then-icon order the Source
                             * Control and extension trees already use.
                             */}
                            {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        </button>
                    </Tooltip>
                    <ProjectDetailsCard
                        anchor={headingReference}
                        project={project}
                        sessionCount={projectSessions.length}
                        suppressed={menuOpen}
                        trigger={
                            <button
                                className="project-select flex min-h-7 min-w-0 flex-1 cursor-pointer items-center gap-1.5 border-0 bg-transparent px-1 text-left text-inherit focus-visible:ring-1 focus-visible:ring-foreground focus-visible:outline-none"
                                role="treeitem"
                                aria-controls={projectDisclosureId}
                                aria-expanded={expanded}
                                aria-level={1}
                                aria-selected={active}
                                aria-description={t('primarySidebar.project.actionsHint')}
                                aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Shift+F10"
                                // The count moved into the detail card visually but stays in the treeitem's name so
                                // collapsed Projects remain equally informative to assistive technology.
                                aria-label={describeProjectSessionCount(
                                    project.title,
                                    projectSessions.length,
                                    agentSummary,
                                    t,
                                    holdsSelection,
                                )}
                                data-row-id={project.id}
                                tabIndex={project.id === rovingRowId ? 0 : -1}
                                onClick={() => onToggleProject(project.id)}
                                onKeyDown={(event) =>
                                    handleHeadingKeyDown(event, headingReference.current, (delta) =>
                                        onProjectMove(project.id, project.title, delta),
                                    )
                                }
                            >
                                <ProjectIcon
                                    className="flex-none"
                                    expanded={expanded}
                                    icon={project.icon}
                                />
                                <strong className="overflow-fade min-w-0 flex-1 text-[13px] font-medium [--overflow-fade-size:16px]">
                                    {project.title}
                                </strong>
                                <ProjectHeadingHostMarks isExpanded={expanded} members={members} />
                                {agentSummary && <ProjectAgentSummary summary={agentSummary} />}
                            </button>
                        }
                    />
                    {/*
                     * The hover actions float over the row's trailing edge instead of holding a slot at rest: a
                     * reserved slot for two invisible buttons cost every Project name ~60px at the side bar's usual
                     * width. The heading publishes the cluster's width (`right-1` plus two `size-5` buttons and
                     * `gap-0.5`) as `--project-hover-actions` and pads by it only while the actions show, so the name
                     * fades before them instead of painting under them, the same rule `SessionRowActions` follows. The
                     * buttons reuse the Session chip so both levels of the tree show one size of hover action.
                     * Keyboard focus reveals them through `:focus-visible`, not `:focus-within`: a pointer collapse
                     * leaves focus on the row, and `:focus-within` kept the actions shown after the pointer left.
                     */}
                    <div className="project-heading-actions absolute top-1/2 right-1 z-10 flex -translate-y-1/2 items-center gap-0.5">
                        <CommandTooltip commandId="project.customizeIcon">
                            <button
                                type="button"
                                className={`${sessionRowActionButton} pointer-events-none opacity-0 transition-opacity group-hover/project-heading:pointer-events-auto group-hover/project-heading:opacity-100 group-has-focus-visible/project-heading:pointer-events-auto group-has-focus-visible/project-heading:opacity-100`}
                                aria-label={t('primarySidebar.project.customizeIconAriaLabel', {
                                    title: project.title,
                                })}
                                tabIndex={-1}
                                onClick={() =>
                                    executeCommand('project.customizeIcon', {
                                        projectId: project.id,
                                    })
                                }
                            >
                                <Paintbrush size={12} />
                            </button>
                        </CommandTooltip>
                        <CreateSessionMenu members={members} project={project} />
                    </div>
                </div>
            </ProjectRowMenu>
            <ProjectDragPreview project={project} />
            <DisclosureMotion
                animate={animateProject}
                className="project-session-disclosure"
                expanded={expanded}
                hidden={dragged}
                id={projectDisclosureId}
                kind="project"
            >
                {() => (
                    <>
                        <HostConnectionRows members={members} />
                        <div
                            aria-label={t('primarySidebar.project.sessionsAriaLabel', {
                                title: project.title,
                            })}
                            className="session-list pb-1 pl-4"
                            role="group"
                        >
                            {visibleSessions.map((session, index) => (
                                <Fragment key={session.id}>
                                    {index === showFewerIndex && (
                                        <SessionRevealRow
                                            direction="fewer"
                                            projectTitle={project.title}
                                            roving={showFewerRowId === rovingRowId}
                                            rowId={showFewerRowId}
                                            onReveal={() => onShowFewerSessions(sessionWindow)}
                                        />
                                    )}
                                    <MemoizedActiveSessionRow
                                        sessionOrder={sessionOrder}
                                        visibleSessionIds={visibleSessionIds}
                                        focusRenameInput={focusRenameInput}
                                        onBeginRename={onBeginRename}
                                        onBlurRename={onBlurRename}
                                        onCancelRename={onCancelRename}
                                        onCommitRename={onCommitRename}
                                        onSuggestRename={onSuggestRename}
                                        onRenameValueChange={onRenameValueChange}
                                        projectTitle={memberOf(session).title}
                                        projectIcon={memberOf(session).icon}
                                        projectId={memberOf(session).id}
                                        projectRootPath={memberOf(session).rootPath}
                                        showHostMark={isMerged}
                                        {...delegatedHostRowProperties(
                                            delegatedSummaries,
                                            session.id,
                                        )}
                                        renameError={renameError}
                                        renameSuggesting={session.id === renameSuggestingSessionId}
                                        renameValue={renameValue}
                                        renaming={session.id === renamingRowId}
                                        roving={session.id === rovingRowId}
                                        selected={session.id === selectedSessionId}
                                        session={session}
                                        showSubagents={showSubagents}
                                        subagentRovingRowId={rovingSubagentRowId(
                                            rovingRowId,
                                            session.id,
                                        )}
                                        terminal={sessionAgentTerminal(session, terminals)}
                                        worktreeProject={worktreeProjects?.[session.id]}
                                    />
                                    {renderDelegatedRows?.(session, sessionOrder)}
                                </Fragment>
                            ))}
                            {hiddenSessionCount > 0 && (
                                <SessionRevealRow
                                    count={nextRevealCount}
                                    projectTitle={project.title}
                                    roving={revealRowId === rovingRowId}
                                    rowId={revealRowId}
                                    onReveal={() => onRevealMoreSessions(sessionWindow)}
                                />
                            )}
                            {visibleSessions.length === 0 && (
                                <EmptyProjectSessionMenu
                                    members={members}
                                    project={project}
                                    roving={createSessionRowId === rovingRowId}
                                    rowId={createSessionRowId}
                                />
                            )}
                        </div>
                    </>
                )}
            </DisclosureMotion>
        </section>
    );
}
