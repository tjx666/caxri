import type { ReactNode } from 'react';
import { useId, useRef, useState } from 'react';

import { ChevronRight } from 'lucide-react';

import { DisclosureMotion } from '../../../../components/disclosure-motion';
import { FOCUS_RING_CLASS_NAME } from '../../../../components/ui/button';
import { cn } from '../../../../lib/utilities';
import { agentChatChevronMotion } from '../../transcript/agent-chat-disclosure';
import type { AgentChatStripSection as AgentChatStripSectionName } from './agent-chat-strip-folds';
import {
    toggleAgentChatStripFold,
    useIsAgentChatStripSectionCollapsed,
} from './agent-chat-strip-folds';

/**
 * One collapsible section of the composer strip (the plan, background work): a 32px header naming the section that
 * folds and unfolds the list under it, and the list itself. The header is the toggle; `actions` sit after it outside
 * the toggle, and the chevron trails them at the header's right edge so it lines up whether or not a section has
 * actions. The whole header, actions and chevron included, takes one hover background, the same one as the task rows
 * under it, so the row reads as one control rather than a highlight that stops short of its own buttons. The chevron is
 * a pointer-only target (`tabIndex={-1}`) that hands focus to the toggle, so keyboard users meet one fold control.
 * Collapsed, the header still says what matters (`summary`, `meta`), so folding never hides that work is running. Only
 * a fold the user makes animates: a section that appears with its work renders still, like every other strip row.
 */
export function AgentChatStripSection({
    actions,
    ariaLabel,
    children,
    count,
    glyph,
    hasBody = true,
    isHeaderless = false,
    label,
    liveRegion,
    meta,
    section,
    status,
    summary,
    terminalId,
}: {
    actions?: ReactNode;
    /**
     * The toggle's accessible name when the visible header says less than it should (the plan's current step).
     */
    ariaLabel?: string;
    children: ReactNode;
    /**
     * How many items the section holds, right after its label (`Background work 3`).
     */
    count?: number;
    glyph?: ReactNode;
    /**
     * `false` when nothing is listed under the header right now (Background work holding only interruptions from before
     * this window opened, whose rows show on request): the header stays, without a fold chevron that would open onto an
     * empty list. The chevron's slot is kept so the header's right edge does not move when rows arrive.
     */
    hasBody?: boolean;
    /**
     * Drops the header and shows the body unfolded whatever the stored fold, for a section whose single row already
     * says what the header would (Background work with one task). The section keeps its accessible name.
     */
    isHeaderless?: boolean;
    label: string;
    /**
     * Rendered outside `DisclosureMotion` so assistive announcements stay mounted while the section is collapsed.
     */
    liveRegion?: ReactNode;
    meta?: ReactNode;
    section: AgentChatStripSectionName;
    /**
     * Shown after the label and count whether or not the section is collapsed (`2 need you · 3 running`).
     */
    status?: ReactNode;
    /**
     * Shown after the label only while the section is collapsed.
     */
    summary?: ReactNode;
    terminalId: string;
}) {
    const isFoldCollapsed = useIsAgentChatStripSectionCollapsed(terminalId, section);
    const isCollapsed = isFoldCollapsed || !hasBody;
    const [previousFoldCollapsed, setPreviousFoldCollapsed] = useState(isFoldCollapsed);
    const [hasToggled, setToggled] = useState(false);
    // Adjusting state during render: animate folds driven externally (such as `N interrupted earlier`) as well as clicks.
    if (previousFoldCollapsed !== isFoldCollapsed) {
        setPreviousFoldCollapsed(isFoldCollapsed);
        setToggled(true);
    }
    const bodyId = useId();
    const toggleReference = useRef<HTMLButtonElement>(null);
    const toggle = (): void => {
        setToggled(true);
        toggleAgentChatStripFold(terminalId, section);
    };
    return (
        <section
            aria-label={label}
            className="border-0 border-b border-solid border-border"
            data-agent-chat-composer-strip-row=""
            data-agent-chat-strip-section={section}
        >
            {isHeaderless ? null : (
                <StripSectionHeader
                    actions={actions}
                    ariaLabel={ariaLabel}
                    bodyId={bodyId}
                    count={count}
                    glyph={glyph}
                    hasBody={hasBody}
                    isCollapsed={isCollapsed}
                    label={label}
                    meta={meta}
                    status={status}
                    summary={summary}
                    toggleReference={toggleReference}
                    onToggle={toggle}
                />
            )}
            {liveRegion}
            {isHeaderless ? (
                <div className="px-1 py-1">{children}</div>
            ) : (
                <DisclosureMotion
                    animate={hasToggled}
                    expanded={!isCollapsed}
                    id={bodyId}
                    kind={`agent-chat-strip-${section}`}
                >
                    <div className="px-1 pb-1.5">{children}</div>
                </DisclosureMotion>
            )}
        </section>
    );
}

/**
 * Sticky inside the strip's shared scroll cap, so scrolling a long list never carries its header out of view and leaves
 * rows with nothing naming them. Opaque so rows pass under it.
 */
function StripSectionHeader({
    actions,
    ariaLabel,
    bodyId,
    count,
    glyph,
    hasBody,
    isCollapsed,
    label,
    meta,
    onToggle,
    status,
    summary,
    toggleReference,
}: {
    actions?: ReactNode;
    ariaLabel?: string;
    bodyId: string;
    count?: number;
    glyph?: ReactNode;
    hasBody: boolean;
    isCollapsed: boolean;
    label: string;
    meta?: ReactNode;
    onToggle: () => void;
    status?: ReactNode;
    summary?: ReactNode;
    toggleReference: React.RefObject<HTMLButtonElement | null>;
}) {
    return (
        <div className="sticky top-0 z-10 flex h-8 items-center bg-surface px-1 text-[12px] text-muted">
            {/* Without a body the fold toggle is disabled, so the header takes no hover tint that reads as clickable. */}
            <div
                className={cn(
                    'group flex h-7 min-w-0 flex-1 items-center gap-1 rounded',
                    hasBody && 'hover:bg-list-hover-background',
                )}
            >
                <button
                    aria-controls={hasBody ? bodyId : undefined}
                    aria-expanded={hasBody ? !isCollapsed : undefined}
                    aria-label={ariaLabel}
                    className={cn(
                        'flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded border-0 bg-transparent px-2 text-left text-muted enabled:group-hover:text-foreground disabled:cursor-default',
                        FOCUS_RING_CLASS_NAME,
                    )}
                    data-agent-chat-strip-fold=""
                    disabled={!hasBody}
                    ref={toggleReference}
                    type="button"
                    onClick={onToggle}
                >
                    {glyph}
                    <span className="shrink-0 text-foreground">{label}</span>
                    {count !== undefined && <span className="shrink-0 tabular-nums">{count}</span>}
                    {status}
                    {isCollapsed && summary && (
                        <>
                            {status && (
                                <span aria-hidden="true" className="shrink-0">
                                    ·
                                </span>
                            )}
                            <span className="min-w-0 truncate">{summary}</span>
                        </>
                    )}
                    {meta !== undefined && (
                        <span className="ml-auto shrink-0 pl-1 tabular-nums">{meta}</span>
                    )}
                </button>
                {actions}
                {hasBody ? (
                    <button
                        aria-hidden="true"
                        className="flex h-full w-7 shrink-0 cursor-pointer items-center justify-center rounded border-0 bg-transparent p-0 text-muted group-hover:text-foreground"
                        tabIndex={-1}
                        type="button"
                        onClick={() => {
                            toggleReference.current?.focus();
                            onToggle();
                        }}
                    >
                        <ChevronRight
                            className={cn(
                                'size-3.5',
                                agentChatChevronMotion(!isCollapsed),
                                !isCollapsed && 'rotate-90',
                            )}
                        />
                    </button>
                ) : (
                    <span aria-hidden="true" className="w-7 shrink-0" />
                )}
            </div>
        </div>
    );
}
