import { describe, expect, it } from 'vitest';

import {
    nextVisibilityGeneration,
    SUPPRESS_DISCLOSURE_MOTION_ATTRIBUTE,
    suppressElementDisclosureMotion,
} from './use-surface-visibility';

describe('nextVisibilityGeneration', () => {
    it('increments only on hidden-to-visible transitions', () => {
        const visible = { wasVisible: true, generation: 0 };
        expect(nextVisibilityGeneration(visible, true)).toBe(visible);

        const hidden = nextVisibilityGeneration(visible, false);
        expect(hidden).toEqual({ wasVisible: false, generation: 0 });
        expect(nextVisibilityGeneration(hidden, false)).toBe(hidden);

        const returned = nextVisibilityGeneration(hidden, true);
        expect(returned).toEqual({ wasVisible: true, generation: 1 });
    });
});

describe('suppressElementDisclosureMotion', () => {
    function createFakeElement() {
        const attributes = new Map<string, string>();
        return {
            hasSuppression: () => attributes.has(SUPPRESS_DISCLOSURE_MOTION_ATTRIBUTE),
            removeAttribute: (name: string) => {
                attributes.delete(name);
            },
            setAttribute: (name: string, value: string) => {
                attributes.set(name, value);
            },
        };
    }

    it('keeps the suppression attribute through Frame 1 style calculation and clears it on Frame 2', () => {
        const element = createFakeElement();
        const queue = new Map<number, FrameRequestCallback>();
        let nextId = 1;
        const scheduleFrame = (callback: FrameRequestCallback): number => {
            const id = nextId++;
            queue.set(id, callback);
            return id;
        };
        const cancelFrame = (id: number): void => {
            queue.delete(id);
        };
        const flushFrame = (timestamp: number): void => {
            const callbacks = [...queue];
            queue.clear();
            for (const [, callback] of callbacks) callback(timestamp);
        };

        suppressElementDisclosureMotion(element, scheduleFrame, cancelFrame);
        expect(element.hasSuppression()).toBe(true);

        // First rAF runs before Frame 1's style calculation; attribute must remain set through Frame 1.
        flushFrame(16);
        expect(element.hasSuppression()).toBe(true);

        // Second rAF runs on Frame 2 and clears the attribute without any React commit.
        flushFrame(32);
        expect(element.hasSuppression()).toBe(false);
    });

    it('cancels pending frames and removes the attribute on cleanup', () => {
        const element = createFakeElement();
        const cancelled: number[] = [];
        let nextId = 10;
        const cleanup = suppressElementDisclosureMotion(
            element,
            () => nextId++,
            (id) => cancelled.push(id),
        );

        expect(element.hasSuppression()).toBe(true);
        cleanup();
        expect(cancelled).toEqual([10]);
        expect(element.hasSuppression()).toBe(false);
    });
});
