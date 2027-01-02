import { useEffect, useRef, useState } from 'react';

import type { BotAgent } from '@caxri/protocol';
import { debounce } from 'es-toolkit';

import { caxri } from '../../../lib/caxri';
import { caxriQueryKey, queryClient } from '../../../queries/client';
import {
    ensureCaxriBot,
    readCaxriBotStartPrompt,
    refreshBotBoardPullRequests,
    refreshCaxriBotSnapshot,
    startCaxriBot,
    useCaxriBotStore,
} from '../bot-client';
import { botEventEffect } from '../bot-events';
import { invalidateBotInbox } from '../bot-inbox-commands';

/**
 * Long enough to fold one burst of `state.changed` (a delegation touches a Session, its Terminal, and its Project) into
 * one board read, short enough that the board still feels live.
 */
const BOARD_REFRESH_DEBOUNCE_MS = 500;

export type CaxriBotStatus =
    | { kind: 'error'; error: unknown }
    | { kind: 'loading' }
    /**
     * Caxri Bot has never been created: the view asks before the first start, with this Agent preselected.
     */
    | { kind: 'prompt'; agent: BotAgent }
    | { kind: 'ready' };

const LOADING: CaxriBotStatus = { kind: 'loading' };
const READY: CaxriBotStatus = { kind: 'ready' };

/**
 * A snapshot read an event asked for before the first snapshot landed. It cannot run yet until `bot.ensure` or
 * `bot.snapshot` populates `useCaxriBotStore`, and it cannot be dropped because `bot.ensure` may have read its rows
 * before the change.
 */
const deferredSnapshot = { isPending: false };

function refreshBotSnapshot(): void {
    if (!useCaxriBotStore.getState().workbench) {
        deferredSnapshot.isPending = true;
        return;
    }
    // Fire-and-forget: background refresh failures leave the previous snapshot on screen until the next change.
    void refreshCaxriBotSnapshot().catch(() => {});
}

function flushDeferredSnapshot(): void {
    if (!deferredSnapshot.isPending) return;
    deferredSnapshot.isPending = false;
    refreshBotSnapshot();
}

/**
 * The mounted in-window Caxri Bot view's lifecycle: checks whether to show the first-start prompt or resume Caxri Bot,
 * and keeps its scoped snapshot, board, and Inbox current from Server events.
 */
export function useCaxriBot(): {
    retry: () => void;
    start: (agent: BotAgent) => void;
    status: CaxriBotStatus;
} {
    const [status, setStatus] = useState<CaxriBotStatus>(LOADING);
    const [attempt, setAttempt] = useState(0);
    /**
     * The Agent the user chose in the start prompt, consumed by the next start attempt. Later attempts (a Server
     * restart, a retry) find Caxri Bot's rows and resume it through `bot.ensure` like any reopen.
     */
    const chosenStart = useRef<{ agent: BotAgent; storedAgent: BotAgent } | undefined>(undefined);

    useEffect(() => {
        const refetchBoard = debounce(() => {
            // `refetchType: 'active'` marks the cached board stale without fetching while the Bot view is hidden;
            // `BotBoardView` refetches immediately once the user returns.
            void queryClient.invalidateQueries({
                queryKey: caxriQueryKey('bot.board', undefined),
                refetchType: 'active',
            });
        }, BOARD_REFRESH_DEBOUNCE_MS);
        /**
         * Sessions named by pull-request changes inside one debounce window, patched together by one read.
         */
        const pullRequestSessionIds = new Set<string>();
        async function patchPendingPullRequestRows(): Promise<void> {
            const sessionIds = new Set(pullRequestSessionIds);
            pullRequestSessionIds.clear();
            try {
                await refreshBotBoardPullRequests(sessionIds);
            } catch {
                // A failed read leaves those rows as they were until the board's own poll re-reads them; the Server
                // records the failed request, and a toast for a background badge refresh would only be noise.
            }
        }
        const patchPullRequestRows = debounce(() => {
            void patchPendingPullRequestRows();
        }, BOARD_REFRESH_DEBOUNCE_MS);
        const unsubscribe = caxri.onLocalEvent((event) => {
            const currentIdentity = useCaxriBotStore.getState().identity;
            const effect = botEventEffect(event, currentIdentity);
            if (effect.snapshot) refreshBotSnapshot();
            if (effect.board) refetchBoard();
            // Fire-and-forget: the Inbox query surfaces its own failure in the Inbox column.
            if (effect.inbox) void invalidateBotInbox();
            if (effect.pullRequestSessionIds.length > 0) {
                for (const sessionId of effect.pullRequestSessionIds)
                    pullRequestSessionIds.add(sessionId);
                patchPullRequestRows();
            }
            // Re-runs the start effect without its loading state so a Server restart resumes a running Bot in place.
            if (currentIdentity && effect.ensure) setAttempt((current) => current + 1);
        });
        return () => {
            unsubscribe();
            refetchBoard.cancel();
            patchPullRequestRows.cancel();
        };
    }, []);

    useEffect(() => {
        const run = { isCurrent: true };
        const choice = chosenStart.current;
        chosenStart.current = undefined;
        const start = async (): Promise<void> => {
            try {
                if (choice) await startCaxriBot(choice.agent, choice.storedAgent);
                else {
                    const prompt = await readCaxriBotStartPrompt();
                    if (prompt) {
                        if (run.isCurrent) setStatus({ kind: 'prompt', agent: prompt.agent });
                        return;
                    }
                    await ensureCaxriBot();
                }
            } catch (error) {
                if (run.isCurrent) setStatus({ kind: 'error', error });
                return;
            }
            if (!run.isCurrent) return;
            setStatus(READY);
            flushDeferredSnapshot();
        };
        // Fire-and-forget: start() turns its own failure into the error state.
        void start();
        return () => {
            run.isCurrent = false;
        };
    }, [attempt]);

    return {
        retry: () => {
            setStatus(LOADING);
            setAttempt((current) => current + 1);
        },
        start: (agent) => {
            if (status.kind !== 'prompt') return;
            chosenStart.current = { agent, storedAgent: status.agent };
            setStatus(LOADING);
            setAttempt((current) => current + 1);
        },
        status,
    };
}
