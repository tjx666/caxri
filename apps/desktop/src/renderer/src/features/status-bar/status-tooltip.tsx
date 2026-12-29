import type { ReactElement, ReactNode } from 'react';
import { useRef, useState } from 'react';

import { HoverCard, HoverCardContent, HoverCardTrigger } from '../../components/ui/hover-card';
import { Tooltip } from '../../components/ui/tooltip';

/**
 * Interactive HoverCard variant that stays open while keyboard focus sits inside the popup (for example while editing
 * usage-guard thresholds), so pointer drift never dismisses an active input.
 */
function InteractiveStatusTooltip({
    children,
    content,
}: {
    children: ReactElement<Record<string, unknown>>;
    content: ReactNode;
}) {
    const [open, setOpen] = useState(false);
    const isFocusPinnedReference = useRef(false);
    const doesBaseWantOpenReference = useRef(false);

    return (
        <HoverCard
            open={open}
            onOpenChange={(nextOpen) => {
                doesBaseWantOpenReference.current = nextOpen;
                if (!nextOpen && isFocusPinnedReference.current) return;
                setOpen(nextOpen);
            }}
        >
            {/* A slightly longer close delay than the Tooltip's 80ms gives the pointer time to cross the gap. */}
            <HoverCardTrigger closeDelay={150} delay={500} render={children} />
            <HoverCardContent
                className="tooltip-popup w-auto max-w-md rounded-md border-0 px-2.5 py-1.5 text-[12px] shadow-[0_0_0_1px_var(--border),0_8px_24px_var(--shadow)]"
                collisionPadding={8}
                onBlurCapture={(event) => {
                    const nextTarget = event.relatedTarget;
                    if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget))
                        return;
                    isFocusPinnedReference.current = false;
                    if (!doesBaseWantOpenReference.current) setOpen(false);
                }}
                onFocusCapture={() => {
                    isFocusPinnedReference.current = true;
                    setOpen(true);
                }}
            >
                {content}
            </HoverCardContent>
        </HoverCard>
    );
}

/**
 * The hover surface behind every status-bar entry. A plain reading uses the shared Tooltip (which Base UI keeps
 * hoverable by default unless `disableHoverablePopup` is set); a card that carries its own interactive layout (such as
 * the Linear chip's referenced issues) switches to HoverCard for its wider width and longer close delay. The card keeps
 * the Tooltip's compact look and `.tooltip-popup` hook so the two read, and are found by E2E, as one surface.
 */
export function StatusTooltip({
    children,
    content,
    interactive = false,
}: {
    children: ReactElement<Record<string, unknown>>;
    content: ReactNode;
    interactive?: boolean;
}) {
    if (!interactive) return <Tooltip content={content}>{children}</Tooltip>;
    return <InteractiveStatusTooltip content={content}>{children}</InteractiveStatusTooltip>;
}
