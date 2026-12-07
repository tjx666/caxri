import { randomUUID } from 'node:crypto';

import type {
    AgentChatContinuation,
    AgentChatDelegationNotice,
    AgentChatItem,
    AgentChatPatchOperation,
    AgentChatSnapshot,
    AgentChatTask,
    AgentChatTaskPatchOperation,
    AgentChatTurn,
    ServerEvent,
} from '@caxri/protocol';
import {
    applyAgentChatOperation,
    emptyAgentChatSnapshot,
    MAX_AGENT_CHAT_ITEMS,
    MAX_AGENT_CHAT_PATCH_OPERATIONS,
} from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { logEventCatalog } from '@caxri/system';

import type { DelegatedRedirect, DelegatedTaskDetails } from './chat-delegated-task';
import { stampDelegatedTasks } from './chat-delegated-task';
import { isCompactionFailureNotice } from './chat-items';
import type { ProjectionNetworkRetries } from './continuation/chat-network-retries';
import { observeNetworkRetries } from './continuation/chat-network-retries';
import type { ProjectionUsageLimitWaits } from './continuation/usage-continuation-stamp';
import {
    observeGuardStops,
    observeUsageLimitWaits,
    stampUsageContinuations,
} from './continuation/usage-continuation-stamp';
import { ChatHistoryArchive } from './history/archive';
import { chatHistoryIdentity, isSameChatHistory } from './history/replay-identity';
import { ChatPathTargets } from './path-targets/path-targets';
import type { CommandDelegationSource } from './stamps/command-delegations';
import { CommandDelegationStamper } from './stamps/command-delegations';
import { stampDelegationNotices } from './stamps/delegation-notices';
import { stampNewItems, stampStoppedTurns } from './stamps/item-stamps';
import { ChatTaskProjections } from './tasks/projections';

/**
 * Streaming deltas are coalesced into one patch per frame-sized window so a fast provider does not flood every Client
 * with one event per token.
 */
const PATCH_FLUSH_MS = 16;

/**
 * How long after idle compaction asks the provider to compact its `compacted` notice is still labeled `idle`; a
 * compaction of a context large enough for idle compaction finishes well within it.
 */
const IDLE_COMPACTION_LABEL_WINDOW_MS = 10 * 60_000;

interface ChatProjectionOptions {
    terminalId: string;
    /**
     * Where this projection's revisions start; see `ChatStates.revisionFloors`.
     */
    revision: number;
    taskRevisionFloors: Map<string, number>;
    logger: StructuredLogger;
    send(event: ServerEvent): void;
    /**
     * Runs after every change, so the follow-up queue can react to a turn ending.
     */
    onChange(): void;
    /**
     * The Session a delegated task came from and the task it asked; see {@link stampDelegatedTasks}.
     */
    delegatedTask(delegationId: string, redirect?: DelegatedRedirect): DelegatedTaskDetails;
    /**
     * The settlement notice Caxri delivered to this Terminal with this text, if any; see {@link stampDelegationNotices}.
     */
    delegationNotice?: (text: string) => AgentChatDelegationNotice | undefined;
    /**
     * The tasks this Chat's Terminal created, for the command items that made them; see
     * {@link CommandDelegationStamper}.
     */
    commandDelegations?: CommandDelegationSource;
    /**
     * The title of the Caxri Session an Agent Session ID belongs to; see {@link ChatPathTargets}.
     */
    sessionTitle?(agentSessionId: string): string | undefined;
    /**
     * The Session another Agent continued a turn in; see {@link stampUsageContinuations}.
     */
    usageContinuedIn?(turnId: string): AgentChatContinuation | undefined;
    /**
     * The Chat's automatic continuation after a used-up plan limit; see {@link observeUsageLimitWaits}.
     */
    usageLimitWaits?: ProjectionUsageLimitWaits;
    networkRetries?: ProjectionNetworkRetries;
    /**
     * Runs when the task list changed, with the new list (`undefined` once a `reset` cleared it). The sidebar's durable
     * subagent summaries follow it; see `ChatSubagentSummaries`.
     */
    onTasksChanged?(tasks: readonly AgentChatTask[] | undefined): void;
    /**
     * Runs after every applied patch with the operations as Clients will see them and the resulting snapshot. The
     * running 1Password CLI commands follow it; see `ChatOnePasswordRequests`.
     */
    onApplied?(operations: readonly AgentChatPatchOperation[], snapshot: AgentChatSnapshot): void;
    /**
     * Where `answered` notices outlive this Server Core process; see {@link AnsweredNoticeStore}.
     */
    answeredNotices?: AnsweredNoticeStore;
}

/**
 * Durable storage for the `answered` notices of one Chat, so a history replay after a Server Core restart can put them
 * back (see {@link carryAnsweredNotices}).
 */
interface AnsweredNoticeStore {
    load(): readonly AnsweredNoticeEntry[];
    save(notice: AgentChatItem, after: string | undefined): void;
    remove(itemIds: readonly string[]): void;
}

/**
 * An `answered` notice with the id of the item it followed, the anchor a replay re-inserts it after.
 */
interface AnsweredNoticeEntry {
    notice: AgentChatItem;
    after: string | undefined;
}

/**
 * The `answered` notices among `items`, each with the item that precedes it.
 */
function answeredNoticeEntries(items: readonly AgentChatItem[]): AnsweredNoticeEntry[] {
    return items.flatMap((item, index) =>
        item.type === 'notice' && item.kind === 'answered' && item.turnId !== undefined
            ? [{ notice: item, after: index > 0 ? items[index - 1].id : undefined }]
            : [],
    );
}

/**
 * Keeps each `answered` notice through a history replay. Server Core records the notice itself when the user answers a
 * question (`agentChatAnsweredNotice`); no provider's history carries it, so the `reset` batch that rebuilds a resumed
 * Chat (Retry after a crash, any restart of the provider process, or a Server Core restart) would otherwise drop it and
 * leave the Agent acting on a choice the transcript no longer mentions. A notice stays only while the replay still
 * holds its turn, so a rewind past that turn drops it. It goes back after the item it followed, or after its turn's
 * first item (the user's message) when that item's replayed id differs. Notices are persisted (see
 * {@link AnsweredNoticeStore}); `dropped` lists the ones this replay no longer holds a place for.
 */
function carryAnsweredNoticeEntries(
    entries: readonly AnsweredNoticeEntry[],
    operations: readonly AgentChatPatchOperation[],
): { operations: readonly AgentChatPatchOperation[]; dropped: string[] } {
    const resetIndex = operations.findIndex((operation) => operation.op === 'reset');
    if (resetIndex === -1 || entries.length === 0) return { operations, dropped: [] };
    const carried = [...operations];
    let isChanged = false;
    const dropped: string[] = [];
    const upsertIndex = (isMatch: (item: AgentChatItem) => boolean): number =>
        carried.findIndex(
            (operation, index) =>
                index > resetIndex && operation.op === 'upsertItem' && isMatch(operation.item),
        );
    for (const { notice, after } of entries) {
        if (upsertIndex((item) => item.id === notice.id) !== -1) continue;
        let index =
            after === undefined
                ? -1
                : upsertIndex((item) => item.id === after && item.turnId === notice.turnId);
        if (index === -1) index = upsertIndex((item) => item.turnId === notice.turnId);
        if (index === -1) {
            dropped.push(notice.id);
            continue;
        }
        carried.splice(index + 1, 0, { op: 'upsertItem', item: notice });
        isChanged = true;
    }
    return { operations: isChanged ? carried : operations, dropped };
}

/**
 * {@link carryAnsweredNoticeEntries} over the notices found in `previous` items.
 */
export function carryAnsweredNotices(
    previous: readonly AgentChatItem[],
    operations: readonly AgentChatPatchOperation[],
): readonly AgentChatPatchOperation[] {
    return carryAnsweredNoticeEntries(answeredNoticeEntries(previous), operations).operations;
}

/**
 * One Chat's in-memory projection: the snapshot every Client mirrors, its task projections, and the operations not yet
 * flushed as `agentChat.patch` / `agentChat.taskPatch` events.
 */
export class ChatProjection {
    /**
     * Operations Clients have not seen yet; `snapshot.revision` advances only when they are flushed.
     */
    private readonly queued: AgentChatPatchOperation[] = [];
    private flushTimer?: NodeJS.Timeout;
    /**
     * The replaced projection's items, held by a restart until this projection's first history replay carries their
     * `answered` notices over (see {@link carryAnsweredNotices}).
     */
    private replacedItems: readonly AgentChatItem[] = [];
    /**
     * Who asked to stop each turn; see {@link stampStoppedTurns}.
     */
    private stops = new Map<string, NonNullable<AgentChatTurn['stoppedBy']>>();
    /**
     * Until when the next live `compacted` notice is idle compaction's; see {@link noteIdleCompaction}.
     */
    private idleCompactionUntil: number | undefined;
    /**
     * Names background shell output files and Agent conversation records that rows read or search.
     */
    private readonly pathTargets: ChatPathTargets;
    /**
     * Marks the commands that created a delegation; absent when no delegation records are available.
     */
    private readonly commandDelegations: CommandDelegationStamper | undefined;
    snapshot: AgentChatSnapshot;
    /**
     * Subagent conversations and background shell output, each with its own revisions.
     */
    readonly tasks: ChatTaskProjections;
    /**
     * Items the projection's budget evicted, which `agentChat.readHistory` pages through.
     */
    readonly history = new ChatHistoryArchive();

    constructor(private readonly options: ChatProjectionOptions) {
        this.pathTargets = new ChatPathTargets((agentSessionId) =>
            options.sessionTitle?.(agentSessionId),
        );
        this.commandDelegations = options.commandDelegations
            ? new CommandDelegationStamper(options.commandDelegations)
            : undefined;
        this.snapshot = {
            ...emptyAgentChatSnapshot(options.terminalId),
            revision: options.revision,
            historyId: randomUUID(),
        };
        this.tasks = new ChatTaskProjections(
            options.terminalId,
            options.taskRevisionFloors,
            () => this.snapshot.tasks ?? [],
            (payload) => options.send({ event: 'agentChat.taskPatch', payload }),
        );
    }

    private scheduleFlush(): void {
        if (this.queued.length + this.tasks.pendingCount >= MAX_AGENT_CHAT_PATCH_OPERATIONS)
            this.flush();
        else
            this.flushTimer ??= setTimeout(() => {
                this.flushTimer = undefined;
                this.flush();
            }, PATCH_FLUSH_MS);
    }

    /**
     * Logs tasks that just reached a final status.
     */
    private logFinishedTasks(previous: readonly AgentChatTask[]): void {
        const before = new Map(previous.map((task) => [task.id, task]));
        const tasks = this.snapshot.tasks ?? [];
        for (const task of tasks) {
            const old = before.get(task.id);
            if (task.status === 'running' || (old && old.status !== 'running')) continue;
            this.options.logger.write('info', logEventCatalog.agentChat.taskFinished, {
                fields: {
                    terminalId: this.options.terminalId,
                    kind: task.kind,
                    status: task.status,
                    isBackground: task.isBackground,
                    durationMs:
                        task.startedAt !== undefined && task.endedAt !== undefined
                            ? task.endedAt - task.startedAt
                            : null,
                },
            });
        }
    }

    /**
     * A provider reports every turn it knows, including turns whose items now live only in the archive. Those stay out
     * of the projection, which keeps only the turns its own items belong to. Nor may a provider clear `truncated` while
     * the archive holds history.
     */
    private withoutArchivedTurns(operation: AgentChatPatchOperation): AgentChatPatchOperation {
        if (operation.op !== 'state') return operation;
        // The archive holds older history, whatever the provider believes it loaded.
        if (operation.state.truncated === false && this.history.size > 0)
            return this.withoutArchivedTurns({
                op: 'state',
                state: { ...operation.state, truncated: true },
            });
        if (!operation.state.turns) return operation;
        const { turns } = operation.state;
        let kept = turns;
        if (this.history.size > 0) {
            this.history.recordTurns(turns);
            const live = new Set(this.snapshot.items.map((item) => item.turnId));
            const activeTurnId =
                operation.state.activeTurnId === undefined
                    ? this.snapshot.activeTurnId
                    : operation.state.activeTurnId;
            kept = turns.filter(
                (turn) =>
                    !this.history.hasTurn(turn.id) || live.has(turn.id) || turn.id === activeTurnId,
            );
        }
        // A resumed history reports every turn; the projection's schema bounds them like its items.
        if (kept.length > MAX_AGENT_CHAT_ITEMS) kept = kept.slice(-MAX_AGENT_CHAT_ITEMS);
        return kept.length === turns.length
            ? operation
            : { op: 'state', state: { ...operation.state, turns: kept } };
    }

    /**
     * Drops the operations for items a replacement batch evicted again before any Client saw them. A Client applying
     * the rest never reaches the budget that evicted them, so the patch states the truncation the Server-side
     * projection reached.
     */
    private withoutEvictedItems(
        operations: readonly AgentChatPatchOperation[],
        evicted: ReadonlySet<string>,
    ): readonly AgentChatPatchOperation[] {
        if (evicted.size === 0) return operations;
        const live = new Set(this.snapshot.items.map((item) => item.id));
        const kept = operations.filter((operation) => {
            const id =
                operation.op === 'upsertItem'
                    ? operation.item.id
                    : operation.op === 'appendText'
                      ? operation.itemId
                      : undefined;
            return id === undefined || !evicted.has(id) || live.has(id);
        });
        return [...kept, { op: 'state', state: { truncated: this.snapshot.truncated } }];
    }

    /**
     * Re-inserts the `answered` notices a history replay does not carry: those this process holds and the ones saved
     * before a restart. A notice whose turn the replay no longer holds is deleted, but only from a replay that rebuilt
     * some history, so a transient empty read cannot erase them.
     */
    private carryNotices(
        operations: readonly AgentChatPatchOperation[],
    ): readonly AgentChatPatchOperation[] {
        const { answeredNotices } = this.options;
        const entries = answeredNoticeEntries([...this.replacedItems, ...this.snapshot.items]);
        const known = new Set(entries.map((entry) => entry.notice.id));
        const stored = answeredNotices?.load() ?? [];
        for (const entry of stored) if (!known.has(entry.notice.id)) entries.push(entry);
        const result = carryAnsweredNoticeEntries(entries, operations);
        const hasHistory = operations.some((operation) => operation.op === 'upsertItem');
        if (hasHistory) answeredNotices?.remove(result.dropped);
        return result.operations;
    }

    /**
     * Saves each `answered` notice that enters the Chat live, with the item it follows (the newest item, since a live
     * upsert appends).
     */
    private persistNewNotices(
        operations: readonly AgentChatPatchOperation[],
    ): readonly AgentChatPatchOperation[] {
        const { answeredNotices } = this.options;
        if (!answeredNotices) return operations;
        for (const operation of operations) {
            if (operation.op !== 'upsertItem') continue;
            const { item } = operation;
            if (item.type !== 'notice' || item.kind !== 'answered' || item.turnId === undefined)
                continue;
            if (this.snapshot.items.some((existing) => existing.id === item.id)) continue;
            answeredNotices.save(item, this.snapshot.items.at(-1)?.id);
        }
        return operations;
    }

    private labelIdleCompaction(
        operations: readonly AgentChatPatchOperation[],
    ): readonly AgentChatPatchOperation[] {
        if (this.idleCompactionUntil === undefined) return operations;
        if (Date.now() > this.idleCompactionUntil) {
            this.idleCompactionUntil = undefined;
            return operations;
        }
        return operations.map((operation) => {
            if (
                this.idleCompactionUntil === undefined ||
                operation.op !== 'upsertItem' ||
                operation.item.type !== 'notice'
            )
                return operation;
            const { item } = operation;
            // A failed idle compaction is Caxri's own request, not the user's command: a warning headed as such, with the
            // provider's reason alone ("Error during compaction: " repeats the heading).
            if (isCompactionFailureNotice(item)) {
                this.idleCompactionUntil = undefined;
                return {
                    ...operation,
                    item: {
                        ...item,
                        kind: 'warning' as const,
                        heading: { kind: 'event' as const, event: 'idleCompactionFailed' as const },
                        ...(item.message !== undefined && {
                            message: item.message.replace(/^Error(?: during compaction)?: /, ''),
                        }),
                    },
                };
            }
            if (item.kind !== 'compacted') return operation;
            this.idleCompactionUntil = undefined;
            return {
                ...operation,
                item: {
                    ...operation.item,
                    compaction: { ...operation.item.compaction, trigger: 'idle' as const },
                },
            };
        });
    }

    /**
     * Marks the path targets and the delegations of the command items in `operations`.
     */
    private stampTargets(
        operations: readonly AgentChatPatchOperation[],
    ): readonly AgentChatPatchOperation[] {
        const targeted = this.pathTargets.stamp(operations);
        return this.commandDelegations?.stamp(targeted) ?? targeted;
    }

    /**
     * Marks the delegated task pointers and the delivered settlement notices among the user messages in `operations`,
     * after the path targets and command delegations.
     */
    private stampDelegations(
        operations: readonly AgentChatPatchOperation[],
    ): readonly AgentChatPatchOperation[] {
        const tasks = stampDelegatedTasks(this.stampTargets(operations), (delegationId, redirect) =>
            this.options.delegatedTask(delegationId, redirect),
        );
        const { delegationNotice } = this.options;
        return delegationNotice ? stampDelegationNotices(tasks, delegationNotice) : tasks;
    }

    apply(operations: readonly AgentChatPatchOperation[]): void {
        if (operations.length === 0) return;
        const previousTasks = this.snapshot.tasks;
        const previousTurns = this.snapshot.turns;
        const isHistoryReplay = operations.some((operation) => operation.op === 'reset');
        const carried = observeUsageLimitWaits(
            isHistoryReplay ? this.carryNotices(operations) : this.persistNewNotices(operations),
            isHistoryReplay,
            this.options.usageLimitWaits,
        );
        const labeled = isHistoryReplay ? carried : this.labelIdleCompaction(carried);
        const timed = stampStoppedTurns(
            stampNewItems(this.snapshot, labeled, Date.now()),
            this.stops,
        );
        observeGuardStops(timed, isHistoryReplay, this.options.usageLimitWaits);
        const stamped = stampUsageContinuations(
            this.stampDelegations(timed),
            (turnId) => this.options.usageContinuedIn?.(turnId),
            (turnId) => this.options.usageLimitWaits?.stateOf(turnId),
        );
        if (isHistoryReplay) this.replacedItems = [];
        const isReplacement = stamped.some((operation) => operation.op === 'reset');
        const applied: AgentChatPatchOperation[] = [];
        /**
         * Items a replacement upserted and then evicted within the same batch. Clients never need them in their
         * projection, so they are left out of the patch: a resumed history of thousands of items reaches Clients as
         * only the part the projection keeps, and the rest waits in the archive for `agentChat.readHistory`.
         */
        const evictedInBatch = new Set<string>();
        const replaced = isReplacement
            ? chatHistoryIdentity(this.snapshot, this.history.ids())
            : undefined;
        let replacementState: { op: 'state'; state: { historyId: string } } | undefined;
        for (const original of stamped) {
            const operation = this.withoutArchivedTurns(original);
            const before = this.snapshot;
            this.snapshot = applyAgentChatOperation(before, operation);
            applied.push(operation);
            if (operation.op === 'reset') {
                this.history.clear();
                replacementState = { op: 'state', state: { historyId: randomUUID() } };
                this.snapshot = applyAgentChatOperation(this.snapshot, replacementState);
                applied.push(replacementState);
                continue;
            }
            for (const item of this.history.recordEviction(before, this.snapshot))
                if (isReplacement) evictedInBatch.add(item.id);
            // The provider loaded only part of its history; the rest is in its own record.
            if (original.op === 'state' && original.state.truncated === true)
                this.history.isIncomplete = true;
        }
        const keptHistoryId = replaced?.historyId;
        if (
            replaced &&
            keptHistoryId !== undefined &&
            replacementState &&
            isSameChatHistory(replaced, chatHistoryIdentity(this.snapshot, this.history.ids()))
        ) {
            replacementState.state.historyId = keptHistoryId;
            this.snapshot = { ...this.snapshot, historyId: keptHistoryId };
        }
        if (this.snapshot.tasks !== previousTasks) {
            this.logFinishedTasks(previousTasks ?? []);
            this.options.onTasksChanged?.(this.snapshot.tasks);
        }
        this.options.onApplied?.(applied, this.snapshot);
        if (!isHistoryReplay)
            observeNetworkRetries(applied, previousTurns, this.options.networkRetries);
        this.queued.push(...this.withoutEvictedItems(applied, evictedInBatch));
        this.scheduleFlush();
        this.options.onChange();
    }

    applyTask(taskId: string, operations: readonly AgentChatTaskPatchOperation[]): void {
        if (operations.length === 0) return;
        this.tasks.apply(taskId, operations);
        this.scheduleFlush();
    }

    /**
     * Emits queued operations as one patch. A Client whose copy is at `baseRevision` applies them; any other Client
     * re-reads. Called before every read so a snapshot never contains operations a later patch would apply again.
     */
    flush(): void {
        if (this.flushTimer) {
            clearTimeout(this.flushTimer);
            this.flushTimer = undefined;
        }
        const { terminalId } = this.options;
        while (this.queued.length > 0) {
            const operations = this.queued.splice(0, MAX_AGENT_CHAT_PATCH_OPERATIONS);
            const baseRevision = this.snapshot.revision;
            this.snapshot = { ...this.snapshot, revision: baseRevision + 1 };
            this.options.send({
                event: 'agentChat.patch',
                payload: { terminalId, baseRevision, revision: baseRevision + 1, operations },
            });
        }
        this.tasks.flush();
    }

    /**
     * Takes over what a restart replaced: the provider rebuilds history into this new projection, and Server Core's own
     * `answered` notices exist only in the replaced one.
     */
    adoptReplaced(previous: ChatProjection): void {
        this.replacedItems = previous.snapshot.items;
        this.stops = new Map(previous.stops);
    }

    /**
     * Records that `by` asked to stop the running turn, so it is labeled with who stopped it once it ends interrupted.
     */
    noteStopRequest(by: NonNullable<AgentChatTurn['stoppedBy']>): void {
        const { activeTurnId } = this.snapshot;
        if (activeTurnId) this.stops.set(activeTurnId, by);
    }

    /**
     * Records that idle compaction just asked the provider to compact, so the `compacted` notice that follows is
     * labeled `idle` instead of the `manual` the provider reports for a `/compact`. Providers report the notice in
     * different places within the turn (Claude Code may send it with no turn id), so the label is held for a bounded
     * window rather than tied to a turn: a compaction that failed must not label one the user starts much later.
     */
    noteIdleCompaction(now = Date.now()): void {
        this.idleCompactionUntil = now + IDLE_COMPACTION_LABEL_WINDOW_MS;
    }

    /**
     * Withdraws `noteIdleCompaction` when the provider refused the command, so a compaction the user or the provider
     * starts later is not labeled idle.
     */
    forgetIdleCompaction(): void {
        this.idleCompactionUntil = undefined;
    }

    /**
     * Drops pending patches so none reaches Clients after a replacement chain began. Returns the revision the next
     * projection of this Chat starts from.
     */
    retire(): number {
        if (this.flushTimer) clearTimeout(this.flushTimer);
        this.flushTimer = undefined;
        this.tasks.retire();
        return this.snapshot.revision + 1;
    }
}
