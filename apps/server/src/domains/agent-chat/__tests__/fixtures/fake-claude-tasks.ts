/**
 * Background-work scenarios for the fake Claude Code CLI (`fake-claude-cli.ts`): subagents whose own frames carry
 * `parent_tool_use_id`, background shells, subagents, and workflows with `task_*` and `background_tasks_changed`
 * frames, and the `stop_task` and `get_task_output` control requests. Kept apart so the CLI stand-in stays readable.
 */
import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type { FakeClaudeIo } from './fake-claude-io.ts';
import {
    resumeBackgroundAgent,
    startWaitingBackgroundAgent,
} from './fake-claude-resumed-agents.ts';
import { recordSubagent } from './fake-claude-subagent-transcript.ts';
import type { BackgroundTask, Json } from './fake-claude-task-state.ts';
import {
    childAssistant,
    childFrame,
    childStreamStart,
    endBackground,
    liveBackground,
    tasks,
} from './fake-claude-task-state.ts';
import {
    workflowMemberTranscripts,
    workflowProgress,
    workflowRunRecord,
} from './fake-claude-workflow.ts';

function delay(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runSubagent(io: FakeClaudeIo, startedAt: number) {
    const toolUseId = `toolu_${crypto.randomUUID()}`;
    const agentId = `a${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const input = {
        description: 'Survey the project',
        prompt: 'List the files in the project.',
        subagent_type: 'general-purpose',
        model: 'fake-haiku',
    };
    io.assistant(`msg_${crypto.randomUUID()}`, {
        type: 'tool_use',
        id: toolUseId,
        name: 'Agent',
        input,
    });
    io.system('task_started', {
        task_id: agentId,
        tool_use_id: toolUseId,
        description: input.description,
        subagent_type: input.subagent_type,
        task_type: 'local_agent',
        is_backgrounded: false,
        prompt: input.prompt,
    });
    const streamed = `msg_${crypto.randomUUID()}`;
    const readId = `toolu_${crypto.randomUUID()}`;
    const looking = { type: 'text', text: 'Looking at the files.' };
    const read = { type: 'tool_use', id: readId, name: 'Read', input: { file_path: 'README.md' } };
    const readResult = { type: 'tool_result', tool_use_id: readId, content: '# Project' };
    const blockedFeedback = {
        type: 'system',
        subtype: 'informational',
        tool_use_id: readId,
        prevent_continuation: true,
        level: 'warning',
        content: 'The subagent Hook blocked this read once. Retry with a narrower range.',
    };
    const moduleFeedback = {
        id: 'msg_mod',
        role: 'assistant',
        content: [],
        local_command_run: { plugin: 'review-tools', command: 'check-read' },
        local_command_source: 'Subagent mod output.',
    };
    const found = { type: 'text', text: 'Found a README.' };
    childStreamStart(io, toolUseId, streamed, 'Looking at ');
    childAssistant(io, toolUseId, streamed, looking);
    childAssistant(io, toolUseId, `msg_${crypto.randomUUID()}`, read);
    // Claude Code 2.1.302's live shape: a tool Hook's failure names the tool but carries no tool or Agent id.
    io.system('hook_response', {
        hook_id: crypto.randomUUID(),
        hook_name: 'PreToolUse:Read',
        hook_event: 'PreToolUse',
        output: 'Subagent read Hook failed.\n',
        stdout: '',
        stderr: 'Subagent read Hook failed.\n',
        // A crash, not exit code 2: a PreToolUse block leaves its reason to the blocked call's card.
        exit_code: 1,
        outcome: 'error',
    });
    io.system('informational', {
        tool_use_id: readId,
        prevent_continuation: true,
        level: 'warning',
        content: blockedFeedback.content,
    });
    io.send(
        childFrame(io, toolUseId, {
            type: 'assistant',
            message: { id: moduleFeedback.id, role: 'assistant', content: [] },
            local_command_run: moduleFeedback.local_command_run,
            local_command_source: moduleFeedback.local_command_source,
        }),
    );
    await delay(20);
    io.send(
        childFrame(io, toolUseId, {
            type: 'user',
            message: { role: 'user', content: [readResult] },
        }),
    );
    childAssistant(io, toolUseId, `msg_${crypto.randomUUID()}`, found);
    const usage = { total_tokens: 1500, tool_uses: 1, duration_ms: 50 };
    io.system('task_progress', {
        task_id: agentId,
        tool_use_id: toolUseId,
        description: input.description,
        usage,
        last_tool_name: 'Read',
    });
    recordSubagent(
        io,
        agentId,
        { agentType: input.subagent_type, description: input.description, toolUseId },
        [
            { role: 'user', content: input.prompt },
            { id: streamed, role: 'assistant', content: [looking] },
            { id: 'msg_read', role: 'assistant', content: [read] },
            blockedFeedback,
            moduleFeedback,
            { role: 'user', content: [readResult] },
            { id: 'msg_found', role: 'assistant', content: [found] },
        ],
    );
    io.system('task_notification', {
        task_id: agentId,
        tool_use_id: toolUseId,
        status: 'completed',
        output_file: '',
        summary: 'Found a README.',
        usage,
    });
    io.toolResult(toolUseId, 'Found a README.');
    await io.didStreamFully('The subagent finished.', 0);
    io.result(startedAt, 'done');
}

function startBackgroundAgent(io: FakeClaudeIo, startedAt: number, finishAfterMs?: number) {
    const toolUseId = `toolu_${crypto.randomUUID()}`;
    const taskId = `a${tasks.nextTaskId++}`;
    const description = 'Watch the build';
    io.assistant(`msg_${crypto.randomUUID()}`, {
        type: 'tool_use',
        id: toolUseId,
        name: 'Agent',
        input: {
            description,
            prompt: 'Watch the build.',
            subagent_type: 'general-purpose',
            model: 'fake-haiku',
            run_in_background: true,
        },
    });
    tasks.background.set(taskId, { kind: 'agent', toolUseId, description });
    io.system('background_tasks_changed', { tasks: liveBackground() });
    io.system('task_started', {
        task_id: taskId,
        tool_use_id: toolUseId,
        description,
        subagent_type: 'general-purpose',
        task_type: 'local_agent',
        is_backgrounded: true,
    });
    io.toolResult(toolUseId, 'Async agent launched successfully.');
    // Like Claude Code, a running subagent reports its own steps and then a `task_progress` naming the tool it last used.
    setTimeout(() => {
        if (!tasks.background.has(taskId)) return;
        childAssistant(io, toolUseId, `msg_${crypto.randomUUID()}`, {
            type: 'text',
            text: 'Working in the background.',
        });
        childAssistant(io, toolUseId, `msg_${crypto.randomUUID()}`, {
            type: 'tool_use',
            id: `toolu_${crypto.randomUUID()}`,
            name: 'Grep',
            input: { pattern: 'build' },
        });
        io.system('task_progress', {
            task_id: taskId,
            tool_use_id: toolUseId,
            description,
            usage: { total_tokens: 12_300, tool_uses: 2, duration_ms: 50 },
            last_tool_name: 'Grep',
        });
    }, 50);
    io.result(startedAt, 'done');
    if (finishAfterMs)
        setTimeout(() => {
            endBackground(io, taskId, 'completed');
            io.startAutoTurn();
        }, finishAfterMs);
}

/**
 * A background Bash command printing a tick every 100 ms. With `finishAfterMs` it ends on its own and wakes the main
 * thread; otherwise it runs until `stop_task`. As `Monitor`, the call is the Monitor tool, which runs its command as a
 * `local_bash` task too but has no `run_in_background` flag and lands in the timeline as a generic tool row.
 */
function startBackgroundShell(
    io: FakeClaudeIo,
    startedAt: number,
    finishAfterMs?: number,
    tool: 'Bash' | 'Monitor' | 'UndescribedBash' = 'Bash',
) {
    const toolUseId = `toolu_${crypto.randomUUID()}`;
    const taskId = `b${tasks.nextTaskId++}`;
    const command =
        tool === 'UndescribedBash'
            ? 'cd /tmp && gh pr checks 31 --watch > /tmp/ci.log 2>&1; tail -15 /tmp/ci.log'
            : finishAfterMs
              ? 'sleep 0.3'
              : 'while true; do echo tick; sleep 0.1; done';
    // A Bash call without a description: the real CLI then names its task by the command line.
    const description =
        tool === 'Monitor'
            ? 'Ticks from the watcher'
            : tool === 'UndescribedBash'
              ? command
              : 'Print ticks';
    io.assistant(`msg_${crypto.randomUUID()}`, {
        type: 'tool_use',
        id: toolUseId,
        name: tool === 'Monitor' ? 'Monitor' : 'Bash',
        input:
            tool === 'Monitor'
                ? { description, command, timeout_ms: 60_000 }
                : tool === 'UndescribedBash'
                  ? { command, run_in_background: true }
                  : { command, description, run_in_background: true },
    });
    const task: BackgroundTask = { kind: 'shell', toolUseId, description };
    tasks.background.set(taskId, task);
    tasks.outputs.set(taskId, '');
    let ticks = 0;
    task.timer = setInterval(() => {
        ticks += 1;
        tasks.outputs.set(taskId, `${tasks.outputs.get(taskId) ?? ''}tick ${ticks}\n`);
    }, 100);
    /**
     * The real CLI reports a running Bash command's elapsed time in `tool_progress` frames whose `parent_tool_use_id`
     * is the Bash call itself, though no subagent exists.
     */
    io.send(
        childFrame(io, toolUseId, {
            type: 'tool_progress',
            tool_use_id: toolUseId,
            tool_name: tool === 'Monitor' ? 'Monitor' : 'Bash',
            elapsed_time_seconds: 1,
            task_id: taskId,
        }),
    );
    io.system('background_tasks_changed', { tasks: liveBackground() });
    io.system('task_started', {
        task_id: taskId,
        tool_use_id: toolUseId,
        description,
        task_type: 'local_bash',
        is_backgrounded: true,
    });
    io.toolResult(toolUseId, `Command running in background with ID: ${taskId}`);
    io.result(startedAt, 'done');
    if (finishAfterMs)
        setTimeout(() => {
            endBackground(io, taskId, 'completed');
            io.startAutoTurn();
        }, finishAfterMs);
}

/**
 * A `Workflow` tool call, which returns at once while its `local_workflow` task runs in the background. Claude Code
 * names the task by the script's `meta.name` (`workflow_name`) and sets no `is_backgrounded` on it. The tool result
 * names the run's transcript folder (`subagents/workflows/<run id>`), where each member writes its conversation, and
 * the task's `task_progress` frames carry `workflow_progress`. The run finishes on its own after `finishAfterMs`
 * (writing its run record `workflows/<run id>.json`), or otherwise runs until `stop_task`.
 */
function startWorkflow(io: FakeClaudeIo, startedAt: number, finishAfterMs?: number) {
    const toolUseId = `toolu_${crypto.randomUUID()}`;
    const taskId = `w${tasks.nextTaskId++}`;
    const runId = `wf_${crypto.randomUUID().slice(0, 8)}-${taskId}`;
    const description = 'Review the change from three angles';
    const runDirectory = path.join(io.subagentDirectory, 'workflows', runId);
    io.assistant(`msg_${crypto.randomUUID()}`, {
        type: 'tool_use',
        id: toolUseId,
        name: 'Workflow',
        input: { name: 'review' },
    });
    tasks.background.set(taskId, { kind: 'workflow', toolUseId, description });
    io.system('background_tasks_changed', { tasks: liveBackground() });
    io.system('task_started', {
        task_id: taskId,
        tool_use_id: toolUseId,
        description,
        task_type: 'local_workflow',
        workflow_name: 'review',
    });
    io.toolResult(
        toolUseId,
        `Workflow launched in background. Task ID: ${taskId}\nSummary: ${description}\nTranscript dir: ${runDirectory}\nRun ID: ${runId}`,
    );
    io.result(startedAt, 'done');
    for (const member of workflowMemberTranscripts(runId))
        recordSubagent(io, member.agentId, member.meta, member.messages, runDirectory);
    const progress = (step: 'running' | 'settled') =>
        io.system('task_progress', {
            task_id: taskId,
            tool_use_id: toolUseId,
            description,
            usage: { total_tokens: 900, tool_uses: 3, duration_ms: 50 },
            last_tool_name: 'Agent',
            workflow_progress: workflowProgress(runId, step, startedAt),
        });
    setTimeout(() => {
        if (tasks.background.has(taskId)) progress('running');
    }, 30);
    if (finishAfterMs)
        setTimeout(() => {
            if (!tasks.background.has(taskId)) return;
            progress('settled');
            const records = path.join(path.dirname(io.subagentDirectory), 'workflows');
            fs.mkdirSync(records, { recursive: true });
            fs.writeFileSync(
                path.join(records, `${runId}.json`),
                JSON.stringify(workflowRunRecord(runId, taskId, startedAt, finishAfterMs)),
            );
            endBackground(io, taskId, 'completed');
        }, finishAfterMs);
}

/**
 * Starts two background Bash commands that both fail after the turn ends without waking the main thread, so tests can
 * exercise the Background work header's bulk `Dismiss failed` action and post-turn clearing.
 */
function startTwoFailedBackgroundShells(io: FakeClaudeIo, startedAt: number) {
    const specs = [
        { command: 'bun run build', description: 'Build client', failAfterMs: 200 },
        { command: 'bun run lint', description: 'Run lint', failAfterMs: 250 },
    ];
    for (const { command, description, failAfterMs } of specs) {
        const toolUseId = `toolu_${crypto.randomUUID()}`;
        const taskId = `b${tasks.nextTaskId++}`;
        io.assistant(`msg_${crypto.randomUUID()}`, {
            type: 'tool_use',
            id: toolUseId,
            name: 'Bash',
            input: { command, description, run_in_background: true },
        });
        tasks.background.set(taskId, { kind: 'shell', toolUseId, description });
        tasks.outputs.set(taskId, `${description} failed.\n`);
        io.system('background_tasks_changed', { tasks: liveBackground() });
        io.system('task_started', {
            task_id: taskId,
            tool_use_id: toolUseId,
            description,
            task_type: 'local_bash',
            is_backgrounded: true,
        });
        io.toolResult(toolUseId, `Command running in background with ID: ${taskId}`);
        setTimeout(() => endBackground(io, taskId, 'failed'), failAfterMs);
    }
    io.result(startedAt, 'done');
}

/**
 * Starts the background task a message asks for, or returns false when it asks for none.
 */
export function didStartBackgroundTask(io: FakeClaudeIo, startedAt: number, text: string): boolean {
    if (text.includes('resume the audit')) resumeBackgroundAgent(io, startedAt);
    else if (text.includes('two failed background')) startTwoFailedBackgroundShells(io, startedAt);
    else if (text.includes('quick workflow')) startWorkflow(io, startedAt, 300);
    else if (text.includes('workflow')) startWorkflow(io, startedAt);
    else if (text.includes('waiting background agent')) startWaitingBackgroundAgent(io, startedAt);
    else if (text.includes('quick background agent')) startBackgroundAgent(io, startedAt, 300);
    else if (text.includes('background agent')) startBackgroundAgent(io, startedAt);
    else if (text.includes('monitor')) startBackgroundShell(io, startedAt, undefined, 'Monitor');
    else if (text.includes('undescribed background'))
        startBackgroundShell(io, startedAt, undefined, 'UndescribedBash');
    else if (text.includes('quick background')) startBackgroundShell(io, startedAt, 300);
    else if (text.includes('background')) startBackgroundShell(io, startedAt);
    else return false;
    return true;
}

/**
 * What Claude Code does when a background task finishes after the turn that started it ended: it reports the task and
 * continues the conversation on its own, with no user message opening the turn.
 */
export async function runBackgroundContinuation(io: FakeClaudeIo) {
    const startedAt = Date.now();
    const outputFile = path.resolve('job.log');
    io.send(
        io.frame({
            type: 'system',
            subtype: 'task_notification',
            task_id: 'fake-task',
            status: 'completed',
            output_file: outputFile,
            summary: 'Background job finished',
        }),
    );
    const toolUseId = `toolu_${crypto.randomUUID()}`;
    io.assistant(`msg_${crypto.randomUUID()}`, {
        type: 'tool_use',
        id: toolUseId,
        name: 'Bash',
        input: { command: 'cat job.log', description: 'Read the job output' },
    });
    await delay(300);
    const message = {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'ok' }],
    };
    io.send(io.frame({ type: 'user', message }));
    io.record({ type: 'user', message });
    await io.didStreamFully('The background job finished.', 0);
    io.result(startedAt, 'done');
}

/**
 * The task side of a control request. `initialize` records which Agent SDK options the host declared, `interrupt` kills
 * background subagents and workflows unless the host declared `perTaskStopAffordance` and never a background shell (as
 * the real CLI does), and `stop_task` and `get_task_output` answer for a background task or fail like the real CLI for
 * an unknown one.
 */
export function taskControl(io: FakeClaudeIo, request: Json): { response?: Json; error?: string } {
    const taskId = typeof request.task_id === 'string' ? request.task_id : '';
    switch (request.subtype) {
        case 'initialize': {
            tasks.isForwardingSubagentText = request.forwardSubagentText === true;
            tasks.hasPerTaskStop = request.perTaskStopAffordance === true;
            return {};
        }
        case 'interrupt': {
            // Real Claude Code 2.1.296 keeps a background shell through an interrupt either way (#1611).
            if (!tasks.hasPerTaskStop)
                for (const [id, task] of tasks.background)
                    if (task.kind !== 'shell') endBackground(io, id, 'stopped');
            return {};
        }
        case 'stop_task': {
            if (!tasks.background.has(taskId)) return { error: `No running task ${taskId}` };
            endBackground(io, taskId, 'stopped');
            return {};
        }
        case 'get_task_output': {
            const output = tasks.outputs.get(taskId);
            if (output === undefined) return { error: `No task ${taskId}` };
            return {
                response: { output, total_bytes: Buffer.byteLength(output), truncated: false },
            };
        }
        default: {
            return {};
        }
    }
}
