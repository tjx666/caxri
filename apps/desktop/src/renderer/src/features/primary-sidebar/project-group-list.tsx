import { memo } from 'react';

import type { ProjectRecord, TerminalRecord } from '@caxri/protocol';

import type { DelegatedHostSummary } from './delegated/delegated-child-window';
import type { RenderDelegatedRows } from './delegated/delegated-session-rows';
import type { useProjectOrder } from './hooks/use-project-order';
import type { ProjectSessionWindow } from './hooks/use-project-session-windows';
import type { SessionOrderController } from './hooks/use-session-order';
import type { SessionRenameController } from './hooks/use-session-rename';
import { ProjectGroup } from './project-group';
import { shouldHeadingHoldSelection } from './project-heading';

const MemoizedProjectGroup = memo(ProjectGroup);

interface ProjectGroupListProperties {
    animatedProjectIds: ReadonlySet<string>;
    /**
     * Nested Sessions whose permission request or escalated question waits on the user.
     */
    approvalSessionIds?: ReadonlySet<string>;
    /**
     * What each host row says about its nested Sessions, keyed by host Session id.
     */
    delegatedSummaries: ReadonlyMap<string, DelegatedHostSummary>;
    isProjectExpanded: (projectId: string) => boolean;
    onRevealMoreSessions: (sessionWindow: ProjectSessionWindow) => void;
    onShowFewerSessions: (sessionWindow: ProjectSessionWindow) => void;
    onToggleProject: (projectId: string) => void;
    projectOrder: ReturnType<typeof useProjectOrder>;
    /**
     * One windowed Session list per Project, already in sidebar order.
     */
    projectWindows: readonly ProjectSessionWindow[];
    /**
     * Renders the Sessions nested under a host Session, right after the host's row.
     */
    renderDelegatedRows: RenderDelegatedRows;
    /**
     * Heading Project id of the group that currently owns {@link rovingRowId}.
     */
    rovingGroupId?: string;
    rovingRowId?: string;
    selectedProjectId?: string;
    selectedSessionId?: string;
    sessionOrder: SessionOrderController;
    sessionRename: SessionRenameController;
    showSubagents: boolean;
    terminals: TerminalRecord[];
    /**
     * Workbench Root Projects keyed by Session id, for Sessions working outside their own Project.
     */
    worktreeProjects: Record<string, ProjectRecord>;
}

/**
 * The Project half of the sidebar tree. Split out of `PrimarySidebar` so that component stays a wiring layer: this list
 * narrows selection, roving focus, and delegated renderers per Project so unaffected groups skip re-rendering on a
 * Session switch.
 */
export function ProjectGroupList({
    animatedProjectIds,
    approvalSessionIds,
    delegatedSummaries,
    isProjectExpanded,
    onRevealMoreSessions,
    onShowFewerSessions,
    onToggleProject,
    projectOrder,
    projectWindows,
    renderDelegatedRows,
    rovingGroupId,
    rovingRowId,
    selectedProjectId,
    selectedSessionId,
    sessionOrder,
    sessionRename,
    showSubagents,
    terminals,
    worktreeProjects,
}: ProjectGroupListProperties) {
    return projectWindows.map((sessionWindow) => {
        const {
            hiddenCount,
            members,
            nextRevealCount,
            project,
            projectSessions,
            showFewerIndex,
            statusSessions,
            visibleSessions,
        } = sessionWindow;
        const isExpanded = isProjectExpanded(project.id);
        const hasSelectedSession =
            selectedSessionId !== undefined &&
            statusSessions.some((session) => session.id === selectedSessionId);
        const hasDelegatedChildren =
            statusSessions !== projectSessions ||
            visibleSessions.some((session) => delegatedSummaries.has(session.id));
        const hasWorktreeSession = visibleSessions.some((session) =>
            Object.hasOwn(worktreeProjects, session.id),
        );
        return (
            <MemoizedProjectGroup
                key={project.id}
                active={project.id === selectedProjectId}
                animateProject={animatedProjectIds.has(project.id)}
                approvalSessionIds={approvalSessionIds}
                dragged={projectOrder.draggedProjectId === project.id}
                expanded={isExpanded}
                holdsSelection={
                    hasSelectedSession &&
                    shouldHeadingHoldSelection(isExpanded, statusSessions, selectedSessionId)
                }
                focusRenameInput={sessionRename.focusRenameInput}
                hiddenSessionCount={hiddenCount}
                members={members}
                nextRevealCount={nextRevealCount}
                onBeginRename={sessionRename.beginRename}
                onBlurRename={sessionRename.blurRename}
                onCancelRename={sessionRename.cancelRename}
                onCommitRename={sessionRename.commitRename}
                onSuggestRename={sessionRename.suggestRename}
                onDragEnd={projectOrder.endDrag}
                onProjectDragOver={projectOrder.updateDropTarget}
                onProjectDragStart={projectOrder.startDrag}
                onProjectDrop={projectOrder.drop}
                onProjectMove={projectOrder.move}
                onRenameValueChange={sessionRename.onRenameValueChange}
                onRevealMoreSessions={onRevealMoreSessions}
                onShowFewerSessions={onShowFewerSessions}
                onToggleProject={onToggleProject}
                project={project}
                sessionWindow={sessionWindow}
                projectSessions={projectSessions}
                showFewerIndex={showFewerIndex}
                projectDropTarget={
                    projectOrder.projectDropTarget?.projectId === project.id
                        ? projectOrder.projectDropTarget
                        : undefined
                }
                delegatedSummaries={hasDelegatedChildren ? delegatedSummaries : undefined}
                renderDelegatedRows={hasDelegatedChildren ? renderDelegatedRows : undefined}
                renameError={sessionRename.renameError}
                renameSuggestingSessionId={sessionRename.renameSuggestingSessionId}
                renameValue={sessionRename.renameValue}
                renamingRowId={sessionRename.renamingRowId}
                rovingRowId={rovingGroupId === project.id ? rovingRowId : undefined}
                selectedSessionId={hasSelectedSession ? selectedSessionId : undefined}
                sessionOrder={sessionOrder}
                showSubagents={showSubagents}
                statusSessions={statusSessions}
                terminals={terminals}
                visibleSessions={visibleSessions}
                worktreeProjects={hasWorktreeSession ? worktreeProjects : undefined}
            />
        );
    });
}
