import { createContext, use, useMemo, useState } from 'react';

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
