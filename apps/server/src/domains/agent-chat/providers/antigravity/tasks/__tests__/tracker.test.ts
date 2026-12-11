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

import { AntigravityTasks, resolveAntigravityBrainDirectory } from '../index';

interface TestHarness {
    brainDirectory: string;
    snapshot: AgentChatSnapshot;
    taskItems: Map<string, AgentChatItem[]>;
    tasks: AntigravityTasks;
    cleanup: () => Promise<void>;
}

async function createHarness(): Promise<TestHarness> {
    const brainDirectory = await mkdtemp(join(tmpdir(), 'caxri-agy-tasks-'));
    const snapshot: AgentChatSnapshot = {
        terminalId: 'term-1',
        status: 'ready',
        revision: 0,
        truncated: false,
        items: [],
        turns: [],
        requests: [],
    };
    const taskItems = new Map<string, AgentChatItem[]>();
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
        host: {
            read: () => snapshot,
            apply: (operations: AgentChatPatchOperation[]) => {
                for (const operation of operations) {
                    if (operation.op === 'state' && operation.state.tasks !== undefined) {
                        snapshot.tasks = operation.state.tasks;
                    }
                }
            },
            applyTask: (taskId: string, operations: AgentChatTaskPatchOperation[]) => {
                const items = taskItems.get(taskId) ?? [];
                for (const operation of operations) {
                    if (operation.op !== 'upsertItem') {
                        continue;
                    }

                    const existing = items.findIndex((item) => item.id === operation.item.id);
                    if (existing === -1) items.push(operation.item);
                    else items[existing] = operation.item;
                }
                taskItems.set(taskId, items);
            },
        },
    });
    return {
        brainDirectory,
        snapshot,
        taskItems,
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

async function writeSubagentMeta(
    brainDirectory: string,
    rootId: string,
    childId: string,
    data: Record<string, unknown>,
): Promise<void> {
    const directory = join(brainDirectory, rootId, '.system_generated', 'subagents');
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, `${childId}.json`), JSON.stringify(data), 'utf8');
}

async function writeSwarmMembers(
    brainDirectory: string,
    rootId: string,
    members: Record<string, unknown>,
): Promise<void> {
    const directory = join(brainDirectory, rootId, '.system_generated', 'swarm');
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'members.json'), JSON.stringify({ members }), 'utf8');
}

describe('resolveAntigravityBrainDirectory', () => {
    it('resolves default, GEMINI_HOME, and CLI flag overrides', () => {
        expect(
            resolveAntigravityBrainDirectory({
                args: [],
                environment: {},
                homeDirectory: '/Users/me',
            }),
        ).toBe('/Users/me/.gemini/antigravity-cli/brain');

        expect(
            resolveAntigravityBrainDirectory({
                args: [],
                environment: { GEMINI_HOME: '/tmp/custom-gemini' },
                homeDirectory: '/Users/me',
            }),
        ).toBe('/tmp/custom-gemini/antigravity-cli/brain');

        expect(
            resolveAntigravityBrainDirectory({
                args: ['--gemini-dir', '/tmp/flag-gemini', '--app-data-dir=custom-agy'],
                environment: { GEMINI_HOME: '/tmp/ignored' },
                homeDirectory: '/Users/me',
            }),
        ).toBe('/tmp/flag-gemini/custom-agy/brain');
    });
});

describe('AntigravityTasks', () => {
    const harnesses: TestHarness[] = [];

    afterEach(async () => {
        const pending = [...harnesses];
        harnesses.length = 0;
        await Promise.all(pending.map((item) => item.cleanup()));
    });

    it('projects a spawned subagent transcript live and settles it after its reply', async () => {
        const harness = await createHarness();
        harnesses.push(harness);
        const rootId = 'root-session-1';
        const childId = 'subagent-child-1';

        harness.tasks.start(rootId, false);
        await harness.tasks.pollNow();

        await writeSubagentMeta(harness.brainDirectory, rootId, childId, {
            conversationId: childId,
            state: 'SUBAGENT_STATE_ALIVE',
            subagentDescriptor: { role: 'Codebase Researcher', typeName: 'research' },
        });
        await writeTranscriptLines(harness.brainDirectory, rootId, [
            {
                step_index: 1,
                type: 'PLANNER_RESPONSE',
                tool_calls: [
                    {
                        name: 'invoke_subagent',
                        args: { Role: '"Codebase Researcher"', TypeName: '"research"' },
                    },
                ],
            },
            {
                step_index: 2,
                type: 'GENERIC',
                content: `Created the following subagent:\n{"conversationId":"${childId}"}`,
            },
        ]);
        await writeTranscriptLines(harness.brainDirectory, childId, [
            {
                step_index: 0,
                type: 'PLANNER_RESPONSE',
                status: 'DONE',
                model: 'gemini-3.8-flash',
                input_tokens: 120,
                cache_read_tokens: 30,
                output_tokens: 50,
                thinking: 'Checking layout.',
                tool_calls: [{ name: 'read_file', args: { Path: '"/repo/src/index.ts"' } }],
            },
        ]);

        await harness.tasks.pollNow();

        expect(harness.snapshot.tasks).toHaveLength(1);
        expect(harness.snapshot.tasks?.[0]).toMatchObject({
            id: childId,
            kind: 'agent',
            title: 'Codebase Researcher',
            agentType: 'research',
            model: 'gemini-3.8-flash',
            status: 'running',
            isBackground: true,
            canStop: false,
            lastToolName: 'Read',
            usage: { totalTokens: 200, toolUses: 1 },
        });
        expect(harness.taskItems.get(childId)).toEqual([
            expect.objectContaining({ type: 'reasoning', text: 'Checking layout.' }),
            expect.objectContaining({ type: 'toolCall', name: 'Read', summary: 'index.ts' }),
        ]);

        // Child replies to parent and finishes its turn.
        await writeTranscriptLines(harness.brainDirectory, childId, [
            {
                step_index: 1,
                type: 'PLANNER_RESPONSE',
                status: 'DONE',
                output_tokens: 40,
                content: 'Found the entry point.',
            },
        ]);
        await writeTranscriptLines(harness.brainDirectory, rootId, [
            {
                step_index: 3,
                type: 'SYSTEM_MESSAGE',
                content: `[Message] timestamp=2026-12-05T00:00:00Z sender=${childId} content=Found it`,
            },
        ]);

        await harness.tasks.pollNow();

        expect(harness.snapshot.tasks?.[0]).toMatchObject({
            id: childId,
            status: 'completed',
            summary: 'Found the entry point.',
            usage: { totalTokens: 240, toolUses: 1 },
        });

        const history = await harness.tasks.readTaskHistory(childId);
        expect(history?.taskId).toBe(childId);
        expect(
            history?.operations.flatMap((operation) =>
                operation.op === 'upsertItem' ? [operation.item.type] : [],
            ),
        ).toEqual(['reasoning', 'toolCall', 'agentMessage']);
    });

    it('tracks Swarm workers, skips coordinator, and marks killed workers stopped', async () => {
        const harness = await createHarness();
        harnesses.push(harness);
        const rootId = 'root-swarm-1';
        const workerId = 'worker-alpha-1';

        harness.tasks.start(rootId, false);
        await writeSwarmMembers(harness.brainDirectory, rootId, {
            coordinator: { conversation_id: rootId, role: 'coordinator', phase: 'RUNNING' },
            reviewer: {
                conversation_id: workerId,
                role: 'worker',
                phase: 'RUNNING',
                applied_model: 'gemini-4-neon',
            },
            already_dead: {
                conversation_id: 'dead-worker-1',
                role: 'worker',
                killed: true,
            },
        });
        await writeTranscriptLines(harness.brainDirectory, workerId, [
            {
                step_index: 0,
                type: 'PLANNER_RESPONSE',
                status: 'DONE',
                tool_calls: [{ name: 'run_command', args: { CommandLine: '"bun run test"' } }],
            },
        ]);

        await harness.tasks.pollNow();

        expect(harness.snapshot.tasks).toHaveLength(1);
        expect(harness.snapshot.tasks?.[0]).toMatchObject({
            id: workerId,
            kind: 'agent',
            title: '@reviewer',
            agentType: 'swarm',
            model: 'gemini-4-neon',
            status: 'running',
            lastToolName: 'Bash',
        });
        expect(harness.taskItems.get(workerId)).toEqual([
            expect.objectContaining({ type: 'command', command: 'bun run test' }),
        ]);

        // Worker goes asleep on mentions -> completed until woken again.
        await writeSwarmMembers(harness.brainDirectory, rootId, {
            reviewer: {
                conversation_id: workerId,
                role: 'worker',
                wake_mode: 'mentions',
                applied_model: 'gemini-4-neon',
            },
        });
        await harness.tasks.pollNow();
        expect(harness.snapshot.tasks?.[0]?.status).toBe('completed');

        // Worker wakes up again, then gets killed via subagent metadata.
        await writeSwarmMembers(harness.brainDirectory, rootId, {
            reviewer: {
                conversation_id: workerId,
                role: 'worker',
                phase: 'RUNNING',
                applied_model: 'gemini-4-neon',
            },
        });
        await harness.tasks.pollNow();
        expect(harness.snapshot.tasks?.[0]?.status).toBe('running');

        await writeSubagentMeta(harness.brainDirectory, rootId, workerId, {
            conversationId: workerId,
            state: 'SUBAGENT_STATE_KILLED',
        });
        await harness.tasks.pollNow();
        expect(harness.snapshot.tasks?.[0]?.status).toBe('stopped');
    });

    it('skips historical spawns on resume and activates a retired subagent on wake', async () => {
        const harness = await createHarness();
        harnesses.push(harness);
        const rootId = 'root-resume-1';
        const childId = 'old-child-1';

        await writeSubagentMeta(harness.brainDirectory, rootId, childId, {
            conversationId: childId,
            state: 'SUBAGENT_STATE_ALIVE',
            subagentDescriptor: { role: 'Debugger', typeName: 'self' },
        });
        await writeTranscriptLines(harness.brainDirectory, rootId, [
            {
                step_index: 1,
                type: 'GENERIC',
                content: `Created the following subagent:\n{"conversationId":"${childId}"}`,
            },
        ]);
        await writeTranscriptLines(harness.brainDirectory, childId, [
            { step_index: 0, type: 'PLANNER_RESPONSE', content: 'Old answer' },
        ]);

        harness.tasks.start(rootId, true);
        await harness.tasks.pollNow();
        expect(harness.snapshot.tasks).toBeUndefined();

        // Parent sends a follow-up message to wake the retired subagent.
        await writeTranscriptLines(harness.brainDirectory, rootId, [
            {
                step_index: 5,
                type: 'PLANNER_RESPONSE',
                tool_calls: [{ name: 'send_message', args: { Recipient: `"${childId}"` } }],
            },
        ]);
        await writeTranscriptLines(harness.brainDirectory, childId, [
            { step_index: 1, type: 'PLANNER_RESPONSE', content: 'New answer' },
        ]);

        await harness.tasks.pollNow();
        expect(harness.snapshot.tasks?.[0]).toMatchObject({
            id: childId,
            title: 'Debugger',
            status: 'running',
            summary: 'New answer',
        });
        expect(harness.taskItems.get(childId)).toEqual([
            expect.objectContaining({ type: 'agentMessage', text: 'New answer' }),
        ]);
    });

    it('rejects unsafe ids and ignores malformed transcript lines safely', async () => {
        const harness = await createHarness();
        harnesses.push(harness);
        expect(await harness.tasks.readTaskHistory('../escape')).toBeUndefined();

        const rootId = 'root-bad-1';
        harness.tasks.start(rootId, false);
        const directory = join(harness.brainDirectory, rootId, '.system_generated', 'logs');
        await mkdir(directory, { recursive: true });
        await writeFile(join(directory, 'transcript.jsonl'), 'not json\n{"type":123}\n', 'utf8');
        await expect(harness.tasks.pollNow()).resolves.toBeUndefined();
        expect(harness.snapshot.tasks).toBeUndefined();
    });
});
