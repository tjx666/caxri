import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type {
    BootstrapState,
    ExtensionTreeViewState,
    TreeItemDto,
    ViewActionDescriptor,
} from '@caxri/protocol';
import { projectStatusErrorLogsSchema } from '@caxri/protocol';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import { useShallow } from 'zustand/react/shallow';

import { executeCommand } from '../../../commands/execute';
import { LoadingSkeletonScope } from '../../../components/loading-skeleton';
import { useScrollEdge } from '../../../hooks/use-scroll-edge';
import { useTranslation } from '../../../i18n';
import { selectSessionState } from '../../../stores/selectors';
import { useWorkbenchStore } from '../../../stores/workbench';
import { useLogPrefillStore } from '../../panel/views/logs/log-prefill';
import { useExtensionTreeChildren } from '../hooks/use-extension-tree-children';
import { useExtensionTreeState } from '../hooks/use-extension-tree-state';
import { runTreeItemCommand } from '../tree-item-actions';
import { useIsViewContainerActive } from '../view-container-activity';
import { dispatchExtensionViewAction } from '../view-container-commands';
import { measureKeepAliveElement, observeKeepAliveElementRect } from '../virtual-tree-keep-alive';
import { virtualTreeRenderedIndexes } from '../virtual-tree-range';
import { cancelTreeChildrenRequest, ROOT_HANDLE } from './extension-tree-client';
import { ExtensionTreeHeader } from './extension-tree-header';
import { ExtensionTreeItemRow } from './extension-tree-item-row';
import {
    ExtensionTreePlaceholderRow,
    ExtensionTreeRootFailure,
} from './extension-tree-placeholder-row';
import type { ExtensionTreeNavigationKey } from './navigation';
import {
    extensionTreeHorizontalIntent,
    isNavigableExtensionTreeRow,
    nextExtensionTreeRowIndex,
} from './navigation';
import type { PendingTreeRefresh } from './refresh-state';
import { isMessageRefreshAction, reconcilePendingTreeRefresh } from './refresh-state';
import type { VisibleItemRow, VisibleRow } from './rows';
import { flattenVisibleRows, loadingPlaceholderRowCount, visibleRowKey } from './rows';
import type { ExtensionTreeSlice, LatchedExtensionTreeInput, TreeRowAction } from './state';
import {
    buildLatchedExtensionTreeInput,
    focusTreeItem,
    isTreeItemExpanded,
    isTreeItemFocused,
    resolveLatchedExtensionTreeInput,
    toggleTreeItem,
    toggleTreeItemSubtree,
    treeItemSubtreeHandles,
} from './state';

const MemoizedExtensionTreeItemRow = memo(ExtensionTreeItemRow);

/**
 * Message guidance may wrap beyond the initial Empty layout, so its virtual row is measured after render.
 */
const MESSAGE_ROW_HEIGHT = 160;

function runTreeCommand(item: TreeItemDto): void {
    const command = item.command;
    if (!command) return;
    if (command.id === 'caxri.showLogs') {
        // Parsed rather than asserted: a tree item's arguments are `unknown[]` on the wire, and an extension that
        // sends a malformed query should open an unfiltered panel instead of one filtered to nothing.
        const prefill = projectStatusErrorLogsSchema.safeParse(command.arguments?.[0]);
        if (prefill.success) useLogPrefillStore.getState().requestLogPrefill(prefill.data);
        executeCommand('panel.showLogs');
        return;
    }
    void runTreeItemCommand(command);
}

function unloadedExpandedHandles(
    children: ReadonlyMap<string, readonly TreeItemDto[]>,
    errors: ReadonlyMap<string, unknown>,
    loading: ReadonlySet<string>,
    activeRequests: ReadonlyMap<string, string>,
    isExpanded: (item: TreeItemDto) => boolean,
): string[] {
    const handles: string[] = [];
    for (const items of children.values())
        for (const item of items)
            if (
                item.collapsibleState !== 'none' &&
                isExpanded(item) &&
                !children.has(item.handle) &&
                !errors.has(item.handle) &&
                !loading.has(item.handle) &&
                !activeRequests.has(item.handle)
            )
                handles.push(item.handle);
    return handles;
}

/**
 * Sentinel returned by the store selector while the view container is hidden so background Session switches never
 * notify or re-render a hidden `ExtensionTreeView`.
 */
const HIDDEN_EXTENSION_TREE_SLICE = Symbol('hidden-extension-tree-slice');

function readExtensionTreeSlice(
    bootstrap: BootstrapState | undefined,
    viewId: string,
): ExtensionTreeSlice {
    const sessionState = selectSessionState(bootstrap);
    return {
        persisted: sessionState?.extensionTreeViewStates?.[viewId],
        sessionId: sessionState?.sessionId,
        workbenchRootProjectId: sessionState?.workbenchRootProjectId,
    };
}

export function ExtensionTreeView({
    actions,
    extensionGeneration,
    title,
    viewId,
}: {
    actions?: readonly ViewActionDescriptor[];
    extensionGeneration: number;
    title: string;
    viewId: string;
}) {
    const { t } = useTranslation();
    const isActive = useIsViewContainerActive();
    const liveSlice = useWorkbenchStore(
        useShallow((state) =>
            isActive
                ? readExtensionTreeSlice(state.bootstrap, viewId)
                : HIDDEN_EXTENSION_TREE_SLICE,
        ),
    );
    const liveInput =
        liveSlice === HIDDEN_EXTENSION_TREE_SLICE
            ? undefined
            : buildLatchedExtensionTreeInput(liveSlice, extensionGeneration, viewId);
    const [latched, setLatched] = useState<LatchedExtensionTreeInput>(
        () =>
            liveInput ??
            buildLatchedExtensionTreeInput(
                readExtensionTreeSlice(useWorkbenchStore.getState().bootstrap, viewId),
                extensionGeneration,
                viewId,
            ),
    );
    const shown = resolveLatchedExtensionTreeInput(isActive, latched, liveInput);
    if (shown !== latched) setLatched(shown);
    const { persisted, scope } = shown;
    const refreshAction = actions?.find(({ role }) => role === 'resource.refresh');
    if (!scope)
        return (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <ExtensionTreeHeader
                    disabled
                    isRefreshing={false}
                    title={title}
                    onRefresh={refreshAction ? () => {} : undefined}
                />
                <div className="flex min-h-0 flex-1 items-center justify-center p-3 text-xs text-muted">
                    {t('viewContainers.extensionTree.noSession')}
                </div>
            </div>
        );
    // One loading scope per view, so the root's placeholder handing over to its first expanded branch's continues one
    // wait instead of restarting the delay under the freshly arrived rows.
    return (
        <LoadingSkeletonScope>
            <ExtensionTreeViewContent
                key={`${scope.sessionId}\0${scope.workbenchRootProjectId}\0${scope.extensionGeneration}\0${scope.viewId}`}
                persisted={persisted}
                refreshAction={refreshAction}
                scope={scope}
                title={title}
            />
        </LoadingSkeletonScope>
    );
}

interface TreeRowHandlers {
    onNavigate: (key: ExtensionTreeNavigationKey, index: number) => void;
    onRowAction: (row: VisibleItemRow, action: TreeRowAction) => void;
    onRowFocus: (row: VisibleItemRow) => void;
}

/**
 * Hands rows callbacks with a stable identity that read the latest handlers through a ref. Together with the memoized
 * `ExtensionTreeItemRow` and the reused row objects, a focus change, refresh spinner, or toggle re-renders only the
 * rows whose own props changed instead of every visible row. The ref is synced in a layout effect, which runs before
 * any user event can reach a row. Kept as manual memoization because the tree content component is skipped by React
 * Compiler.
 */
function useStableTreeRowHandlers(handlers: TreeRowHandlers): TreeRowHandlers {
    const latest = useRef<TreeRowHandlers>(undefined);
    useLayoutEffect(() => {
        latest.current = handlers;
    });
    const onNavigate = useCallback(
        (key: ExtensionTreeNavigationKey, index: number) => latest.current?.onNavigate(key, index),
        [],
    );
    const onRowAction = useCallback(
        (row: VisibleItemRow, action: TreeRowAction) => latest.current?.onRowAction(row, action),
        [],
    );
    const onRowFocus = useCallback((row: VisibleItemRow) => latest.current?.onRowFocus(row), []);
    return { onNavigate, onRowAction, onRowFocus };
}

function ExtensionTreeViewContent({
    persisted,
    refreshAction,
    scope,
    title,
}: {
    persisted?: ExtensionTreeViewState;
    refreshAction?: ViewActionDescriptor;
    scope: {
        sessionId: string;
        workbenchRootProjectId: string;
        extensionGeneration: number;
        viewId: string;
    };
    title: string;
}) {
    const { t } = useTranslation();
    const scrollElement = useRef<HTMLDivElement>(null);
    useScrollEdge(scrollElement);
    const [treeState, updateTreeState] = useExtensionTreeState(scope, persisted);
    const {
        children,
        errors,
        loading,
        loadChildren,
        requests,
        rootLoads,
        visibleChildren,
        visibleErrors,
        visibleLoading,
    } = useExtensionTreeChildren(scope, updateTreeState, treeState);
    const refreshLock = useRef<string | undefined>(undefined);
    const [pendingRefresh, setPendingRefresh] = useState<PendingTreeRefresh>();
    const activePendingRefresh = pendingRefresh
        ? reconcilePendingTreeRefresh(pendingRefresh, rootLoads)
        : undefined;

    useEffect(() => {
        if (!activePendingRefresh) refreshLock.current = undefined;
    }, [activePendingRefresh]);

    const refresh = (): void => {
        if (!refreshAction || activePendingRefresh || refreshLock.current) return;
        const id = crypto.randomUUID();
        refreshLock.current = id;
        setPendingRefresh({ afterRootLoad: rootLoads.started, id });
        void dispatchExtensionViewAction(
            refreshAction.commandId,
            t('viewContainers.extensionTree.refresh', { title }),
        ).then((result) => {
            if (result === 'executed') return;
            if (refreshLock.current === id) refreshLock.current = undefined;
            setPendingRefresh((current) => (current?.id === id ? undefined : current));
        });
    };

    // React Compiler skips this component (see the virtualizer note below), so row identity is preserved by hand:
    // the last committed flat list is threaded back in so unchanged rows keep their object and their rendered subtree.
    // The ref is written in a layout effect, so a discarded concurrent render never seeds the next reuse pass.
    const previousRows = useRef<readonly VisibleRow[]>([]);
    const rows = useMemo(
        () =>
            flattenVisibleRows({
                children: visibleChildren,
                errors: visibleErrors,
                isExpanded: (item) => isTreeItemExpanded(treeState, item),
                loading: visibleLoading,
                previous: previousRows.current,
                rootHandle: ROOT_HANDLE,
            }),
        [visibleChildren, visibleErrors, visibleLoading, treeState],
    );
    useLayoutEffect(() => {
        previousRows.current = rows;
    }, [rows]);
    useEffect(() => {
        const handles = unloadedExpandedHandles(
            children,
            errors,
            loading,
            requests.current,
            (item) => isTreeItemExpanded(treeState, item),
        );
        for (const handle of handles) {
            void loadChildren(handle);
        }
    }, [children, errors, loadChildren, loading, requests, treeState]);

    const focusedRowIndex = rows.findIndex(
        (row) => row.kind === 'item' && isTreeItemFocused(treeState, row.item),
    );
    /**
     * The row holding the tree's single roving Tab stop: the focused item, or the first item before anything was
     * focused. The virtualizer keeps it mounted wherever the list is scrolled (`virtualTreeRenderedIndexes`).
     */
    const tabStopIndex =
        focusedRowIndex === -1 ? rows.findIndex((row) => row.kind === 'item') : focusedRowIndex;
    // TanStack Virtual is knowingly incompatible with React Compiler memoization; the compiler
    // skips this component, which is the library's documented, expected behavior.
    // eslint-disable-next-line react-hooks/incompatible-library -- see above
    const virtualizer = useVirtualizer({
        count: rows.length,
        estimateSize: (index) => {
            const row = rows[index];
            if (row.kind !== 'item') return 28 * loadingPlaceholderRowCount(row);
            if (row.item.variant === 'message') return MESSAGE_ROW_HEIGHT;
            return row.item.variant === 'header' ? 32 : 28;
        },
        getItemKey: (index) => visibleRowKey(rows[index]),
        getScrollElement: () => scrollElement.current,
        measureElement: measureKeepAliveElement,
        observeElementRect: observeKeepAliveElementRect,
        overscan: 10,
        rangeExtractor: (range) =>
            virtualTreeRenderedIndexes(defaultRangeExtractor(range), range.count, [tabStopIndex]),
    });
    const focusIndex = (index: number): void => {
        const row = rows.at(index);
        if (!isNavigableExtensionTreeRow(row)) return;
        updateTreeState((current) => focusTreeItem(current, row.item));
        virtualizer.scrollToIndex(index);
        requestAnimationFrame(() =>
            scrollElement.current
                ?.querySelector<HTMLElement>(`[data-tree-index="${CSS.escape(String(index))}"]`)
                ?.focus(),
        );
    };
    const toggle = (row: VisibleItemRow, isRecursive = false): void => {
        if (row.item.collapsibleState === 'none') {
            runTreeCommand(row.item);
            return;
        }
        const willExpand = !isTreeItemExpanded(treeState, row.item);
        updateTreeState((current) =>
            isRecursive
                ? toggleTreeItemSubtree(current, row.item, children)
                : toggleTreeItem(current, row.item),
        );
        if (willExpand && !children.has(row.item.handle)) {
            void loadChildren(row.item.handle);
        }
        if (!willExpand) {
            const handles = isRecursive
                ? treeItemSubtreeHandles(row.item, children)
                : [row.item.handle];
            for (const handle of handles) {
                const requestId = requests.current.get(handle);
                if (requestId) cancelTreeChildrenRequest(requestId);
            }
        }
    };
    /**
     * Resolves one navigation key against the current flat row list. Up/Down/Home/End step over the loading, error, and
     * empty rows, which carry no focus target; Left/Right collapse, expand, climb to the parent, enter the first child,
     * or move into the row's first inline action.
     */
    const navigate = (key: ExtensionTreeNavigationKey, index: number): void => {
        if (key === 'ArrowLeft' || key === 'ArrowRight') {
            const intent = extensionTreeHorizontalIntent(rows, index, key);
            const row = rows.at(index);
            if (intent.toggle && isNavigableExtensionTreeRow(row)) toggle(row);
            else if (intent.focusIndex !== undefined) focusIndex(intent.focusIndex);
            else if (intent.focusAction)
                // The row holds focus, so it is mounted and its action group is revealed by `focus-within` the moment
                // the button takes focus.
                scrollElement.current
                    ?.querySelector<HTMLElement>(
                        `[data-tree-index="${CSS.escape(String(index))}"] [data-tree-item-action]`,
                    )
                    ?.focus();
            return;
        }
        const nextIndex = nextExtensionTreeRowIndex(rows, index, key);
        if (nextIndex !== undefined) focusIndex(nextIndex);
    };

    /**
     * `visibleLoading` (not the raw `loading`) is what decides whether the header spins: it drops any handle the
     * on-screen snapshot can already answer. Reading `loading` instead made every root revalidation announce itself,
     * including the one a Session switch triggers on remount, so returning to a Session the user had just left looked
     * like the panel was refetching when the rows never changed. A cold load has no snapshot, so it still spins, and a
     * manual refresh spins through `activePendingRefresh` regardless.
     */
    const isRootRefreshing = Boolean(activePendingRefresh) || visibleLoading.has(ROOT_HANDLE);
    const rowHandlers = useStableTreeRowHandlers({
        onNavigate: navigate,
        onRowAction: (row, action) => {
            switch (action) {
                case 'toggle': {
                    toggle(row);
                    break;
                }
                case 'toggle-recursive': {
                    toggle(row, true);
                    break;
                }
                case 'activate': {
                    if (isMessageRefreshAction(row.item, refreshAction)) refresh();
                    else runTreeCommand(row.item);
                    break;
                }
                // No default
            }
        },
        onRowFocus: (row) => updateTreeState((current) => focusTreeItem(current, row.item)),
    });

    // A failed root replaces the tree with ExtensionTreeRootFailure, outside `role="tree"`.
    const rootFailure = rows.length === 1 && rows[0].kind === 'error' ? rows[0] : undefined;

    return (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <ExtensionTreeHeader
                isRefreshing={isRootRefreshing}
                title={title}
                onRefresh={refreshAction ? refresh : undefined}
            />
            {rootFailure ? (
                <ExtensionTreeRootFailure
                    isRetrying={isRootRefreshing}
                    reason={rootFailure.reason}
                    title={title}
                    onRetry={() => {
                        void loadChildren(ROOT_HANDLE);
                    }}
                />
            ) : (
                <div className="scroll-edge-shell relative flex min-h-0 flex-1 flex-col">
                    <div
                        ref={scrollElement}
                        className="min-h-0 flex-1 overflow-auto"
                        data-scrolled="false"
                    >
                        <ul
                            aria-label={title}
                            className="relative"
                            role="tree"
                            style={{ height: `${virtualizer.getTotalSize()}px` }}
                        >
                            {virtualizer.getVirtualItems().map((virtualRow) => {
                                const row = rows[virtualRow.index];
                                /*
                                 * A real row puts `treeitem` on its own focusable element inside, so this wrapper steps out of
                                 * the accessibility tree. A placeholder has no such element, and `role="none"` would then hoist
                                 * its `status` div to be a direct child of `role="tree"`, which ARIA does not allow: a tree
                                 * owns `treeitem` and `group`, nothing else. So the wrapper becomes the row instead: disabled,
                                 * never focusable, with `isNavigableExtensionTreeRow` keeping arrow keys stepping over it.
                                 */
                                const isPlaceholderRow = row.kind !== 'item';
                                return (
                                    <li
                                        key={visibleRowKey(row)}
                                        aria-disabled={isPlaceholderRow || undefined}
                                        aria-level={isPlaceholderRow ? row.depth + 1 : undefined}
                                        className="absolute top-0 left-0 w-full"
                                        data-index={
                                            row.kind === 'item' && row.item.variant === 'message'
                                                ? virtualRow.index
                                                : undefined
                                        }
                                        ref={
                                            row.kind === 'item' && row.item.variant === 'message'
                                                ? virtualizer.measureElement
                                                : undefined
                                        }
                                        role={isPlaceholderRow ? 'treeitem' : 'none'}
                                        style={{ transform: `translateY(${virtualRow.start}px)` }}
                                    >
                                        {isPlaceholderRow ? (
                                            <ExtensionTreePlaceholderRow
                                                row={row}
                                                onRetry={() => {
                                                    void loadChildren(row.parentHandle);
                                                }}
                                            />
                                        ) : (
                                            <MemoizedExtensionTreeItemRow
                                                active={virtualRow.index === tabStopIndex}
                                                index={virtualRow.index}
                                                isRefreshing={
                                                    row.item.variant === 'message' &&
                                                    isRootRefreshing
                                                }
                                                row={row}
                                                onAction={rowHandlers.onRowAction}
                                                onFocus={rowHandlers.onRowFocus}
                                                onNavigate={rowHandlers.onNavigate}
                                            />
                                        )}
                                    </li>
                                );
                            })}
                        </ul>
                    </div>
                </div>
            )}
        </div>
    );
}
