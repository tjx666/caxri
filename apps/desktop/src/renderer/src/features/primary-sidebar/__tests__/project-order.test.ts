import type { DragEvent, PointerEvent } from 'react';

import { describe, expect, it, vi } from 'vitest';

import {
    adjacentProjectOrder,
    areProjectDropTargetsEqual,
    createLatestProjectOrderQueue,
    createProjectOrderIntentTracker,
    hasProjectDragType,
    isSidebarRowDragOriginBlocked,
    isSidebarRowPointerDragBlocked,
    machineProjectIndex,
    PROJECT_DRAG_TYPE,
    projectMoveBetween,
    projectOrderAfterDrop,
    projectReorderTargets,
    resolveHeldProjectOrder,
    SIDEBAR_ROW_TRAILING_DRAG_GUARD_PX,
    sidebarRowDragGuardProperties,
    sortByProjectOrder,
} from '../project-order';

describe('Project ordering', () => {
    const machines: Record<string, string | undefined> = {
        h: 'host',
        l1: undefined,
        l2: undefined,
        l3: undefined,
    };
    const merged: Record<string, string[]> = { h: ['h', 'l1'] };
    const membersOf = (id: string) => merged[id];
    const machineOf = (id: string) => machines[id];

    it('counts merged members of the same machine when a Project is dropped above a sibling', () => {
        // Server order on this Mac is [l1, l2, l3]; the sidebar shows [h, l2, l3] and l3 moves above l2.
        expect(projectReorderTargets(['h', 'l3', 'l2'], 'l3', membersOf, machineOf)).toEqual([
            { projectId: 'l3', targetIndex: 1 },
        ]);
    });

    it('reorders every machine holding a member when a merged heading moves', () => {
        expect(projectReorderTargets(['l2', 'h', 'l3'], 'h', membersOf, machineOf)).toEqual([
            { projectId: 'h', targetIndex: 0 },
            { projectId: 'l1', targetIndex: 1 },
        ]);
    });

    it("counts only the moved Project's own machine when telling that machine's Server where it went", () => {
        const machines: Record<string, string | undefined> = {
            a: undefined,
            r1: 'host',
            b: undefined,
            r2: 'host',
        };
        const machineOf = (id: string) => machines[id];
        expect(machineProjectIndex(['r1', 'a', 'r2', 'b'], 'b', machineOf)).toBe(1);
        expect(machineProjectIndex(['r1', 'a', 'r2', 'b'], 'r2', machineOf)).toBe(1);
        expect(machineProjectIndex(['a', 'b'], 'a', machineOf)).toBe(0);
    });

    it('inserts a dragged Project before or after the target without dropping ids', () => {
        expect(projectOrderAfterDrop(['a', 'b', 'c'], 'c', 'a', 'before')).toEqual(['c', 'a', 'b']);
        expect(projectOrderAfterDrop(['a', 'b', 'c'], 'a', 'b', 'after')).toEqual(['b', 'a', 'c']);
    });

    it('leaves malformed or same-target drops unchanged', () => {
        expect(projectOrderAfterDrop(['a', 'b'], 'a', 'a', 'before')).toEqual(['a', 'b']);
        expect(projectOrderAfterDrop(['a', 'b'], 'unknown', 'b', 'after')).toEqual(['a', 'b']);
    });

    it('moves a focused Project one position and stops at either boundary', () => {
        expect(adjacentProjectOrder(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c']);
        expect(adjacentProjectOrder(['a', 'b', 'c'], 'b', 1)).toEqual(['a', 'c', 'b']);
        expect(adjacentProjectOrder(['a', 'b'], 'a', -1)).toBeUndefined();
        expect(adjacentProjectOrder(['a', 'b'], 'b', 1)).toBeUndefined();
    });

    it('treats repeated dragover positions as the same target', () => {
        expect(
            areProjectDropTargetsEqual(
                { edge: 'before', projectId: 'a' },
                { edge: 'before', projectId: 'a' },
            ),
        ).toBe(true);
        expect(
            areProjectDropTargetsEqual(
                { edge: 'before', projectId: 'a' },
                { edge: 'after', projectId: 'a' },
            ),
        ).toBe(false);
        expect(areProjectDropTargetsEqual(undefined, undefined)).toBe(true);
    });

    it('recognizes only the structured Project drag payload', () => {
        expect(hasProjectDragType(['text/plain', PROJECT_DRAG_TYPE])).toBe(true);
        expect(hasProjectDragType(['text/plain'])).toBe(false);
    });

    it('coalesces queued Project permutations to the latest intent', async () => {
        const { promise: firstPending, resolve: releaseFirst } = Promise.withResolvers<void>();
        const persisted: string[][] = [];
        const queue = createLatestProjectOrderQueue(async (projectIds) => {
            persisted.push([...projectIds]);
            if (persisted.length === 1) await firstPending;
        });

        const settled = queue.enqueue(['a', 'b', 'c']);
        // Fire-and-forget: only the final queued permutation's returned promise is awaited below:
        // the queue's "latest wins" contract makes these intermediate results irrelevant.
        void queue.enqueue(['b', 'a', 'c']);
        void queue.enqueue(['b', 'c', 'a']);
        expect(persisted).toEqual([['a', 'b', 'c']]);

        releaseFirst();
        await settled;
        expect(persisted).toEqual([
            ['a', 'b', 'c'],
            ['b', 'c', 'a'],
        ]);
    });

    it('abandons queued optimistic orders when an earlier persistence attempt fails', async () => {
        const { promise: firstPending, resolve: releaseFirst } = Promise.withResolvers<void>();
        const firstProjectIds = ['b', 'c', 'a'];
        const secondProjectIds = ['c', 'b', 'a'];
        const tracker = createProjectOrderIntentTracker();
        const persisted: string[][] = [];
        const queue = createLatestProjectOrderQueue(async (projectIds) => {
            const intent = tracker.get();
            if (intent?.projectIds !== projectIds) return;
            persisted.push([...projectIds]);
            if (projectIds === firstProjectIds) await firstPending;
            tracker.settle(projectIds !== firstProjectIds);
        });

        tracker.set({
            title: 'Alpha',
            movedProjectId: 'a',
            projectIds: firstProjectIds,
        });
        const settled = queue.enqueue(firstProjectIds);
        tracker.set({
            title: 'Beta',
            movedProjectId: 'b',
            projectIds: secondProjectIds,
        });
        // Fire-and-forget: this test only asserts on the first `settled` promise and the tracker's
        // final state, not on this superseding enqueue's own returned promise.
        void queue.enqueue(secondProjectIds);

        releaseFirst();
        await settled;
        expect(persisted).toEqual([firstProjectIds]);
        expect(tracker.get()).toBeUndefined();
    });

    it('retains an acknowledged keyboard order until the matching snapshot arrives', () => {
        const tracker = createProjectOrderIntentTracker();
        const firstIntent = {
            title: 'Alpha',
            movedProjectId: 'a',
            projectIds: ['b', 'a', 'c'],
        };

        tracker.set(firstIntent);
        tracker.settle(true);

        const secondOrder = adjacentProjectOrder(
            tracker.get()?.projectIds ?? ['a', 'b', 'c'],
            'a',
            1,
        );
        expect(secondOrder).toEqual(['b', 'c', 'a']);

        const secondIntent = { ...firstIntent, projectIds: secondOrder! };
        tracker.set(secondIntent);
        expect(tracker.reconcile(firstIntent.projectIds)).toBeUndefined();
        expect(tracker.get()).toBe(secondIntent);
        expect(tracker.reconcile(secondIntent.projectIds)).toBe(secondIntent);
        expect(tracker.get()).toBeUndefined();
    });

    it('abandons an intent rejected by persistence or invalidated by membership changes', () => {
        const tracker = createProjectOrderIntentTracker();
        const rejected = {
            title: 'Alpha',
            movedProjectId: 'a',
            projectIds: ['b', 'a'],
        };
        tracker.set(rejected);
        tracker.settle(false);
        expect(tracker.get()).toBeUndefined();

        tracker.set(rejected);
        expect(tracker.reconcile(['a', 'b', 'c'])).toBeUndefined();
        expect(tracker.get()).toBeUndefined();
    });
});

describe('held project order', () => {
    it('keeps the displayed order while held and applies the latest when released', () => {
        expect(resolveHeldProjectOrder(['a', 'b', 'c'], ['b', 'a', 'c'], true)).toEqual([
            'a',
            'b',
            'c',
        ]);
        expect(resolveHeldProjectOrder(['a', 'b', 'c'], ['b', 'a', 'c'], false)).toEqual([
            'b',
            'a',
            'c',
        ]);
    });

    it('applies a membership change even while held', () => {
        expect(resolveHeldProjectOrder(['a', 'b'], ['a', 'b', 'c'], true)).toEqual(['a', 'b', 'c']);
        expect(resolveHeldProjectOrder(['a', 'b'], ['a', 'c'], true)).toEqual(['a', 'c']);
    });

    it('sorts items by order and keeps unknown ids last', () => {
        const items = [{ id: 'x' }, { id: 'b' }, { id: 'a' }];
        expect(
            sortByProjectOrder(items, ['a', 'b'], (item) => item.id).map((index) => index.id),
        ).toEqual(['a', 'b', 'x']);
    });

    it('names the Project that moved', () => {
        expect(projectMoveBetween(['a', 'b', 'c'], ['c', 'a', 'b'])).toEqual({
            movedProjectId: 'c',
            position: 1,
            total: 3,
        });
        expect(projectMoveBetween(['a', 'b'], ['a', 'b'])).toBeUndefined();
    });
});

describe('sidebar row drag origin guard', () => {
    it('blocks presses inside the trailing action band and allows the row body', () => {
        expect(
            isSidebarRowDragOriginBlocked({
                clientX: 280 - SIDEBAR_ROW_TRAILING_DRAG_GUARD_PX + 0.1,
                rowRight: 280,
                rowWidth: 272,
            }),
        ).toBe(true);
        expect(
            isSidebarRowDragOriginBlocked({
                clientX: 280 - SIDEBAR_ROW_TRAILING_DRAG_GUARD_PX,
                rowRight: 280,
                rowWidth: 272,
            }),
        ).toBe(false);
        // At the minimum 180px sidebar width (164px row), the row body remains draggable.
        expect(
            isSidebarRowDragOriginBlocked({
                clientX: 100,
                rowRight: 172,
                rowWidth: 164,
            }),
        ).toBe(false);
    });

    it('blocks presses on excluded interactive children regardless of horizontal position', () => {
        expect(
            isSidebarRowDragOriginBlocked({
                clientX: 16,
                isInteractiveChild: true,
                rowRight: 280,
                rowWidth: 272,
            }),
        ).toBe(true);
    });

    it('keeps abnormally narrow rows draggable', () => {
        expect(
            isSidebarRowDragOriginBlocked({
                clientX: 30,
                rowRight: SIDEBAR_ROW_TRAILING_DRAG_GUARD_PX,
                rowWidth: SIDEBAR_ROW_TRAILING_DRAG_GUARD_PX,
            }),
        ).toBe(false);
    });

    it('filters DOM pointer events by primary button and closest excluded child', () => {
        class FakeElement {
            constructor(private readonly isExcluded: boolean) {}

            closest(): Element | null {
                return this.isExcluded ? ({} as Element) : null;
            }
        }
        vi.stubGlobal('Element', FakeElement);
        try {
            const makeRow = (isExcludedChild: boolean) => ({
                getBoundingClientRect: () => ({ right: 280, width: 272 }) as DOMRect,
                target: new FakeElement(isExcludedChild) as unknown as EventTarget,
            });
            const excluded = makeRow(true);
            expect(
                isSidebarRowPointerDragBlocked(
                    {
                        button: 0,
                        clientX: 20,
                        currentTarget: excluded,
                        target: excluded.target,
                    },
                    '.project-disclosure, .project-heading-actions',
                ),
            ).toBe(true);

            const body = makeRow(false);
            expect(
                isSidebarRowPointerDragBlocked(
                    {
                        button: 2,
                        clientX: 275,
                        currentTarget: body,
                        target: body.target,
                    },
                    '.project-disclosure, .project-heading-actions',
                ),
            ).toBe(false);
            expect(
                isSidebarRowPointerDragBlocked({
                    button: 0,
                    clientX: 275,
                    currentTarget: body,
                    target: body.target,
                }),
            ).toBe(true);
            expect(
                isSidebarRowPointerDragBlocked({
                    button: 0,
                    clientX: 200,
                    currentTarget: body,
                    target: body.target,
                }),
            ).toBe(false);

            const onDragStart = vi.fn();
            const onDragEnd = vi.fn();
            const handlers = sidebarRowDragGuardProperties<HTMLElement>({
                interactiveChildSelector: '.project-disclosure, .project-heading-actions',
                onDragEnd,
                onDragStart,
            });
            const pointerEvent = (clientX: number, target: EventTarget) =>
                ({
                    button: 0,
                    clientX,
                    currentTarget: body,
                    target,
                }) as unknown as PointerEvent<HTMLElement>;
            const dragEvent = () => {
                const preventDefault = vi.fn();
                return {
                    event: {
                        currentTarget: body,
                        preventDefault,
                    } as unknown as DragEvent<HTMLElement>,
                    preventDefault,
                };
            };

            // Blocked pointerdown prevents dragstart and consumes the block once.
            handlers.onPointerDown(pointerEvent(275, body.target));
            const blockedDrag = dragEvent();
            handlers.onDragStart(blockedDrag.event);
            expect(blockedDrag.preventDefault).toHaveBeenCalledTimes(1);
            expect(onDragStart).not.toHaveBeenCalled();

            // Allowed pointerdown invokes onDragStart without preventing default.
            handlers.onPointerDown(pointerEvent(200, body.target));
            const allowedDrag = dragEvent();
            handlers.onDragStart(allowedDrag.event);
            expect(allowedDrag.preventDefault).not.toHaveBeenCalled();
            expect(onDragStart).toHaveBeenCalledTimes(1);

            // pointerup, pointercancel, and dragend clear pending blocked state.
            handlers.onPointerDown(pointerEvent(275, body.target));
            handlers.onPointerUp(pointerEvent(275, body.target));
            const afterUpDrag = dragEvent();
            handlers.onDragStart(afterUpDrag.event);
            expect(afterUpDrag.preventDefault).not.toHaveBeenCalled();

            handlers.onPointerDown(pointerEvent(275, body.target));
            handlers.onPointerCancel(pointerEvent(275, body.target));
            const afterCancelDrag = dragEvent();
            handlers.onDragStart(afterCancelDrag.event);
            expect(afterCancelDrag.preventDefault).not.toHaveBeenCalled();

            handlers.onPointerDown(pointerEvent(275, body.target));
            handlers.onDragEnd(dragEvent().event);
            expect(onDragEnd).toHaveBeenCalledTimes(1);
            const afterEndDrag = dragEvent();
            handlers.onDragStart(afterEndDrag.event);
            expect(afterEndDrag.preventDefault).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
