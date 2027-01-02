import type { BootstrapState, BotAgent, BotBoard, BotIdentity, BotSnapshot } from '@caxri/protocol';

import { caxri } from '../../lib/caxri';
import { createStore } from '../../lib/store';
import { caxriQueryKey, fetchCaxriQuery, queryClient } from '../../queries/client';
import { patchBotBoardPullRequests } from './bot-board';

interface CaxriBotState {
    /**
     * Caxri Bot's system Project, Session, and Terminal, known once `bot.ensure` or `bot.snapshot` resolves.
     */
    identity?: BotIdentity;
    workspacePath?: string;
    /**
     * Caxri Bot's own scoped Workbench snapshot, kept apart from `useWorkbenchStore` so Bot's hidden system Project,
     * Session, and Terminal never pollute the main Workbench while still letting shared Terminal and Chat panes read
     * Bot's records through `stores/selectors.ts`.
     */
    workbench?: BootstrapState;
}

export const useCaxriBotStore = createStore<CaxriBotState>('caxri-bot', () => ({}));

/**
 * Whether `terminalId` belongs to Caxri Bot's own Terminal rather than an ordinary Workbench Session.
 */
export function isBotTerminalId(terminalId: string | undefined): boolean {
    return (
        terminalId !== undefined && useCaxriBotStore.getState().identity?.terminalId === terminalId
    );
}

function adoptSnapshot(snapshot: BotSnapshot): void {
    useCaxriBotStore.setState({
        identity: snapshot.identity,
        workspacePath: snapshot.workspacePath,
        workbench: snapshot.workbench,
    });
}

const ensureRequest = { inFlight: undefined as Promise<void> | undefined };
const snapshotRefresh = {
    generation: 0,
    inFlight: undefined as Promise<void> | undefined,
    queued: undefined as Promise<void> | undefined,
};

/**
 * Clears Caxri Bot's in-memory runtime identity and scoped snapshot after Stop Caxri Bot, so revisiting the Bot Rail
 * view re-runs `readCaxriBotStartPrompt` / `bot.ensure` cleanly. Incrementing `snapshotRefresh.generation` prevents an
 * in-flight or queued `bot.snapshot` refresh started before the stop from repopulating `useCaxriBotStore`.
 */
export function clearCaxriBotRuntime(): void {
    snapshotRefresh.generation += 1;
    useCaxriBotStore.setState({
        identity: undefined,
        workbench: undefined,
    });
}

async function runEnsure(): Promise<void> {
    try {
        adoptSnapshot(await caxri.request('bot.ensure'));
    } finally {
        ensureRequest.inFlight = undefined;
    }
}

/**
 * Creates Caxri Bot on first use and stores its scoped snapshot in `useCaxriBotStore`. The shared Terminal and Chat
 * panes read that snapshot through `stores/selectors.ts` without touching the main Workbench store.
 *
 * Single-flight: `bot.ensure` launches Caxri Bot's Terminal when it creates one, so React StrictMode's double mount
 * must share one request instead of racing two creations.
 */
export function ensureCaxriBot(): Promise<void> {
    ensureRequest.inFlight ??= runEnsure();
    return ensureRequest.inFlight;
}

/**
 * Whether opening Caxri Bot should first ask the user to start it, and with which Agent preselected. Caxri Bot keeps
 * running in the background while the user works in other views and runs its Agents with full access, so the first
 * start is the user's explicit choice rather than a side effect of switching to the Bot Rail view. Once its rows exist
 * (it ran before, even if stopped since), reopening resumes it as before. Reads only: neither request creates or
 * launches anything.
 */
export async function readCaxriBotStartPrompt(): Promise<{ agent: BotAgent } | undefined> {
    const snapshot = await caxri.request('bot.snapshot');
    if (snapshot) {
        adoptSnapshot(snapshot);
        return undefined;
    }
    const data = await caxri.request('bot.data');
    return { agent: data.conversation.agent };
}

/**
 * Starts Caxri Bot from the start prompt. A different Agent goes through `bot.switchAgent`, which stores the choice
 * and, with no Caxri Bot yet, creates it on that Agent in the same request.
 */
export async function startCaxriBot(agent: BotAgent, storedAgent: BotAgent): Promise<void> {
    if (agent === storedAgent) return ensureCaxriBot();
    adoptSnapshot(await caxri.request('bot.switchAgent', { agent }));
}

async function runSnapshotRefresh(generation: number): Promise<void> {
    try {
        const snapshot = await caxri.request('bot.snapshot');
        if (generation !== snapshotRefresh.generation) return;
        if (snapshot) adoptSnapshot(snapshot);
        else clearCaxriBotRuntime();
    } finally {
        snapshotRefresh.inFlight = undefined;
    }
}

async function runQueuedSnapshotRefresh(waitFor: Promise<void>, generation: number): Promise<void> {
    try {
        await waitFor;
    } catch {
        // The earlier read already surfaced its failure; the follow-up still refreshes from the Server.
    }
    snapshotRefresh.queued = undefined;
    if (generation !== snapshotRefresh.generation) return;
    snapshotRefresh.inFlight ??= runSnapshotRefresh(generation);
    return snapshotRefresh.inFlight;
}

/**
 * Re-reads Caxri Bot's scoped snapshot into `useCaxriBotStore`, coalescing concurrent callers into at most one
 * follow-up read.
 */
export function refreshCaxriBotSnapshot(): Promise<void> {
    const generation = snapshotRefresh.generation;
    if (!snapshotRefresh.inFlight) {
        snapshotRefresh.inFlight = runSnapshotRefresh(generation);
        return snapshotRefresh.inFlight;
    }
    snapshotRefresh.queued ??= runQueuedSnapshotRefresh(snapshotRefresh.inFlight, generation);
    return snapshotRefresh.queued;
}

/**
 * Patches the board rows of Sessions whose pull request changed, from one fresh `session.pullRequests` read, instead of
 * refetching the whole board (issue caxri#1411).
 *
 * `staleTime: 0` reads past any cached answer because the event already says the previous pull-request snapshot is out
 * of date. The Server answers from the sweep that emitted the event, so this read does not start another GitHub
 * lookup.
 *
 * A board that has not loaded yet has no rows to patch, and its first read may have been answered before the sweep and
 * still be on its way here, so it is asked to read again instead; that only happens before the first board lands. Once
 * the board is loaded there is no race with its poll: one that started before the sweep finished was answered long
 * before this debounced patch runs, and one that starts after it reads the same new snapshot.
 */
export async function refreshBotBoardPullRequests(sessionIds: ReadonlySet<string>): Promise<void> {
    if (sessionIds.size === 0) return;
    const boardKey = caxriQueryKey('bot.board', undefined);
    if (!queryClient.getQueryData(boardKey)) {
        await queryClient.invalidateQueries({ queryKey: boardKey });
        return;
    }
    const snapshot = await fetchCaxriQuery('session.pullRequests', undefined, { staleTime: 0 });
    queryClient.setQueryData<BotBoard>(
        boardKey,
        (board) => board && patchBotBoardPullRequests(board, snapshot, sessionIds),
    );
}
