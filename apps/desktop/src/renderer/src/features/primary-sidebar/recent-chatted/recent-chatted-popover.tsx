import type { CSSProperties } from 'react';
import { useMemo, useState } from 'react';

import type { ProjectRecord, SessionRecord, TerminalRecord } from '@caxri/protocol';
import { selectRecentChattedSessions } from '@caxri/protocol';
import { History } from 'lucide-react';

import { useRelativeTime } from '@/hooks/use-relative-time';

import { Button } from '../../../components/ui/button';
import { Empty, EmptyMedia, EmptyTitle } from '../../../components/ui/empty';
import { Popover, PopoverContent, PopoverTrigger } from '../../../components/ui/popover';
import { Tooltip } from '../../../components/ui/tooltip';
import { useTranslation } from '../../../i18n';
import { AgentIdentityIcon } from '../../../icons/agents/agent-identity-icon';
import { cn } from '../../../lib/utilities';
import {
    useProjects,
    useSelectedSessionId,
    useSessions,
    useTerminals,
} from '../../../stores/selectors';
import { sessionAgentTerminal } from '../../session/session-agent-terminal';
import { activateSessionRow, warmSessionSelection } from '../../session/session-commands';
import { sessionTitleForDisplay } from '../../session/session-title';
import { ProjectIcon } from '../project-icon';
import { SessionStatusIndicator } from '../session-status-indicator';

const NO_DRAG = { WebkitAppRegion: 'no-drag' } as CSSProperties;

function RecentChattedRow({
    isCurrent,
    onSelect,
    project,
    session,
    terminal,
}: {
    isCurrent: boolean;
    onSelect: (sessionId: string) => void;
    project?: ProjectRecord;
    session: SessionRecord;
    terminal?: TerminalRecord;
}) {
    const lastChatted = useRelativeTime(session.lastUserMessageAt);
    const { t } = useTranslation();
    const title = sessionTitleForDisplay(session.title, t);
    return (
        <button
            type="button"
            className={cn(
                'flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-foreground transition-colors hover:bg-list-hover-background focus-visible:bg-list-hover-background focus-visible:outline focus-visible:outline-accent',
                isCurrent && 'bg-list-active-selection-background/60',
            )}
            aria-current={isCurrent ? 'page' : undefined}
            data-recent-chatted-session={session.id}
            onPointerDown={(event) => {
                if (event.button === 0) warmSessionSelection(session.id);
            }}
            onClick={() => onSelect(session.id)}
        >
            <AgentIdentityIcon identity={terminal?.kind ?? 'shell'} size={15} />
            <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-center gap-1.5">
                    <span
                        className={cn(
                            'truncate text-[13px]',
                            isCurrent ? 'font-semibold' : 'font-medium',
                        )}
                    >
                        {title}
                    </span>
                    {isCurrent && (
                        <span className="flex-none rounded bg-accent/15 px-1.5 py-0.5 text-[10px] leading-none font-medium text-accent">
                            {t('primarySidebar.recentChatted.current')}
                        </span>
                    )}
                </span>
                <span className="mt-0.5 flex items-center gap-1 text-[11px] text-muted">
                    <ProjectIcon className="flex-none" icon={project?.icon} size={11} />
                    <span className="truncate">
                        {project?.title ?? t('session.unknownProject')}
                    </span>
                </span>
            </span>
            {lastChatted && (
                <span className="flex-none text-[11px] text-muted tabular-nums">{lastChatted}</span>
            )}
            <SessionStatusIndicator reserveSlot session={session} terminal={terminal} />
        </button>
    );
}

/**
 * Mounted only while the popover is open so the sidebar header does not subscribe to the Project, Session, and Terminal
 * stores while closed.
 */
function RecentChattedPopoverBody({ onClose }: { onClose: () => void }) {
    const { t } = useTranslation();
    const projects = useProjects();
    const sessions = useSessions();
    const terminals = useTerminals();
    const selectedSessionId = useSelectedSessionId();

    const projectById = useMemo(
        () => new Map((projects ?? []).map((project) => [project.id, project])),
        [projects],
    );
    const recentSessions = useMemo(() => selectRecentChattedSessions(sessions ?? []), [sessions]);

    const handleSelect = (sessionId: string) => {
        activateSessionRow(sessionId);
        onClose();
    };

    return (
        <>
            <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
                <span className="text-[12px] font-semibold text-foreground">
                    {t('primarySidebar.recentChatted.title')}
                </span>
                <span className="text-[11px] text-muted">
                    {t('primarySidebar.recentChatted.scope')}
                </span>
            </div>
            {recentSessions.length === 0 ? (
                <Empty className="gap-2 py-8" data-recent-chatted-empty="true">
                    <EmptyMedia>
                        <History size={20} />
                    </EmptyMedia>
                    <EmptyTitle>{t('primarySidebar.recentChatted.emptyTitle')}</EmptyTitle>
                    <p className="m-0 text-[12px] text-muted">
                        {t('primarySidebar.recentChatted.emptyDescription')}
                    </p>
                </Empty>
            ) : (
                <div
                    className="max-h-[min(380px,60vh)] overflow-y-auto p-1"
                    aria-label={t('primarySidebar.recentChatted.title')}
                    data-recent-chatted-list="true"
                >
                    {recentSessions.map((session) => (
                        <RecentChattedRow
                            key={session.id}
                            isCurrent={session.id === selectedSessionId}
                            onSelect={handleSelect}
                            project={projectById.get(session.projectId)}
                            session={session}
                            terminal={sessionAgentTerminal(session, terminals)}
                        />
                    ))}
                </div>
            )}
        </>
    );
}

/**
 * Cross-Project "Recently chatted" Session popover in the PrimarySidebar header, beside browser-style `← →` history.
 * Ordered by the Server-synced `lastUserMessageAt` timestamp so Sessions stay findable after moving across status
 * groups or Projects.
 */
export function RecentChattedPopover() {
    const [open, setOpen] = useState(false);
    const { t } = useTranslation();
    const label = t('primarySidebar.recentChatted.title');

    return (
        <div className="session-recent-chatted flex items-center" style={NO_DRAG}>
            <Popover open={open} onOpenChange={setOpen}>
                <Tooltip content={label} disabled={open}>
                    <PopoverTrigger
                        render={
                            <Button
                                className={cn(
                                    'text-muted enabled:hover:text-foreground',
                                    open && 'bg-list-active-selection-background text-foreground',
                                )}
                                size="icon"
                                variant="ghost"
                                aria-label={label}
                                data-session-recent-chatted="true"
                            />
                        }
                    >
                        <History size={14} />
                    </PopoverTrigger>
                </Tooltip>
                <PopoverContent
                    align="start"
                    aria-label={label}
                    className="flex w-80 max-w-[calc(100vw-24px)] flex-col"
                    side="bottom"
                >
                    {open && <RecentChattedPopoverBody onClose={() => setOpen(false)} />}
                </PopoverContent>
            </Popover>
        </div>
    );
}
