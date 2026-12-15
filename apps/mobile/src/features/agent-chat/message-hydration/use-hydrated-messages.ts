import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { AgentChatSnapshot } from '@caxri/protocol';

import { useMobileClient } from '../../connection/mobile-client-provider';
import type {
    AgentChatClippedNoticeState,
    AgentChatHydratedEntry,
} from './message-hydration-model';
import {
    agentChatClippedNotices,
    applyHydratedAgentChatMessages,
    classifyAgentChatHydrationError,
    clearRetryableHydrationFailures,
    MAX_CONCURRENT_MESSAGE_HYDRATIONS,
    pruneHydratedEntries,
    selectAgentChatMessagesToHydrate,
} from './message-hydration-model';

interface HydrationRecord {
    scope: string;
    entries: ReadonlyMap<string, AgentChatHydratedEntry>;
}

const EMPTY_ENTRIES: ReadonlyMap<string, AgentChatHydratedEntry> = new Map();

/**
 * Automatically loads the full text of any settled Chat message whose head was clipped for the 48 KiB mobile frame
 * (`clipAgentChatItemForMobile`). Streaming replies wait until they finish; newest clipped messages load first; failed
 * reads retry on reconnect or when the reader taps Retry.
 */
export function useHydratedMessages({
    isLive,
    readMessage,
    snapshot,
}: {
    isLive: boolean;
    readMessage: (itemId: string) => Promise<string>;
    snapshot: AgentChatSnapshot | undefined;
}): {
    clippedNotices: ReadonlyMap<string, AgentChatClippedNoticeState> | undefined;
    retryMessage: (itemId: string) => void;
    snapshot: AgentChatSnapshot | undefined;
} {
    const { connectionScopeKey } = useMobileClient();
    const scope = JSON.stringify([
        connectionScopeKey,
        snapshot?.terminalId ?? null,
        snapshot?.historyId ?? null,
    ]);
    const [record, setRecord] = useState<HydrationRecord>(() => ({
        scope,
        entries: EMPTY_ENTRIES,
    }));
    const [previousIsLive, setPreviousIsLive] = useState(isLive);

    // Reconciled during render (mirroring `useAgentChatHistory`) so scope changes, reconnect retries, and pruned items
    // take effect immediately without cascading effect-driven re-renders.
    let current = record;
    if (record.scope !== scope) {
        current = { scope, entries: EMPTY_ENTRIES };
        setRecord(current);
    } else {
        let nextEntries = pruneHydratedEntries(record.entries, snapshot);
        if (isLive && !previousIsLive) {
            nextEntries = clearRetryableHydrationFailures(nextEntries);
        }
        if (nextEntries !== record.entries) {
            current = { scope, entries: nextEntries };
            setRecord(current);
        }
    }
    if (previousIsLive !== isLive) setPreviousIsLive(isLive);

    const activeScope = useRef(scope);
    const inFlight = useRef<Map<string, string>>(new Map());
    const isMounted = useRef(true);
    useEffect(() => {
        if (activeScope.current === scope) {
            return;
        }

        activeScope.current = scope;
        inFlight.current.clear();
    }, [scope]);
    useEffect(() => {
        isMounted.current = true;
        return () => {
            isMounted.current = false;
        };
    }, []);

    const { entries } = current;
    useEffect(() => {
        if (!isLive || !snapshot) return;
        const targets = selectAgentChatMessagesToHydrate(
            snapshot,
            entries,
            inFlight.current,
            MAX_CONCURRENT_MESSAGE_HYDRATIONS,
        );
        if (targets.length === 0) return;

        for (const target of targets) {
            inFlight.current.set(target.id, target.sourceText);
            void readMessage(target.id)
                .then((text) => {
                    if (!isMounted.current || activeScope.current !== scope) return;
                    inFlight.current.delete(target.id);
                    setRecord((value) => {
                        if (value.scope !== scope) return value;
                        const next = new Map(value.entries);
                        next.set(target.id, {
                            status: 'loaded',
                            text,
                            sourceText: target.sourceText,
                        });
                        return { scope, entries: next };
                    });
                })
                .catch((error: unknown) => {
                    if (!isMounted.current || activeScope.current !== scope) return;
                    inFlight.current.delete(target.id);
                    const reason = classifyAgentChatHydrationError(error);
                    setRecord((value) => {
                        if (value.scope !== scope) return value;
                        const next = new Map(value.entries);
                        next.set(target.id, {
                            status: 'failed',
                            reason,
                            sourceText: target.sourceText,
                        });
                        return { scope, entries: next };
                    });
                });
        }
    }, [entries, isLive, readMessage, scope, snapshot]);

    const retryMessage = useCallback(
        (itemId: string): void => {
            inFlight.current.delete(itemId);
            setRecord((value) => {
                if (value.scope !== scope || !value.entries.has(itemId)) return value;
                const next = new Map(value.entries);
                next.delete(itemId);
                return { scope, entries: next };
            });
        },
        [scope],
    );

    const hydratedSnapshot = useMemo(
        () => applyHydratedAgentChatMessages(snapshot, entries),
        [entries, snapshot],
    );
    const clippedNotices = useMemo(
        () => agentChatClippedNotices(snapshot, entries, isLive),
        [entries, isLive, snapshot],
    );

    return { clippedNotices, retryMessage, snapshot: hydratedSnapshot };
}
