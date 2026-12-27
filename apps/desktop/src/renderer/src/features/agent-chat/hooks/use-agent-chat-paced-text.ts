import { useEffect, useState } from 'react';

import { createAgentChatStreamPacer } from '@caxri/protocol';

import { useSurfaceVisibility } from '@/hooks/surface-visibility/use-surface-visibility';

/**
 * Resolves the text passed to the Markdown parser during a streaming reply. After a hidden-to-visible return, React's
 * `useDeferredValue` can still hold the stale pre-leave string for one frame; `catchUpFloorText` holds Frame 1 at or
 * ahead of the text that was already available on return.
 */
export function resolveAgentChatMessageText({
    catchUpFloorText,
    deferredText,
    isStreaming,
    pacedText,
}: {
    catchUpFloorText: string | undefined;
    deferredText: string;
    isStreaming: boolean;
    pacedText: string;
}): string {
    if (!isStreaming) return pacedText;
    if (
        catchUpFloorText !== undefined &&
        deferredText !== catchUpFloorText &&
        !(
            deferredText.length >= catchUpFloorText.length &&
            deferredText.startsWith(catchUpFloorText)
        )
    ) {
        return pacedText;
    }
    return deferredText;
}

/**
 * Pure catch-up rule for paced streaming text: a hidden-to-visible return or a completed stream snaps immediately to
 * `text` instead of replaying background output frame by frame.
 */
export function shouldSnapPacedText({
    isStreaming,
    previousVisibilityGeneration,
    visibilityGeneration,
}: {
    isStreaming: boolean;
    previousVisibilityGeneration: number;
    visibilityGeneration: number;
}): boolean {
    return !isStreaming || previousVisibilityGeneration !== visibilityGeneration;
}

/**
 * A streaming reply's text, paced onto the screen a frame at a time (see `createAgentChatStreamPacer`) so an uneven
 * stream of deltas reads as steady typing. Text present when the reply mounts or when a hidden Chat becomes visible
 * again shows at once, and the whole text shows the moment `isStreaming` turns false: a completed, failed, or
 * interrupted turn is never left mid-reveal.
 */
export function useAgentChatPacedText(text: string, isStreaming: boolean): string {
    const { visibilityGeneration } = useSurfaceVisibility();
    const [state, setState] = useState(() => ({
        pacer: createAgentChatStreamPacer(text),
        shown: text,
        visibilityGeneration,
    }));
    const shouldSnap = shouldSnapPacedText({
        isStreaming,
        previousVisibilityGeneration: state.visibilityGeneration,
        visibilityGeneration,
    });
    if (
        shouldSnap &&
        (state.shown !== text || state.visibilityGeneration !== visibilityGeneration)
    ) {
        setState({
            pacer: createAgentChatStreamPacer(text),
            shown: text,
            visibilityGeneration,
        });
    }
    const activePacer = shouldSnap ? undefined : state.pacer;
    useEffect(() => {
        if (!isStreaming || !activePacer) return;
        // Each delta restarts the loop with the longer target; the pacer carries the reveal across restarts.
        let frame = 0;
        const step = (now: number): void => {
            const next = activePacer.next(text, now);
            setState((previous) =>
                previous.pacer === activePacer ? { ...previous, shown: next } : previous,
            );
            if (next !== text) frame = requestAnimationFrame(step);
        };
        frame = requestAnimationFrame(step);
        return () => cancelAnimationFrame(frame);
    }, [activePacer, isStreaming, text]);
    return shouldSnap ? text : state.shown;
}
