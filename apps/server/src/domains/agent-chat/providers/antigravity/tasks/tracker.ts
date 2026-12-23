import type { AgentChatTurn } from '@caxri/protocol';

import type { AgentChatSessionHost, ChatTaskHistory } from '../../../chat-provider';
import { ChatTaskList } from '../../../tasks/task-list';
import type { AcpToolCall } from '../../acp/items';
import type { FileStatStamp, FileTail } from './brain-files';
import {
    antigravitySwarmMembersPath,
    antigravityTranscriptPath,
    emptyFileTail,
    isSafeAntigravityConversationId,
    listAntigravitySubagentIds,
    readAntigravitySubagentMetadata,
    readAntigravitySwarmMembers,
    readAppendedLines,
    readTranscriptHistoryLines,
    seedFileTailAtEnd,
} from './brain-files';
import { AntigravityChildRoster, subagentMetaAgentType, subagentMetaLabel } from './roster';
import { AntigravityShellTasks } from './shells';
import type { ParentTranscriptDirective } from './transcript';
import {
    decodeChildTranscriptLines,
    parseParentTranscriptEntry,
    parseTranscriptLine,
} from './transcript';

/**
 * Tracks Antigravity (`agy acp`) subagents, Swarm workers, and background shell commands by combining live ACP signals
 * with local `.system_generated/` metadata, `logs/transcript.jsonl`, and `tasks/task-<N>.log` tails, then projecting
 * them onto Caxri's `AgentChatSnapshot.tasks` and per-task projections.
 *
 * Inspired by Orca's Antigravity child-session observer and in-turn background handoff: `agy acp` emits no structured
 * ACP task stream, while the CLI writes plain JSON metadata, JSONL transcripts, and background shell logs under
 * `brain/<conversationId>/.system_generated/`. All reads are bounded and fail-open so a future CLI layout change
 * degrades silently without affecting the main Chat.
 */

const DEFAULT_ACTIVE_POLL_MS = 1_000;
const DEFAULT_IDLE_SWARM_POLL_MS = 3_000;
const DEFAULT_TRIGGER_WINDOW_MS = 20_000;
const MAX_PENDING_LABELS = 64;

const CHILD_TRIGGER_TOOLS = new Set([
    'invoke_subagent',
    'manage_subagents',
    'post_message',
    'run_workflow',
    'send_message',
    'swarm',
    'swarm_wait',
]);

interface PendingLabel {
    label: string;
    expectedStepIndex?: number;
}

export interface AntigravityTasksOptions {
    host: Pick<AgentChatSessionHost, 'apply' | 'applyTask' | 'read'>;
    brainDirectory: string;
    activePollMs?: number;
    idleSwarmPollMs?: number;
    triggerWindowMs?: number;
    now?: () => number;
    onReleaseTurnHold?: (callId: string) => void;
}

export class AntigravityTasks {
    private readonly roster: AntigravityChildRoster;

    private readonly shells: AntigravityShellTasks;

    private readonly pendingLabels: PendingLabel[] = [];

    private readonly parentTail: FileTail = emptyFileTail();

    private swarmStat: FileStatStamp | undefined;

    private rootSessionId: string | undefined;

    private isClosed = false;

    private triggerUntil = 0;

    private timer: ReturnType<typeof setTimeout> | undefined;

    private timerDueAt = 0;

    private inFlight: Promise<void> | undefined;

    private seeding: Promise<void> | undefined;

    private pollQueued = false;

    private readonly activePollMs: number;

    private readonly idleSwarmPollMs: number;

    private readonly triggerWindowMs: number;

    private readonly now: () => number;

    constructor(private readonly options: AntigravityTasksOptions) {
        this.activePollMs = options.activePollMs ?? DEFAULT_ACTIVE_POLL_MS;
        this.idleSwarmPollMs = options.idleSwarmPollMs ?? DEFAULT_IDLE_SWARM_POLL_MS;
        this.triggerWindowMs = options.triggerWindowMs ?? DEFAULT_TRIGGER_WINDOW_MS;
        this.now = options.now ?? (() => Date.now());
        const list = new ChatTaskList(options.host);
        this.roster = new AntigravityChildRoster(list, this.now);
        this.shells = new AntigravityShellTasks({
            host: options.host,
            list,
            brainDirectory: options.brainDirectory,
            now: this.now,
            ...(options.onReleaseTurnHold && { onReleaseTurnHold: options.onReleaseTurnHold }),
        });
    }

    private closed(): boolean {
        return this.isClosed;
    }

    private async seedAndKickoff(sessionId: string, isResumed: boolean): Promise<void> {
        try {
            if (isResumed) await this.seedResumedState(sessionId);
        } finally {
            this.seeding = undefined;
        }
        if (!this.isClosed) await this.pollNow();
    }

    private async seedResumedState(sessionId: string): Promise<void> {
        await seedFileTailAtEnd(
            antigravityTranscriptPath(this.options.brainDirectory, sessionId),
            this.parentTail,
        );
        const entries = await this.roster.readResumedSubagents(
            this.options.brainDirectory,
            sessionId,
        );
        if (this.isClosed) return;
        for (const entry of entries) this.roster.seedRetired(entry.id, entry);
    }

    private async runSerializedPoll(): Promise<void> {
        try {
            await this.runPoll();
        } finally {
            this.inFlight = undefined;
            if (this.pollQueued && !this.isClosed) {
                this.pollQueued = false;
                void this.pollNow();
            } else {
                this.scheduleNext();
            }
        }
    }

    private clearTimer(): void {
        if (this.timer === undefined) {
            return;
        }

        clearTimeout(this.timer);
        this.timer = undefined;
        this.timerDueAt = 0;
    }

    private scheduleNext(): void {
        if (this.isClosed || !this.rootSessionId) {
            this.clearTimer();
            return;
        }
        const now = this.now();
        const hasActive =
            this.shells.hasActiveWork() ||
            this.roster
                .values()
                .some((child) => child.status === 'running' || child.needsFinalDrain);
        const hasIdleSwarm = this.roster.values().some((child) => child.isSwarmIdle);
        const delay =
            hasActive || now < this.triggerUntil
                ? this.activePollMs
                : hasIdleSwarm
                  ? this.idleSwarmPollMs
                  : undefined;
        if (delay === undefined) {
            this.clearTimer();
            return;
        }
        const dueAt = now + delay;
        if (this.timer !== undefined && this.timerDueAt <= dueAt) return;
        this.clearTimer();
        this.timerDueAt = dueAt;
        this.timer = setTimeout(() => {
            this.timer = undefined;
            this.timerDueAt = 0;
            void this.pollNow();
        }, delay);
        this.timer.unref();
    }

    private async runPoll(): Promise<void> {
        const rootSessionId = this.rootSessionId;
        if (!rootSessionId || this.closed()) return;

        await this.pollParentTranscript(rootSessionId);
        if (this.closed()) return;

        await this.pollSubagentDirectory(rootSessionId);
        if (this.closed()) return;

        await this.pollSwarmMembers(rootSessionId);
        if (this.closed()) return;

        await this.pollChildTranscripts();
        if (this.closed()) return;

        await this.shells.pollLogs(rootSessionId, () => this.closed());
    }

    private async pollParentTranscript(rootSessionId: string): Promise<void> {
        const transcriptPath = antigravityTranscriptPath(
            this.options.brainDirectory,
            rootSessionId,
        );
        const { lines, status } = await readAppendedLines(transcriptPath, this.parentTail);
        if (status !== 'ok' || lines.length === 0) return;

        const directives: ParentTranscriptDirective[] = [];
        for (const line of lines) {
            const entry = parseTranscriptLine(line);
            if (!entry) continue;
            directives.push(...parseParentTranscriptEntry(entry));
        }

        const spawnedIds = [
            ...new Set(
                directives
                    .filter(
                        (
                            directive,
                        ): directive is Extract<ParentTranscriptDirective, { kind: 'spawned' }> =>
                            directive.kind === 'spawned' && directive.id !== rootSessionId,
                    )
                    .map((directive) => directive.id),
            ),
        ];
        const metaEntries = await Promise.all(
            spawnedIds.map(
                async (id) =>
                    [
                        id,
                        await readAntigravitySubagentMetadata(
                            this.options.brainDirectory,
                            rootSessionId,
                            id,
                        ),
                    ] as const,
            ),
        );
        if (this.isClosed) return;
        const prefetchedMeta = new Map(metaEntries);

        for (const directive of directives) {
            this.applyDirective(rootSessionId, directive, prefetchedMeta);
        }
    }

    private applyDirective(
        rootSessionId: string,
        directive: ParentTranscriptDirective,
        prefetchedMeta: ReadonlyMap<
            string,
            Awaited<ReturnType<typeof readAntigravitySubagentMetadata>>
        >,
    ): void {
        if (this.shells.applyDirective(rootSessionId, directive)) return;
        switch (directive.kind) {
            case 'clearPendingLabels': {
                this.pendingLabels.length = 0;
                return;
            }
            case 'pendingLabel': {
                if (this.pendingLabels.length >= MAX_PENDING_LABELS) this.pendingLabels.shift();
                this.pendingLabels.push({
                    label: directive.label,
                    ...(directive.expectedStepIndex !== undefined && {
                        expectedStepIndex: directive.expectedStepIndex,
                    }),
                });
                return;
            }
            case 'spawned': {
                if (directive.id === rootSessionId) return;
                const label = this.takePendingLabel(directive.stepIndex);
                const meta = prefetchedMeta.get(directive.id);
                const metaLabel =
                    meta && meta !== 'unchanged' ? subagentMetaLabel(meta) : undefined;
                const agentType =
                    meta && meta !== 'unchanged' ? subagentMetaAgentType(meta) : 'subagent';
                const child = this.roster.ensure(
                    directive.id,
                    'subagent',
                    metaLabel ?? label ?? 'Subagent',
                    agentType,
                    'running',
                );
                if (child) {
                    if (meta && meta !== 'unchanged') child.metaStat = meta.stat;
                    if (meta && meta !== 'unchanged' && meta.killed) {
                        this.roster.markTerminal(child, 'stopped');
                    } else {
                        this.roster.publish(child);
                    }
                }
                return;
            }
            case 'childMessage': {
                const child = this.roster.get(directive.id);
                if (child?.kind === 'subagent') {
                    child.repliedToParent = true;
                    child.needsFinalDrain = true;
                }
                return;
            }
            case 'wake': {
                const child = this.roster.reopen(directive.id);
                if (child) {
                    child.status = 'running';
                    child.repliedToParent = false;
                    child.turnEnded = false;
                    child.needsFinalDrain = false;
                    child.isSwarmIdle = false;
                    this.roster.publish(child);
                }
                return;
            }
            case 'idle': {
                const child = this.roster.get(directive.id);
                if (child?.status === 'running') this.roster.markTerminal(child, 'completed');
                return;
            }
            case 'stopAll': {
                for (const child of this.roster.values()) {
                    if (child.status === 'running') this.roster.markTerminal(child, 'stopped');
                }
                return;
            }
            case 'stopIds': {
                for (const id of directive.ids) {
                    const child = this.roster.get(id);
                    if (child?.status === 'running') this.roster.markTerminal(child, 'stopped');
                }
                return;
            }
            default: {
                return;
            }
        }
    }

    private takePendingLabel(stepIndex: number | undefined): string | undefined {
        if (this.pendingLabels.length === 0) return undefined;
        if (stepIndex !== undefined) {
            const exact = this.pendingLabels.findIndex(
                (entry) => entry.expectedStepIndex === stepIndex,
            );
            if (exact !== -1) return this.pendingLabels.splice(exact, 1)[0]?.label;
        }
        return this.pendingLabels.shift()?.label;
    }

    private async pollSubagentDirectory(rootSessionId: string): Promise<void> {
        const ids = await listAntigravitySubagentIds(this.options.brainDirectory, rootSessionId);
        const candidates = ids.filter((id) => this.roster.has(id) || !this.roster.hasRetired(id));
        if (candidates.length === 0) return;

        const reads = await Promise.all(
            candidates.map(async (id) => ({
                id,
                meta: await readAntigravitySubagentMetadata(
                    this.options.brainDirectory,
                    rootSessionId,
                    id,
                    this.roster.get(id)?.metaStat,
                ),
            })),
        );
        if (this.isClosed) return;

        for (const { id, meta } of reads) {
            if (!meta || meta === 'unchanged') continue;
            const existing = this.roster.get(id);
            if (existing) {
                existing.metaStat = meta.stat;
                const updatedTitle = subagentMetaLabel(meta);
                if (updatedTitle && existing.kind === 'subagent') existing.title = updatedTitle;
                if (meta.killed && existing.status === 'running') {
                    this.roster.markTerminal(existing, 'stopped');
                }
                continue;
            }
            if (meta.killed) continue;
            const title = subagentMetaLabel(meta) ?? 'Subagent';
            const agentType = subagentMetaAgentType(meta);
            const child = this.roster.ensure(id, 'subagent', title, agentType, 'running');
            if (child) {
                child.metaStat = meta.stat;
                this.roster.publish(child);
            }
        }
    }

    private async pollSwarmMembers(rootSessionId: string): Promise<void> {
        const membersPath = antigravitySwarmMembersPath(this.options.brainDirectory, rootSessionId);
        const result = await readAntigravitySwarmMembers(membersPath, this.swarmStat);
        if (!result || result === 'unchanged') return;
        this.swarmStat = result.stat;

        const relevant = result.members.filter(
            (member) =>
                member.id !== rootSessionId &&
                (this.roster.has(member.id) || member.state !== 'stopped'),
        );
        const killChecks = await Promise.all(
            relevant.map(async (member) => ({
                member,
                meta:
                    member.state === 'stopped'
                        ? undefined
                        : await readAntigravitySubagentMetadata(
                              this.options.brainDirectory,
                              rootSessionId,
                              member.id,
                              this.roster.get(member.id)?.metaStat,
                          ),
            })),
        );
        if (this.isClosed) return;

        for (const { member, meta } of killChecks) {
            this.roster.applySwarmMember(member, meta);
        }
    }

    private async pollChildTranscripts(): Promise<void> {
        const activeChildren = this.roster
            .values()
            .filter((child) => child.status === 'running' || child.needsFinalDrain)
            .toArray();
        if (activeChildren.length === 0) return;

        const reads = await Promise.all(
            activeChildren.map(async (child) => ({
                child,
                result: await readAppendedLines(
                    antigravityTranscriptPath(this.options.brainDirectory, child.id),
                    child.tail,
                ),
            })),
        );
        if (this.isClosed) return;

        for (const { child, result } of reads) {
            let isChanged = false;
            if (result.status === 'ok' && result.lines.length > 0) {
                const delta = decodeChildTranscriptLines(child.id, result.lines, child.stepCursor);
                child.stepCursor = delta.nextStepCursor;
                child.totalTokens += delta.addedTokens;
                child.toolUses += delta.addedToolUses;
                if (delta.model) child.model = delta.model;
                if (delta.lastToolName) child.lastToolName = delta.lastToolName;
                if (delta.summary) child.summary = delta.summary;
                if (delta.turnEnded !== undefined) child.turnEnded = delta.turnEnded;

                if (delta.items.length > 0) {
                    this.options.host.applyTask(
                        child.id,
                        delta.items.map((item) => ({ op: 'upsertItem', item })),
                    );
                }
                isChanged =
                    delta.items.length > 0 || delta.addedTokens > 0 || delta.addedToolUses > 0;
            }

            const isDrained =
                child.tail.remainder.length === 0 && child.tail.offset >= child.tail.size;
            if (child.needsFinalDrain && (isDrained || result.status === 'missing')) {
                child.needsFinalDrain = false;
            }
            if (
                isDrained &&
                child.repliedToParent &&
                child.turnEnded &&
                child.kind === 'subagent' &&
                child.status === 'running'
            ) {
                child.status = 'completed';
                child.needsFinalDrain = false;
                isChanged = true;
            }

            if (isChanged) this.roster.publish(child);
        }
    }

    /**
     * Begins observing `sessionId`. A resumed conversation skips already-written parent directives and seeds
     * pre-existing subagents as retired so only live or newly woken children appear as running.
     */
    start(sessionId: string, isResumed: boolean): void {
        if (this.isClosed || !isSafeAntigravityConversationId(sessionId)) return;
        this.rootSessionId = sessionId;
        this.seeding = this.seedAndKickoff(sessionId, isResumed);
    }

    /**
     * Notices a live ACP tool call that may spawn, wake, or stop a subagent, Swarm worker, or background shell.
     */
    onToolCall(call: AcpToolCall, turnId?: string): void {
        if (this.isClosed || !this.rootSessionId) return;
        const shouldPollShell = this.shells.onToolCall(call, turnId, this.rootSessionId);
        const name = call.toolName?.trim();
        const shouldPollChild = Boolean(name && CHILD_TRIGGER_TOOLS.has(name));
        if (!shouldPollShell && !shouldPollChild) return;
        this.triggerUntil = Math.max(this.triggerUntil, this.now() + this.triggerWindowMs);
        void this.pollNow();
    }

    /**
     * Promotes any still-running `run_command` to a background shell once assistant text or reasoning resumes.
     */
    onAssistantProgress(): void {
        if (this.isClosed || !this.rootSessionId) return;
        if (!this.shells.onAssistantProgress()) return;
        this.triggerUntil = Math.max(this.triggerUntil, this.now() + this.triggerWindowMs);
        void this.pollNow();
    }

    /**
     * Settles unconfirmed ACP-only shells on an interrupted turn and returns the timeline item ids of background shells
     * that outlive `turnId`.
     */
    onTurnFinished(turnId: string, status: AgentChatTurn['status']): ReadonlySet<string> {
        return this.shells.onTurnFinished(turnId, status);
    }

    /**
     * Triggers a single serialized poll cycle immediately; awaits any in-flight seed or poll first.
     */
    async pollNow(): Promise<void> {
        if (this.closed() || !this.rootSessionId) return;
        if (this.seeding) await this.seeding;
        if (this.closed() || !this.rootSessionId) return;
        if (this.inFlight) {
            this.pollQueued = true;
            await this.inFlight;
            return;
        }
        const run = this.runSerializedPoll();
        this.inFlight = run;
        await run;
    }

    /**
     * Reconstructs a background shell log or child conversation from disk when the live projection is absent or
     * evicted.
     */
    async readTaskHistory(taskId: string): Promise<ChatTaskHistory | undefined> {
        const shellHistory = await this.shells.readTaskHistory(this.rootSessionId, taskId);
        if (shellHistory) return shellHistory;
        if (!isSafeAntigravityConversationId(taskId)) return undefined;
        const filePath = antigravityTranscriptPath(this.options.brainDirectory, taskId);
        const raw = await readTranscriptHistoryLines(filePath);
        if (!raw) return undefined;
        const decoded = decodeChildTranscriptLines(taskId, raw.lines, 0);
        return {
            taskId,
            operations: [
                ...decoded.items.map((item) => ({ op: 'upsertItem' as const, item })),
                ...(raw.truncated ? [{ op: 'state' as const, state: { truncated: true } }] : []),
            ],
        };
    }

    /**
     * Stops polling and marks any still-running tasks as stopped when the provider process exits.
     */
    close(): void {
        if (this.isClosed) return;
        this.isClosed = true;
        this.clearTimer();
        this.shells.stopAll();
        this.roster.stopAll();
    }
}
