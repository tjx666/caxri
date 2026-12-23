import { Buffer } from 'node:buffer';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type {
    AgentChatItem,
    AgentChatPatchOperation,
    AgentChatSnapshot,
    AgentChatTaskPatchOperation,
} from '@caxri/protocol';
import { afterEach, describe, expect, it } from 'vitest';

import { AntigravityTasks } from '../index';

interface ShellHarness {
    brainDirectory: string;
    snapshot: AgentChatSnapshot;
    taskOutputs: Map<string, { output: string; truncated: boolean }>;
    releasedHolds: string[];
    tasks: AntigravityTasks;
    cleanup: () => Promise<void>;
}

async function createShellHarness(): Promise<ShellHarness> {
    const brainDirectory = await mkdtemp(join(tmpdir(), 'caxri-agy-shells-'));
    const snapshot: AgentChatSnapshot = {
        terminalId: 'term-1',
        status: 'ready',
        revision: 0,
        truncated: false,
        items: [],
        turns: [],
        requests: [],
    };
    const taskOutputs = new Map<string, { output: string; truncated: boolean }>();
    const releasedHolds: string[] = [];
    let nowValue = 1_000;
    const tasks = new AntigravityTasks({
        brainDirectory,
        activePollMs: 60_000,
        idleSwarmPollMs: 60_000,
        triggerWindowMs: 60_000,
        now: () => {
            nowValue += 100;
            return nowValue;
        },
        onReleaseTurnHold: (callId) => {
            releasedHolds.push(callId);
        },
        host: {
            read: () => snapshot,
            apply: (operations: AgentChatPatchOperation[]) => {
                for (const operation of operations) {
                    if (operation.op === 'state' && operation.state.tasks !== undefined) {
                        snapshot.tasks = operation.state.tasks;
                    } else if (operation.op === 'upsertItem') {
                        const existing = snapshot.items.findIndex(
                            (item) => item.id === operation.item.id,
                        );
                        if (existing === -1) snapshot.items.push(operation.item);
                        else snapshot.items[existing] = operation.item;
                    }
                }
            },
            applyTask: (taskId: string, operations: AgentChatTaskPatchOperation[]) => {
                const out = taskOutputs.get(taskId) ?? { output: '', truncated: false };
                for (const operation of operations) {
                    if (operation.op === 'appendOutput') {
                        out.output += operation.delta;
                    } else if (operation.op === 'state') {
                        if (operation.state.output !== undefined)
                            out.output = operation.state.output;
                        if (operation.state.truncated !== undefined)
                            out.truncated = operation.state.truncated;
                    }
                }
                taskOutputs.set(taskId, out);
            },
        },
    });
    return {
        brainDirectory,
        snapshot,
        taskOutputs,
        releasedHolds,
        tasks,
        cleanup: async () => {
            tasks.close();
            await rm(brainDirectory, { recursive: true, force: true });
        },
    };
}

async function writeTranscriptLines(
    brainDirectory: string,
    conversationId: string,
    lines: ReadonlyArray<Record<string, unknown>>,
): Promise<void> {
    const directory = join(brainDirectory, conversationId, '.system_generated', 'logs');
    await mkdir(directory, { recursive: true });
    const payload = `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`;
    await appendFile(join(directory, 'transcript.jsonl'), payload, 'utf8');
}

async function writeTaskLog(
    brainDirectory: string,
    rootId: string,
    taskKey: string,
    chunk: string | Buffer,
): Promise<void> {
    const directory = join(brainDirectory, rootId, '.system_generated', 'tasks');
    await mkdir(directory, { recursive: true });
    await appendFile(join(directory, `${taskKey}.log`), chunk);
}

describe('AntigravityTasks background shells', () => {
    const harnesses: ShellHarness[] = [];

    afterEach(async () => {
        const pending = [...harnesses];
        harnesses.length = 0;
        await Promise.all(pending.map((item) => item.cleanup()));
    });

    it('promotes a backgrounded run_command, releases turn hold, tails UTF-8 logs, and drains on exit', async () => {
        const harness = await createShellHarness();
        harnesses.push(harness);
        const rootId = 'root-shell-1';
        const callId = 'call-watch-1';

        const commandItem: AgentChatItem = {
            id: callId,
            turnId: 'turn-1',
            type: 'command',
            command: 'bun run watch-ci.ts',
            output: '',
            status: 'running',
        };
        harness.snapshot.items.push(commandItem);
        harness.tasks.start(rootId, false);
        await harness.tasks.pollNow();

        harness.tasks.onToolCall(
            {
                id: callId,
                title: 'bun run watch-ci.ts',
                toolName: 'run_command',
                kind: 'execute',
                status: 'in_progress',
                rawInput: {
                    CommandLine: 'bun run watch-ci.ts',
                },
                content: [],
            },
            'turn-1',
        );
        // Assistant starts replying while run_command is still in_progress -> immediate handoff.
        harness.tasks.onAssistantProgress();
        expect(harness.snapshot.tasks).toHaveLength(1);
        expect(harness.snapshot.tasks?.[0]).toMatchObject({
            id: callId,
            itemId: callId,
            kind: 'shell',
            title: 'bun run watch-ci.ts',
            status: 'running',
            isBackground: true,
            canStop: false,
        });

        // Transcript confirms task-10 -> deduplicates, upgrades title from toolSummary, releases turn hold, and starts log tailing.
        await writeTranscriptLines(harness.brainDirectory, rootId, [
            {
                step_index: 9,
                type: 'PLANNER_RESPONSE',
                tool_calls: [
                    {
                        name: 'run_command',
                        args: {
                            CommandLine: '"bun run watch-ci.ts"',
                            toolSummary: '"Watch CI status"',
                        },
                    },
                ],
            },
            {
                step_index: 10,
                type: 'GENERIC',
                status: 'RUNNING',
                content: [
                    `Tool is running as a background task with task id: ${rootId}/task-10`,
                    'Task Description: bun run watch-ci.ts',
                    `Task logs are available at: file:///Users/me/.gemini/antigravity-cli/brain/${rootId}/.system_generated/tasks/task-10.log`,
                ].join('\n'),
            },
        ]);
        // Split a 3-byte UTF-8 character across two reads to prove multibyte boundary handling.
        const utf8Full = Buffer.from('step 1: 中\n', 'utf8');
        await writeTaskLog(harness.brainDirectory, rootId, 'task-10', utf8Full.subarray(0, 10));
        await harness.tasks.pollNow();

        expect(harness.snapshot.tasks).toHaveLength(1);
        expect(harness.snapshot.tasks?.[0]).toMatchObject({
            id: callId,
            title: 'Watch CI status',
            command: 'bun run watch-ci.ts',
        });
        expect(harness.releasedHolds).toEqual([callId]);
        expect(harness.tasks.onTurnFinished('turn-1', 'completed').has(callId)).toBe(true);
        expect(harness.taskOutputs.get(callId)?.output).toBe('step 1: ');

        // Remaining UTF-8 bytes plus a keep-alive timeout alert (must remain running).
        await writeTaskLog(harness.brainDirectory, rootId, 'task-10', utf8Full.subarray(10));
        await writeTranscriptLines(harness.brainDirectory, rootId, [
            {
                step_index: 11,
                type: 'SYSTEM_MESSAGE',
                content: `[Message] sender=${rootId}/task-10 content=Background command is still running after 300s: bun run watch-ci.ts`,
            },
        ]);
        await harness.tasks.pollNow();
        expect(harness.snapshot.tasks?.[0]?.status).toBe('running');
        expect(harness.taskOutputs.get(callId)?.output).toBe('step 1: 中\n');

        // Final log line + SYSTEM_MESSAGE exit 0 -> final drain, completed status, timeline row synced.
        await writeTaskLog(harness.brainDirectory, rootId, 'task-10', 'all checks green\n');
        await writeTranscriptLines(harness.brainDirectory, rootId, [
            {
                step_index: 12,
                type: 'SYSTEM_MESSAGE',
                content: `[Message] sender=${rootId}/task-10 content=Task id "${rootId}/task-10" finished with result:\nDuration: 16s\nCommand exited with code 0.`,
            },
        ]);
        await harness.tasks.pollNow();

        expect(harness.snapshot.tasks?.[0]).toMatchObject({
            id: callId,
            status: 'completed',
            usage: { durationMs: 16_000 },
        });
        expect(harness.taskOutputs.get(callId)?.output).toBe('step 1: 中\nall checks green\n');
        expect(harness.snapshot.items[0]).toMatchObject({ id: callId, status: 'completed' });

        // On-demand history reconstruction works by both callId and canonical <rootId>/task-<N>.
        const byCall = await harness.tasks.readTaskHistory(callId);
        expect(byCall?.operations).toEqual([
            { op: 'state', state: { output: 'step 1: 中\nall checks green\n' } },
        ]);
        const byCanonical = await harness.tasks.readTaskHistory(`${rootId}/task-10`);
        expect(byCanonical?.operations).toEqual([
            { op: 'state', state: { output: 'step 1: 中\nall checks green\n' } },
        ]);
    });

    it('pairs manage_task(kill) with canceled ACP termination as stopped and ignores schedule/workflow tasks', async () => {
        const harness = await createShellHarness();
        harnesses.push(harness);
        const rootId = 'root-shell-2';
        const callId = 'call-kill-1';

        harness.tasks.start(rootId, false);
        await harness.tasks.pollNow();

        // Non-shell background tasks (schedule / run_workflow) never create fake shell entries.
        await writeTranscriptLines(harness.brainDirectory, rootId, [
            {
                step_index: 1,
                type: 'PLANNER_RESPONSE',
                tool_calls: [
                    { name: 'schedule', args: { DurationSeconds: 120 } },
                    { name: 'run_workflow', args: { Description: '"fan-out"' } },
                ],
            },
            {
                step_index: 2,
                type: 'GENERIC',
                content: `Tool is running as a background task with task id: ${rootId}/task-2\nTask Description: timer\nTask logs are available at: file:///tmp/task-2.log`,
            },
            {
                step_index: 3,
                type: 'GENERIC',
                content: `Tool is running as a background task with task id: ${rootId}/task-3\nTask Description: workflow\nTask logs are available at: file:///tmp/task-3.log`,
            },
        ]);
        await harness.tasks.pollNow();
        expect(harness.snapshot.tasks).toBeUndefined();

        // ACP daemon shell killed via manage_task(Action: "kill") -> settled as stopped, not failed.
        harness.tasks.onToolCall(
            {
                id: callId,
                title: 'npm run dev',
                toolName: 'run_command',
                kind: 'execute',
                status: 'in_progress',
                rawInput: { CommandLine: 'npm run dev', IsDaemon: true },
                content: [],
            },
            'turn-2',
        );
        harness.tasks.onToolCall(
            {
                id: 'kill-call-1',
                title: 'manage_task',
                toolName: 'manage_task',
                kind: 'other',
                status: 'completed',
                rawInput: { Action: 'kill' },
                content: [],
            },
            'turn-2',
        );
        harness.tasks.onToolCall(
            {
                id: callId,
                title: 'npm run dev',
                toolName: 'run_command',
                kind: 'execute',
                status: 'failed',
                rawInput: { CommandLine: 'npm run dev', IsDaemon: true },
                rawOutput: {
                    exit_code: -1,
                    output: 'Command was terminated by signal or canceled.',
                },
                content: [],
            },
            'turn-2',
        );

        expect(harness.snapshot.tasks).toHaveLength(1);
        expect(harness.snapshot.tasks?.[0]).toMatchObject({
            id: callId,
            kind: 'shell',
            status: 'stopped',
        });
    });

    it('settles unconfirmed ACP-only shells on turn interrupt and triggers polling on run_workflow', async () => {
        const harness = await createShellHarness();
        harnesses.push(harness);
        const rootId = 'root-shell-3';
        const childId = 'workflow-child-1';

        harness.tasks.start(rootId, false);
        await harness.tasks.pollNow();

        harness.tasks.onToolCall(
            {
                id: 'call-unconfirmed',
                title: 'sleep 60',
                toolName: 'run_command',
                kind: 'execute',
                status: 'in_progress',
                rawInput: { CommandLine: 'sleep 60' },
                content: [],
            },
            'turn-3',
        );
        harness.tasks.onAssistantProgress();
        expect(harness.snapshot.tasks?.[0]).toMatchObject({
            id: 'call-unconfirmed',
            status: 'running',
        });

        const kept = harness.tasks.onTurnFinished('turn-3', 'interrupted');
        expect(kept.size).toBe(0);
        expect(harness.snapshot.tasks?.[0]?.status).toBe('stopped');

        const subagentDirectory = join(
            harness.brainDirectory,
            rootId,
            '.system_generated',
            'subagents',
        );
        await mkdir(subagentDirectory, { recursive: true });
        await writeFile(
            join(subagentDirectory, `${childId}.json`),
            JSON.stringify({
                conversationId: childId,
                state: 'SUBAGENT_STATE_ALIVE',
                subagentDescriptor: { role: 'Workflow Worker', typeName: 'self' },
            }),
            'utf8',
        );
        harness.tasks.onToolCall(
            {
                id: 'wf-call-1',
                title: 'run_workflow',
                toolName: 'run_workflow',
                kind: 'other',
                status: 'in_progress',
                rawInput: { Description: 'check' },
                content: [],
            },
            'turn-4',
        );
        await harness.tasks.pollNow();
        expect(harness.snapshot.tasks?.some((task) => task.id === childId)).toBe(true);
    });
});
