import type { AgentChatTaskPatchOperation, AgentChatTurn } from '@caxri/protocol';
import { MAX_AGENT_CHAT_OUTPUT_LENGTH, MAX_AGENT_CHAT_TASKS } from '@caxri/protocol';

import { clip, stringField, tail } from '../../../chat-items';
import type { AgentChatSessionHost, ChatTaskHistory } from '../../../chat-provider';
import type { ChatTaskList } from '../../../tasks/task-list';
import type { AcpToolCall } from '../../acp/items';
import { acpContentText } from '../../acp/items';
import {
    antigravityBackgroundTaskId,
    antigravityCommandExitCode,
    antigravityCommandOutput,
    isAntigravityCommandCanceledTermination,
    isAntigravityManageTaskKill,
} from '../tools';
import { antigravityTaskLogPath, emptyFileTail, readAppendedText } from './brain-files';
import type { LiveExecuteCall, PendingTranscriptShell, TrackedShell } from './shell-records';
import {
    matchUnlinkedByCommand,
    readAntigravityShellLogHistory,
    shellItemStatus,
    shellTitleAndCommand,
} from './shell-records';
import type { ParentTranscriptDirective } from './transcript';
import { extractAntigravityTaskKey } from './transcript';

/**
 * Tracks Antigravity (`agy acp`) background shell commands (`run_command`) by combining live ACP handoff signals
 * (daemons, explicit background-task placeholders, and commands still `in_progress` once assistant output resumes) with
 * parent `transcript.jsonl` directives and incremental tailing of `.system_generated/tasks/task-<N>.log`.
 *
 * Precedent: Orca `acp-tool-background-handoff.ts` and `antigravity-task-kill.ts` for ACP in-turn execute handoff and
 * `manage_task(kill)` termination pairing; T3 Code `AntigravityChildWork.ts` for reading background task lifecycle from
 * `transcript.jsonl`.
 */

const MAX_PENDING_TRANSCRIPT_SHELLS = 64;

export interface AntigravityShellTasksOptions {
    host: Pick<AgentChatSessionHost, 'apply' | 'applyTask' | 'read'>;
    list: ChatTaskList;
    brainDirectory: string;
    now: () => number;
    onReleaseTurnHold?: (callId: string) => void;
}

function nonEmptyString(value: string | undefined): string | undefined {
    return value && value.length > 0 ? value : undefined;
}

export class AntigravityShellTasks {
    private readonly liveCalls = new Map<string, LiveExecuteCall>();

    private readonly shells = new Map<string, TrackedShell>();

    private readonly diskKeyToId = new Map<string, string>();

    private readonly pendingTranscriptShells: PendingTranscriptShell[] = [];

    private readonly pendingNonShellSteps = new Set<number>();

    /**
     * Call IDs whose held turn waits until `pollLogs` reads the initial disk log output, so Clients receiving the
     * immediately flushed turn completion patch already see the task's output.
     */
    private readonly pendingReleaseHolds = new Set<string>();

    /**
     * Completed `manage_task(Action: "kill")` calls without a matched task id; paired with the next matching
     * signal/cancel `run_command` termination in the same turn (Orca `PendingAgentTaskKills`).
     */
    private pendingAgentKills = 0;

    constructor(private readonly options: AntigravityShellTasksOptions) {}

    private evictIfNeeded(): void {
        if (this.shells.size < MAX_AGENT_CHAT_TASKS) return;
        const victim = this.shells.values().find((entry) => entry.status !== 'running');
        if (!victim) return;
        this.shells.delete(victim.id);
        if (victim.diskTaskKey && this.diskKeyToId.get(victim.diskTaskKey) === victim.id)
            this.diskKeyToId.delete(victim.diskTaskKey);
    }

    private publish(shell: TrackedShell): void {
        const { title, command } = shellTitleAndCommand(shell.command, shell.summary);
        this.options.list.upsert(shell.id, {
            kind: 'shell',
            title,
            ...(command && { command }),
            ...(shell.itemId && { itemId: shell.itemId }),
            status: shell.status,
            isBackground: true,
            canStop: false,
            startedAt: shell.startedAt,
            ...(shell.exitSummary && { summary: shell.exitSummary }),
            ...(shell.durationMs !== undefined && { usage: { durationMs: shell.durationMs } }),
        });
    }

    private syncTimelineItem(shell: TrackedShell): void {
        if (!shell.itemId || shell.status === 'running') return;
        const item = this.options.host
            .read()
            .items.find((candidate) => candidate.id === shell.itemId);
        if (item?.type !== 'command' || item.status !== 'running') return;
        this.options.host.apply([
            { op: 'upsertItem', item: { ...item, status: shellItemStatus(shell.status) } },
        ]);
    }

    private scheduleReleaseTurnHold(shell: TrackedShell): void {
        if (!shell.itemId) return;
        if (shell.hasDiskLog) this.pendingReleaseHolds.add(shell.itemId);
        else this.options.onReleaseTurnHold?.(shell.itemId);
    }

    private flushPendingReleaseHolds(): void {
        if (this.pendingReleaseHolds.size === 0) return;
        const callIds = [...this.pendingReleaseHolds];
        this.pendingReleaseHolds.clear();
        for (const callId of callIds) this.options.onReleaseTurnHold?.(callId);
    }

    private seedProjection(shell: TrackedShell): void {
        const item = shell.itemId
            ? this.options.host.read().items.find((candidate) => candidate.id === shell.itemId)
            : undefined;
        const initialOutput =
            item?.type === 'command' && item.output
                ? tail(item.output, MAX_AGENT_CHAT_OUTPUT_LENGTH)
                : '';
        this.options.host.applyTask(shell.id, [{ op: 'state', state: { output: initialOutput } }]);
    }

    private ensureFromLiveCall(
        live: LiveExecuteCall,
        options: { isConfirmedBackground: boolean; diskTaskKey?: string; hasDiskLog?: boolean },
    ): TrackedShell {
        let shell = this.shells.get(live.callId);
        let isNew = false;
        if (!shell) {
            this.evictIfNeeded();
            isNew = true;
            shell = {
                id: live.callId,
                itemId: live.callId,
                ...(live.turnId && { turnId: live.turnId }),
                command: live.command,
                ...(live.summary && { summary: live.summary }),
                status: 'running',
                startedAt: live.startedAt,
                isConfirmedBackground: options.isConfirmedBackground,
                hasDiskLog: Boolean(options.hasDiskLog),
                hasStreamedDiskLog: false,
                logTail: emptyFileTail(),
                needsFinalDrain: false,
                pendingKill: false,
            };
            this.shells.set(shell.id, shell);
        } else {
            if (options.isConfirmedBackground) shell.isConfirmedBackground = true;
            if (options.hasDiskLog) shell.hasDiskLog = true;
            if (live.summary && !shell.summary) shell.summary = live.summary;
            if (live.command && !shell.command) shell.command = live.command;
        }
        if (options.diskTaskKey && !shell.diskTaskKey) {
            shell.diskTaskKey = options.diskTaskKey;
            this.diskKeyToId.set(options.diskTaskKey, shell.id);
        }
        this.publish(shell);
        if (isNew) this.seedProjection(shell);
        return shell;
    }

    private takePendingTranscriptShell(
        stepIndex: number | undefined,
    ): PendingTranscriptShell | undefined {
        if (this.pendingTranscriptShells.length === 0) return undefined;
        if (stepIndex !== undefined) {
            const exact = this.pendingTranscriptShells.findIndex(
                (entry) => entry.expectedStepIndex === stepIndex,
            );
            if (exact !== -1) return this.pendingTranscriptShells.splice(exact, 1)[0];
        }
        return this.pendingTranscriptShells.shift();
    }

    private settleShell(
        shell: TrackedShell,
        status: 'completed' | 'failed' | 'stopped',
        details: { exitCode?: number; durationMs?: number; acpOutput?: string } = {},
    ): void {
        if (shell.status !== 'running') return;
        shell.status = status;
        if (details.durationMs !== undefined) shell.durationMs = details.durationMs;
        if (status === 'failed' && details.exitCode !== undefined && details.exitCode !== 0) {
            shell.exitSummary = `Exited with code ${details.exitCode}`;
        }
        if (shell.diskTaskKey && shell.hasDiskLog) shell.needsFinalDrain = true;
        if (!shell.hasStreamedDiskLog && details.acpOutput) {
            const bounded = tail(details.acpOutput, MAX_AGENT_CHAT_OUTPUT_LENGTH);
            this.options.host.applyTask(shell.id, [
                {
                    op: 'state',
                    state: {
                        output: bounded,
                        ...(details.acpOutput.length > bounded.length && { truncated: true }),
                    },
                },
            ]);
        }
        this.publish(shell);
        this.syncTimelineItem(shell);
    }

    private handleShellStarted(
        rootSessionId: string,
        directive: Extract<ParentTranscriptDirective, { kind: 'shellStarted' }>,
    ): void {
        if (
            directive.conversationId &&
            directive.conversationId.toLowerCase() !== rootSessionId.toLowerCase()
        ) {
            return;
        }
        if (
            directive.stepIndex !== undefined &&
            this.pendingNonShellSteps.delete(directive.stepIndex)
        ) {
            return;
        }
        const pending = this.takePendingTranscriptShell(directive.stepIndex);
        const command = nonEmptyString(pending?.command) ?? directive.description ?? '';
        const existingId = this.diskKeyToId.get(directive.taskKey);
        if (existingId) {
            const existing = this.shells.get(existingId);
            if (existing) {
                existing.isConfirmedBackground = true;
                if (directive.hasLog) existing.hasDiskLog = true;
                if (!existing.summary && pending?.summary) existing.summary = pending.summary;
                if (command && !existing.command) existing.command = command;
                this.publish(existing);
                this.scheduleReleaseTurnHold(existing);
            }
            return;
        }

        const unlinkedLive = this.liveCalls
            .values()
            .filter((live) => !this.shells.get(live.callId)?.diskTaskKey)
            .toArray();
        const matchedLive = matchUnlinkedByCommand(unlinkedLive, command);
        if (matchedLive) {
            const shell = this.ensureFromLiveCall(
                {
                    ...matchedLive,
                    command: matchedLive.command || command,
                    ...(matchedLive.summary
                        ? { summary: matchedLive.summary }
                        : pending?.summary && { summary: pending.summary }),
                },
                {
                    isConfirmedBackground: true,
                    diskTaskKey: directive.taskKey,
                    hasDiskLog: directive.hasLog,
                },
            );
            this.scheduleReleaseTurnHold(shell);
            return;
        }

        const unlinkedShells = this.shells
            .values()
            .filter((entry) => !entry.diskTaskKey && entry.status === 'running')
            .toArray();
        const matchedShell = matchUnlinkedByCommand(unlinkedShells, command);
        if (matchedShell) {
            matchedShell.diskTaskKey = directive.taskKey;
            matchedShell.isConfirmedBackground = true;
            if (directive.hasLog) matchedShell.hasDiskLog = true;
            if (!matchedShell.summary && pending?.summary) matchedShell.summary = pending.summary;
            this.diskKeyToId.set(directive.taskKey, matchedShell.id);
            this.publish(matchedShell);
            this.scheduleReleaseTurnHold(matchedShell);
            return;
        }

        if (!pending && !directive.hasLog) return;
        this.evictIfNeeded();
        const standaloneId = clip(`${rootSessionId}/${directive.taskKey}`, 200);
        const created: TrackedShell = {
            id: standaloneId,
            command,
            ...(pending?.summary && { summary: pending.summary }),
            status: 'running',
            startedAt: this.options.now(),
            isConfirmedBackground: true,
            diskTaskKey: directive.taskKey,
            hasDiskLog: directive.hasLog,
            hasStreamedDiskLog: false,
            logTail: emptyFileTail(),
            needsFinalDrain: false,
            pendingKill: false,
        };
        this.shells.set(created.id, created);
        this.diskKeyToId.set(directive.taskKey, created.id);
        this.publish(created);
        this.seedProjection(created);
    }

    hasActiveWork(): boolean {
        if (this.liveCalls.size > 0) return true;
        return this.shells
            .values()
            .some((shell) => shell.status === 'running' || shell.needsFinalDrain);
    }

    onToolCall(call: AcpToolCall, turnId: string | undefined, rootSessionId?: string): boolean {
        if (isAntigravityManageTaskKill(call)) {
            const taskKey = extractAntigravityTaskKey(stringField(call.rawInput.TaskId));
            if (taskKey) {
                const targetId = this.diskKeyToId.get(taskKey);
                const target = targetId ? this.shells.get(targetId) : undefined;
                if (target) target.pendingKill = true;
            }
            if (!taskKey && call.status === 'completed') this.pendingAgentKills += 1;
            return true;
        }

        if (call.kind !== 'execute' && call.toolName !== 'run_command') return false;

        if (call.status === 'pending' || call.status === 'in_progress') {
            const command = stringField(call.rawInput.CommandLine) ?? call.title;
            const summary = stringField(call.rawInput.toolSummary);
            const isDaemon = call.rawInput.IsDaemon === true;
            const existing = this.liveCalls.get(call.id);
            const live: LiveExecuteCall = {
                callId: call.id,
                command: nonEmptyString(command) ?? existing?.command ?? '',
                ...(summary ? { summary } : existing?.summary && { summary: existing.summary }),
                isDaemon: isDaemon || existing?.isDaemon === true,
                ...(turnId ? { turnId } : existing?.turnId && { turnId: existing.turnId }),
                startedAt: existing?.startedAt ?? this.options.now(),
            };
            this.liveCalls.set(call.id, live);

            const bgTaskId = antigravityBackgroundTaskId(call, rootSessionId);
            const diskTaskKey = extractAntigravityTaskKey(bgTaskId);
            if (bgTaskId !== undefined || live.isDaemon) {
                this.ensureFromLiveCall(live, {
                    isConfirmedBackground: true,
                    ...(diskTaskKey && { diskTaskKey, hasDiskLog: true }),
                });
            }
            return call.status === 'in_progress';
        }

        this.liveCalls.delete(call.id);
        const shell = this.shells.get(call.id);
        if (!shell) return false;

        const exitCode = antigravityCommandExitCode(call);
        const output = antigravityCommandOutput(call) ?? acpContentText(call.content);
        const matchesPendingKill =
            !shell.pendingKill &&
            this.pendingAgentKills > 0 &&
            isAntigravityCommandCanceledTermination(call, exitCode);
        if (matchesPendingKill) this.pendingAgentKills -= 1;
        const status: 'completed' | 'failed' | 'stopped' =
            matchesPendingKill || shell.pendingKill
                ? 'stopped'
                : call.status === 'failed' || (exitCode !== undefined && exitCode !== 0)
                  ? 'failed'
                  : 'completed';
        this.settleShell(shell, status, {
            ...(exitCode !== undefined && { exitCode }),
            ...(output && { acpOutput: output }),
        });
        return shell.needsFinalDrain;
    }

    onAssistantProgress(): boolean {
        let isPromoted = false;
        for (const live of this.liveCalls.values()) {
            if (this.shells.has(live.callId)) continue;
            this.ensureFromLiveCall(live, { isConfirmedBackground: live.isDaemon });
            isPromoted = true;
        }
        return isPromoted;
    }

    applyDirective(rootSessionId: string, directive: ParentTranscriptDirective): boolean {
        switch (directive.kind) {
            case 'clearPendingLabels': {
                this.pendingTranscriptShells.length = 0;
                this.pendingNonShellSteps.clear();
                return false;
            }
            case 'pendingShell': {
                if (this.pendingTranscriptShells.length >= MAX_PENDING_TRANSCRIPT_SHELLS)
                    this.pendingTranscriptShells.shift();
                this.pendingTranscriptShells.push({
                    command: directive.command,
                    ...(directive.summary && { summary: directive.summary }),
                    isDaemon: directive.isDaemon,
                    ...(directive.expectedStepIndex !== undefined && {
                        expectedStepIndex: directive.expectedStepIndex,
                    }),
                });
                return true;
            }
            case 'pendingNonShellTask': {
                if (directive.expectedStepIndex !== undefined)
                    this.pendingNonShellSteps.add(directive.expectedStepIndex);
                return true;
            }
            case 'killShell': {
                const existingId = this.diskKeyToId.get(directive.taskKey);
                const shell = existingId ? this.shells.get(existingId) : undefined;
                if (shell) shell.pendingKill = true;
                return true;
            }
            case 'shellStarted': {
                this.handleShellStarted(rootSessionId, directive);
                return true;
            }
            case 'shellSettled': {
                if (
                    directive.conversationId &&
                    directive.conversationId.toLowerCase() !== rootSessionId.toLowerCase()
                ) {
                    return true;
                }
                const targetId = this.diskKeyToId.get(directive.taskKey);
                const shell = targetId ? this.shells.get(targetId) : undefined;
                if (!shell) return true;
                const status = shell.pendingKill ? 'stopped' : directive.status;
                if (shell.itemId) this.liveCalls.delete(shell.itemId);
                this.settleShell(shell, status, {
                    ...(directive.exitCode !== undefined && { exitCode: directive.exitCode }),
                    ...(directive.durationMs !== undefined && { durationMs: directive.durationMs }),
                });
                return true;
            }
            case 'stopAll': {
                this.liveCalls.clear();
                for (const shell of this.shells.values()) {
                    if (shell.status === 'running') this.settleShell(shell, 'stopped');
                }
                return false;
            }
            default: {
                return false;
            }
        }
    }

    async pollLogs(rootSessionId: string, isClosed: () => boolean): Promise<void> {
        const targets = this.shells
            .values()
            .filter(
                (shell): shell is TrackedShell & { diskTaskKey: string } =>
                    Boolean(shell.diskTaskKey) &&
                    shell.hasDiskLog &&
                    (shell.status === 'running' || shell.needsFinalDrain),
            )
            .toArray();
        if (targets.length === 0) {
            this.flushPendingReleaseHolds();
            return;
        }

        const reads = await Promise.all(
            targets.map(async (shell) => ({
                shell,
                result: await readAppendedText(
                    antigravityTaskLogPath(
                        this.options.brainDirectory,
                        rootSessionId,
                        shell.diskTaskKey,
                    ),
                    shell.logTail,
                ),
            })),
        );
        if (isClosed()) {
            this.pendingReleaseHolds.clear();
            return;
        }

        for (const { shell, result } of reads) {
            if (result.status === 'ok' && (result.delta.length > 0 || result.reset)) {
                const bounded = tail(result.delta, MAX_AGENT_CHAT_OUTPUT_LENGTH);
                const isTruncated = result.delta.length > bounded.length;
                const operations: AgentChatTaskPatchOperation[] = [];
                if (result.reset || !shell.hasStreamedDiskLog) {
                    operations.push({
                        op: 'state',
                        state: { output: bounded, ...(isTruncated && { truncated: true }) },
                    });
                } else if (bounded.length > 0) {
                    operations.push({ op: 'appendOutput', delta: bounded });
                    if (isTruncated) operations.push({ op: 'state', state: { truncated: true } });
                }
                shell.hasStreamedDiskLog = true;
                if (operations.length > 0) this.options.host.applyTask(shell.id, operations);
            }
            const isDrained = shell.logTail.offset >= shell.logTail.size;
            if (shell.needsFinalDrain && (isDrained || result.status === 'missing'))
                shell.needsFinalDrain = false;
        }
        this.flushPendingReleaseHolds();
    }

    onTurnFinished(turnId: string, status: AgentChatTurn['status']): ReadonlySet<string> {
        this.pendingAgentKills = 0;
        const kept = new Set<string>();
        for (const shell of this.shells.values()) {
            if (shell.turnId !== turnId || shell.status !== 'running') continue;
            if (status === 'interrupted' && !shell.isConfirmedBackground) {
                if (shell.itemId) this.liveCalls.delete(shell.itemId);
                this.settleShell(shell, 'stopped');
                continue;
            }
            if (shell.itemId) kept.add(shell.itemId);
        }
        return kept;
    }

    async readTaskHistory(
        rootSessionId: string | undefined,
        taskId: string,
    ): Promise<ChatTaskHistory | undefined> {
        const tracked = this.shells.get(taskId);
        const fromDisk = await readAntigravityShellLogHistory({
            brainDirectory: this.options.brainDirectory,
            rootSessionId,
            taskId,
            trackedDiskTaskKey: tracked?.diskTaskKey,
        });
        if (fromDisk) return fromDisk;
        if (tracked?.itemId) {
            const item = this.options.host
                .read()
                .items.find((candidate) => candidate.id === tracked.itemId);
            if (item?.type === 'command') {
                return {
                    taskId,
                    operations: [
                        {
                            op: 'state',
                            state: { output: tail(item.output, MAX_AGENT_CHAT_OUTPUT_LENGTH) },
                        },
                    ],
                };
            }
        }
        if (tracked?.status === 'running') {
            return { taskId, operations: [{ op: 'state', state: { output: '' } }] };
        }
        return undefined;
    }

    stopAll(): void {
        this.liveCalls.clear();
        this.pendingReleaseHolds.clear();
        this.pendingAgentKills = 0;
        for (const shell of this.shells.values()) {
            if (shell.status === 'running') shell.status = 'stopped';
            shell.needsFinalDrain = false;
        }
    }
}
