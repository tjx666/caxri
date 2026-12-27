import type * as ReactModule from 'react';
import type { PointerEvent } from 'react';

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react', async () => {
    const actual = await vi.importActual<typeof ReactModule>('react');
    return {
        ...actual,
        useRef: <T>(initial: T) => ({ current: initial }),
    };
});

import { usePointerDragResize } from './use-pointer-drag-resize';

function makePointerEvent(
    clientX: number,
    pointerId = 1,
    button = 0,
): PointerEvent<HTMLElement> & {
    preventDefault: ReturnType<typeof vi.fn>;
    setPointerCapture: ReturnType<typeof vi.fn>;
} {
    const preventDefault = vi.fn();
    const setPointerCapture = vi.fn();
    return {
        button,
        clientX,
        clientY: 0,
        currentTarget: { setPointerCapture } as unknown as HTMLElement,
        pointerId,
        preventDefault,
        setPointerCapture,
    } as unknown as PointerEvent<HTMLElement> & {
        preventDefault: ReturnType<typeof vi.fn>;
        setPointerCapture: ReturnType<typeof vi.fn>;
    };
}

describe('usePointerDragResize', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('prevents native drag/selection defaults on pointerdown and commits pointerup position', () => {
        const onDragMove = vi.fn();
        const onCommit = vi.fn();
        const handlers = usePointerDragResize({
            max: 480,
            min: 180,
            onCommit,
            onDragMove,
            resolveStep: () => {},
            resolveValue: (event, start) => start.startValue + (event.clientX - start.startX),
            value: 230,
        });

        const down = makePointerEvent(225);
        expect(handlers.onPointerDown(down)).toBe(true);
        expect(down.preventDefault).toHaveBeenCalledTimes(1);
        expect(down.setPointerCapture).toHaveBeenCalledWith(1);

        const secondary = makePointerEvent(240, 2);
        expect(handlers.onPointerDown(secondary)).toBe(false);
        expect(secondary.setPointerCapture).not.toHaveBeenCalled();

        handlers.onPointerMove(makePointerEvent(265));
        expect(onDragMove).toHaveBeenCalledWith(270, expect.anything());

        handlers.onPointerUp(makePointerEvent(290));
        expect(onCommit).toHaveBeenCalledWith(295, expect.anything());
    });

    it('ignores non-primary pointerdown buttons', () => {
        const onDragMove = vi.fn();
        const onCommit = vi.fn();
        const handlers = usePointerDragResize({
            max: 480,
            min: 180,
            onCommit,
            onDragMove,
            resolveStep: () => {},
            resolveValue: (event, start) => start.startValue + (event.clientX - start.startX),
            value: 230,
        });

        const rightClick = makePointerEvent(225, 1, 2);
        expect(handlers.onPointerDown(rightClick)).toBe(false);
        expect(rightClick.preventDefault).not.toHaveBeenCalled();
        expect(rightClick.setPointerCapture).not.toHaveBeenCalled();

        handlers.onPointerMove(makePointerEvent(265));
        handlers.onPointerUp(makePointerEvent(290));
        expect(onDragMove).not.toHaveBeenCalled();
        expect(onCommit).not.toHaveBeenCalled();
    });

    it('finalizes at the last moved value on pointercancel and lostpointercapture even with (0, 0) coordinates', () => {
        const onCommitCancel = vi.fn();
        const cancelHandlers = usePointerDragResize({
            max: 480,
            min: 180,
            onCommit: onCommitCancel,
            onDragMove: vi.fn(),
            resolveStep: () => {},
            resolveValue: (event, start) => start.startValue + (event.clientX - start.startX),
            value: 230,
        });

        cancelHandlers.onPointerDown(makePointerEvent(225));
        cancelHandlers.onPointerMove(makePointerEvent(255));
        // Chromium emits (0, 0) on pointercancel when capture is aborted mid-gesture.
        cancelHandlers.onPointerCancel(makePointerEvent(0));
        expect(onCommitCancel).toHaveBeenCalledWith(260, expect.anything());

        const onCommitLost = vi.fn();
        const lostHandlers = usePointerDragResize({
            max: 480,
            min: 180,
            onCommit: onCommitLost,
            onDragMove: vi.fn(),
            resolveStep: () => {},
            resolveValue: (event, start) => start.startValue + (event.clientX - start.startX),
            value: 230,
        });

        lostHandlers.onPointerDown(makePointerEvent(225));
        lostHandlers.onLostPointerCapture(makePointerEvent(0));
        expect(onCommitLost).toHaveBeenCalledWith(230, expect.anything());
    });
});
