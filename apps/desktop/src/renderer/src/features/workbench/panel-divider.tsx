import { useEffect, useState } from 'react';

import { usePointerDragResize } from '../../hooks/use-pointer-drag-resize';
import { cn } from '../../lib/utilities';
import { PANEL_RESIZE_STEP } from '../../stores/chrome-layout';

/**
 * Applied to `document.body` for the duration of a drag; see `styles.css`. Suppresses selection and pointer events
 * globally so the gesture survives crossing an xterm surface or the Monaco editor, neither of which a Tailwind utility
 * on this component could reach.
 */
const DRAG_CLASS = 'panel-resize-active';

const dragState: { owner: symbol | null } = { owner: null };

function clearActiveDrag(owner: symbol): void {
    if (dragState.owner !== owner) return;
    dragState.owner = null;
    document.body.classList.remove(DRAG_CLASS);
    delete document.body.dataset.resizeAxis;
}

/**
 * The seam is invisible at rest (like VS Code's unset `sideBar.border`), the adjacent `bg-surface`/`bg-background` step
 * alone marks the boundary, while a 12px vertical hit band (6px horizontal track for the Panel) stays comfortable to
 * grab. Hover/focus/drag reveal a centered hairline using a foreground tint, never `--accent`: the divider is chrome,
 * not the one focus indicator (DESIGN.md "One accent focus per screen").
 */
const dividerClassName =
    'panel-divider relative touch-none ' +
    "after:content-[''] after:absolute after:bg-transparent after:pointer-events-none";

/**
 * Axis-specific geometry for the same seam: which side the hit band is thin on, and which way the revealed hairline
 * stretches. Kept as two whole strings rather than interpolated fragments so Tailwind's scanner sees every class.
 *
 * A column seam takes no width: its 12px band straddles the boundary with -6px margins on a 0px track, above both
 * neighbors, like VS Code's sash (leaving room before Primary Side Bar rows inset by 8px and the Workbench trailing tab
 * action inset by 6px). A 6px track painted as sidebar chrome made the sidebar's inner edge read 6px wider than its
 * outer one, so rows sat visibly off-center against the 8px list padding. The row seam (work surface and Panel) keeps
 * its 6px track and paints `bg-surface`, because the grid behind it is `bg-background` and would otherwise show through
 * as a light stripe.
 */
const axisClassName = {
    horizontal:
        'h-1.5 min-h-1.5 bg-surface cursor-row-resize ' +
        'after:inset-x-0 after:top-1/2 after:h-px after:-translate-y-1/2 ' +
        'hover:after:h-[3px] hover:after:bg-state-handle-hover ' +
        'data-[dragging=true]:after:h-[3px] data-[dragging=true]:after:bg-state-handle-hover ' +
        'focus-visible:outline-none focus-visible:after:h-[3px] ' +
        'focus-visible:after:bg-state-handle-focus ' +
        'focus-visible:after:shadow-[0_0_0_2px_var(--state-handle-halo)]',
    vertical:
        'z-10 -mx-1.5 w-3 min-w-3 cursor-col-resize ' +
        'after:inset-y-0 after:left-1/2 after:w-px after:-translate-x-1/2 ' +
        'hover:after:w-[3px] hover:after:bg-state-handle-hover ' +
        'data-[dragging=true]:after:w-[3px] data-[dragging=true]:after:bg-state-handle-hover ' +
        'focus-visible:outline-none focus-visible:after:w-[3px] ' +
        'focus-visible:after:bg-state-handle-focus ' +
        'focus-visible:after:shadow-[0_0_0_2px_var(--state-handle-halo)]',
} as const;

interface PanelDividerProperties {
    ariaLabel: string;
    /**
     * The last committed width (vertical seam) or height (horizontal seam); only updated on pointer up, arrow key, or
     * reset, never mid-drag.
     */
    size: number;
    min: number;
    max: number;
    defaultSize: number;
    /**
     * Custom property this divider drives directly during a drag, bypassing React state.
     */
    cssVariable:
        | '--agent-chat-portal-width'
        | '--bot-board-width'
        | '--bot-inbox-width'
        | '--panel-height'
        | '--primary-sidebar-width'
        | '--secondary-sidebar-width';
    /**
     * `1` when the panel grows as the pointer moves right/down (PrimarySidebar), `-1` when it grows as the pointer
     * moves left/up (SecondarySidebar, Panel). Also flips the Arrow key mapping so the "increase" key always matches
     * the physical drag direction for that divider.
     */
    growDirection: 1 | -1;
    /**
     * `'vertical'` for a column seam dragged along X (PrimarySidebar↔main, main↔SecondarySidebar); `'horizontal'` for a
     * row seam dragged along Y (work surface↔Panel). Also selects the Arrow key pair.
     */
    orientation: 'horizontal' | 'vertical';
    onCommit(size: number): void;
}

/**
 * A min/max-constrained drag divider shared by the PrimarySidebar↔main, main↔SecondarySidebar, and work-surface↔Panel
 * seams. Dragging writes the live size straight to a root CSS custom property (and to `aria-valuenow`) instead of React
 * state, so a pointermove never triggers a render; the size only reaches the chrome-layout store, and `localStorage`,
 * once the gesture ends.
 */
export function PanelDivider(properties: PanelDividerProperties) {
    const isHorizontal = properties.orientation === 'horizontal';
    const [owner] = useState(() => Symbol('panel-divider'));
    useEffect(() => () => clearActiveDrag(owner), [owner]);
    const dragResize = usePointerDragResize({
        value: properties.size,
        min: properties.min,
        max: properties.max,
        resolveValue: (event, start) =>
            start.startValue +
            (isHorizontal ? event.clientY - start.startY : event.clientX - start.startX) *
                properties.growDirection,
        onDragMove: (next, event) => {
            document.documentElement.style.setProperty(properties.cssVariable, `${next}px`);
            event.currentTarget.setAttribute('aria-valuenow', String(Math.round(next)));
        },
        onCommit: (next, event) => {
            if (event) {
                clearActiveDrag(owner);
                delete event.currentTarget.dataset.dragging;
            }
            properties.onCommit(next);
        },
        resolveStep: (event) => {
            const isDecrease = event.key === (isHorizontal ? 'ArrowUp' : 'ArrowLeft');
            const isIncrease = event.key === (isHorizontal ? 'ArrowDown' : 'ArrowRight');
            if (!isDecrease && !isIncrease) return;
            return PANEL_RESIZE_STEP * properties.growDirection * (isIncrease ? 1 : -1);
        },
        onReset: () => properties.onCommit(properties.defaultSize),
    });

    return (
        <div
            role="separator"
            tabIndex={0}
            className={cn(dividerClassName, axisClassName[properties.orientation])}
            /*
             * ARIA orientation describes the separator's own axis, not the axis it is dragged along: the line between
             * two columns runs vertically, and the line between two rows runs horizontally.
             */
            aria-orientation={properties.orientation}
            aria-label={properties.ariaLabel}
            aria-valuemin={properties.min}
            aria-valuemax={properties.max}
            aria-valuenow={Math.round(properties.size)}
            onPointerDown={(event) => {
                if (!dragResize.onPointerDown(event)) return;
                dragState.owner = owner;
                document.body.classList.add(DRAG_CLASS);
                document.body.dataset.resizeAxis = isHorizontal ? 'row' : 'col';
                event.currentTarget.dataset.dragging = 'true';
            }}
            onPointerMove={dragResize.onPointerMove}
            onPointerUp={dragResize.onPointerUp}
            onPointerCancel={dragResize.onPointerCancel}
            onLostPointerCapture={dragResize.onLostPointerCapture}
            onDoubleClick={() => properties.onCommit(properties.defaultSize)}
            onKeyDown={dragResize.onKeyDown}
        />
    );
}
