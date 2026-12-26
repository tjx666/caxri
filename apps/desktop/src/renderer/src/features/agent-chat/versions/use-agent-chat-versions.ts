import { createContext, useCallback, useContext, useMemo } from 'react';

import type { AgentChatSnapshot, AgentChatVersionContent } from '@caxri/protocol';
import { useQueries, useQuery } from '@tanstack/react-query';

import type { AgentChatEditActions } from '../hooks/use-agent-chat-edit';
import { agentChatEditActionsOutside } from '../hooks/use-agent-chat-edit';
import {
    selectAgentChatVersionSelection,
    showCurrentAgentChatVersion,
    stepAgentChatVersion,
    useAgentChatVersionSelectionStore,
} from './agent-chat-version-selection';
import type { AgentChatVersionSwitcher } from './agent-chat-versions';
import {
    agentChatSnapshotWithVersions,
    agentChatVersionGroups,
    agentChatVersionView,
} from './agent-chat-versions';
import { agentChatVersionQuery, agentChatVersionsQuery } from './agent-chat-versions-client';

/**
 * What a Chat's user messages read to show the version switcher, and its other surfaces to tell an earlier version on
 * screen from the current one. Provided by the Chat pane; a read-only task timeline provides none.
 */
export interface AgentChatVersions {
    switcher: (itemId: string) => AgentChatVersionSwitcher | undefined;
    step: (switcher: AgentChatVersionSwitcher, index: number) => void;
    /**
     * Whether an item on screen belongs to an earlier version, which offers no Edit, Fork, or Restore code.
     */
    isEarlier: (itemId: string) => boolean;
    /**
     * The archived version id owning a turn displayed from an earlier version, or `undefined` for the live branch.
     */
    versionIdForTurn: (turnId: string) => string | undefined;
}

export const AgentChatVersionsContext = createContext<AgentChatVersions | undefined>(undefined);

export function useAgentChatVersions(): AgentChatVersions | undefined {
    return useContext(AgentChatVersionsContext);
}

const EMPTY_SUMMARIES: never[] = [];

export interface AgentChatVersionView {
    snapshot: AgentChatSnapshot | undefined;
    versions: AgentChatVersions | undefined;
    /**
     * The Chat's Edit, Fork, and Restore actions, offered by no message of an earlier version.
     */
    editActions: AgentChatEditActions | undefined;
    isViewingEarlier: boolean;
    showCurrent: () => void;
}

/**
 * The Chat pane's earlier versions: the snapshot its timeline renders with the selected versions swapped in, the
 * context its user messages read, and whether an earlier version is on screen. Only a Chat that offers "Edit from here"
 * (`editActions`, present when the provider rewinds) keeps any.
 */
export function useAgentChatVersionView(
    terminalId: string,
    snapshot: AgentChatSnapshot | undefined,
    editActions: AgentChatEditActions | undefined,
): AgentChatVersionView {
    const hasTurns = (snapshot?.turns.length ?? 0) > 0;
    const summaries = useQuery({
        ...agentChatVersionsQuery(terminalId, snapshot?.historyId),
        enabled: editActions !== undefined && hasTurns && snapshot?.historyId !== undefined,
    }).data;
    const stored = useAgentChatVersionSelectionStore(selectAgentChatVersionSelection(terminalId));
    const selection = useMemo(() => new Map(Object.entries(stored)), [stored]);
    const selectedIds = useMemo(() => [...new Set(selection.values())], [selection]);
    const contents = useQueries({
        queries: selectedIds.map((versionId) => agentChatVersionQuery(terminalId, versionId)),
        combine: (results) => results.map((result) => result.data),
    });
    const contentMap = useMemo(() => {
        const map = new Map<string, AgentChatVersionContent>();
        for (const [index, versionId] of selectedIds.entries()) {
            const content = contents[index];
            if (content) map.set(versionId, content);
        }
        return map;
    }, [contents, selectedIds]);
    const groups = useMemo(() => agentChatVersionGroups(summaries ?? EMPTY_SUMMARIES), [summaries]);
    const view = useMemo(
        () =>
            snapshot && groups.size > 0
                ? agentChatVersionView(snapshot, !snapshot.truncated, groups, selection, contentMap)
                : undefined,
        [contentMap, groups, selection, snapshot],
    );
    const versions = useMemo<AgentChatVersions | undefined>(() => {
        if (!view || view.switchers.size === 0) return;
        return {
            switcher: (itemId) => view.switchers.get(itemId),
            step: (switcher, index) => stepAgentChatVersion(terminalId, switcher, index),
            isEarlier: (itemId) => view.earlierItemIds.has(itemId),
            versionIdForTurn: (turnId) => view.earlierTurnVersionIds.get(turnId),
        };
    }, [terminalId, view]);
    const versionEditActions = useMemo(
        () => agentChatEditActionsOutside(editActions, versions?.isEarlier),
        [editActions, versions],
    );
    const showCurrent = useCallback(() => showCurrentAgentChatVersion(terminalId), [terminalId]);
    const shown = useMemo(
        () => (snapshot && view ? agentChatSnapshotWithVersions(snapshot, view) : snapshot),
        [snapshot, view],
    );
    return useMemo(
        () => ({
            snapshot: shown,
            versions,
            editActions: versionEditActions,
            isViewingEarlier: view?.isViewingEarlier ?? false,
            showCurrent,
        }),
        [shown, versions, versionEditActions, view, showCurrent],
    );
}
