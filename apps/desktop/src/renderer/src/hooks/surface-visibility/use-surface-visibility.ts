import type { RefObject } from 'react';
import { createContext, use, useLayoutEffect, useMemo, useState } from 'react';

export interface SurfaceVisibility {
    isVisible: boolean;
    /**
     * Increments synchronously during render every time the surface transitions from hidden to visible, so descendants
     * can snap stale text, suppress stale transitions, and catch up scrolling on the very first visible frame.
     */
    visibilityGeneration: number;
}

const DEFAULT_SURFACE_VISIBILITY: SurfaceVisibility = {
    isVisible: true,
    visibilityGeneration: 0,
};

/**
 * Defaults to visible outside a kept-alive surface (for example, Markdown previews or dialogs).
 */
export const SurfaceVisibilityContext = createContext<SurfaceVisibility>(
    DEFAULT_SURFACE_VISIBILITY,
);

export function useSurfaceVisibility(): SurfaceVisibility {
    return use(SurfaceVisibilityContext);
}

/**
 * Pure transition rule behind {@link useVisibilityGeneration}: increments only when returning from hidden to visible.
 */
export function nextVisibilityGeneration(
    previous: { wasVisible: boolean; generation: number },
    isVisible: boolean,
): { wasVisible: boolean; generation: number } {
    if (previous.wasVisible === isVisible) return previous;
    return {
        wasVisible: isVisible,
        generation: isVisible ? previous.generation + 1 : previous.generation,
    };
}

/**
 * Tracks hidden-to-visible transitions synchronously during render using React's derived-state pattern.
 */
function useVisibilityGeneration(isVisible: boolean): number {
    const [state, setState] = useState({ wasVisible: isVisible, generation: 0 });
    const next = nextVisibilityGeneration(state, isVisible);
    if (next !== state) setState(next);
    return next.generation;
}

export function useSurfaceVisibilityValue(isVisible: boolean): SurfaceVisibility {
    const visibilityGeneration = useVisibilityGeneration(isVisible);
    return useMemo(() => ({ isVisible, visibilityGeneration }), [isVisible, visibilityGeneration]);
}

export const SUPPRESS_DISCLOSURE_MOTION_ATTRIBUTE = 'data-suppress-disclosure-motion';

/**
 * Marks `element` with {@link SUPPRESS_DISCLOSURE_MOTION_ATTRIBUTE} before Frame 1 computes styles and clears it on
 * Frame 2 via two animation frames, so kept-alive disclosures snap to their current `expanded` height without starting
 * stale CSS height transitions or scheduling per-row React state commits on Frame 2.
 */
export function suppressElementDisclosureMotion(
    element: Pick<HTMLElement, 'removeAttribute' | 'setAttribute'>,
    scheduleFrame: (callback: FrameRequestCallback) => number = requestAnimationFrame,
    cancelFrame: (handle: number) => void = cancelAnimationFrame,
): () => void {
    element.setAttribute(SUPPRESS_DISCLOSURE_MOTION_ATTRIBUTE, '');
    let secondFrame: number | undefined;
    const firstFrame = scheduleFrame(() => {
        secondFrame = scheduleFrame(() => {
            secondFrame = undefined;
            element.removeAttribute(SUPPRESS_DISCLOSURE_MOTION_ATTRIBUTE);
        });
    });
    return () => {
        cancelFrame(firstFrame);
        if (secondFrame !== undefined) cancelFrame(secondFrame);
        element.removeAttribute(SUPPRESS_DISCLOSURE_MOTION_ATTRIBUTE);
    };
}

/**
 * Applies pane-level disclosure transition suppression whenever `visibilityGeneration` advances past its initial mount.
 */
export function useDisclosureMotionSuppression(
    containerReference: RefObject<HTMLElement | null>,
    visibilityGeneration: number,
): void {
    useLayoutEffect(() => {
        const element = containerReference.current;
        if (!element || visibilityGeneration === 0) return;
        return suppressElementDisclosureMotion(element);
    }, [containerReference, visibilityGeneration]);
}
