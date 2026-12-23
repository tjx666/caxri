import { agentChatTaskPatchSchema, serverEventSchema } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import {
    decodeChildTranscriptLines,
    extractAntigravityTaskKey,
    parseParentTranscriptEntry,
} from '../transcript';

describe('decodeChildTranscriptLines', () => {
    it('produces items the agentChat.taskPatch contract accepts', () => {
        const delta = decodeChildTranscriptLines(
            'child-1',
            [
                JSON.stringify({
                    step_index: 0,
                    type: 'PLANNER_RESPONSE',
                    status: 'DONE',
                    thinking: 'Checking layout.',
                    tool_calls: [
                        { name: 'read_file', args: { Path: '"/repo/src/index.ts"' } },
                        { name: 'run_command', args: { CommandLine: '"ls"' } },
                    ],
                    content: 'Found it.',
                }),
            ],
            0,
        );
        expect(delta.items.map((item) => item.type)).toEqual([
            'reasoning',
            'toolCall',
            'command',
            'agentMessage',
        ]);
        const payload = {
            terminalId: 'term-1',
            taskId: 'child-1',
            baseRevision: 0,
            revision: 1,
            operations: delta.items.map((item) => ({ op: 'upsertItem' as const, item })),
        };
        expect(agentChatTaskPatchSchema.safeParse(payload).error?.issues).toBeUndefined();
        expect(serverEventSchema.safeParse({ event: 'agentChat.taskPatch', payload }).success).toBe(
            true,
        );
        expect(delta.items[1]).toMatchObject({ type: 'toolCall', summary: 'index.ts' });
    });
});

describe('parseParentTranscriptEntry background shell directives', () => {
    it('extracts pendingShell, pendingNonShellTask, and killShell from planner tool calls', () => {
        expect(
            parseParentTranscriptEntry({
                stepIndex: 10,
                type: 'PLANNER_RESPONSE',
                toolCalls: [
                    {
                        name: 'run_command',
                        args: {
                            CommandLine: '"bun run watch-ci.ts"',
                            toolSummary: '"Watch CI run"',
                            IsDaemon: true,
                        },
                    },
                    { name: 'schedule', args: { DurationSeconds: 60 } },
                    { name: 'run_workflow', args: { Description: '"audit"' } },
                    {
                        name: 'manage_task',
                        args: { Action: '"kill"', TaskId: '"root-1/task-11"' },
                    },
                ],
            }),
        ).toEqual([
            { kind: 'clearPendingLabels' },
            {
                kind: 'pendingShell',
                command: 'bun run watch-ci.ts',
                summary: 'Watch CI run',
                isDaemon: true,
                expectedStepIndex: 11,
            },
            { kind: 'pendingNonShellTask', expectedStepIndex: 12 },
            { kind: 'pendingNonShellTask', expectedStepIndex: 13 },
            { kind: 'killShell', taskKey: 'task-11' },
        ]);
        expect(extractAntigravityTaskKey('root-1/task-11')).toBe('task-11');
        expect(extractAntigravityTaskKey('task-7')).toBe('task-7');
        expect(extractAntigravityTaskKey('../escape')).toBeUndefined();
    });

    it('extracts shellStarted with multiline description and log flag from GENERIC steps', () => {
        expect(
            parseParentTranscriptEntry({
                stepIndex: 11,
                type: 'GENERIC',
                status: 'RUNNING',
                content: [
                    'Created At: 2026-12-23T01:00:00Z',
                    'Tool is running as a background task with task id: root-1/task-11',
                    'Task Description: cd /repo && \\',
                    'bun run watch-ci.ts',
                    'Task logs are available at: file:///Users/me/.gemini/antigravity-cli/brain/root-1/.system_generated/tasks/task-11.log',
                    'Log output:',
                ].join('\n'),
            }),
        ).toEqual([
            {
                kind: 'shellStarted',
                taskKey: 'task-11',
                description: 'cd /repo && \\\nbun run watch-ci.ts',
                hasLog: true,
                stepIndex: 11,
            },
        ]);
    });

    it('distinguishes finished, non-zero, canceled, failed, and still-running SYSTEM_MESSAGE entries', () => {
        expect(
            parseParentTranscriptEntry({
                type: 'SYSTEM_MESSAGE',
                content: [
                    '[Message] timestamp=2026-12-23T01:02:00Z sender=root-1/task-11 content=Task id "root-1/task-11" finished with result:',
                    'Duration: 2m10s',
                    'Command exited with code 0.',
                ].join('\n'),
            }),
        ).toEqual([
            {
                kind: 'shellSettled',
                taskKey: 'task-11',
                status: 'completed',
                exitCode: 0,
                durationMs: 130_000,
            },
        ]);

        expect(
            parseParentTranscriptEntry({
                type: 'SYSTEM_MESSAGE',
                content: [
                    '[Message] sender=root-1/task-12 content=Task id "root-1/task-12" finished with result:',
                    'Duration: 16s',
                    'Command exited with code 1.',
                ].join('\n'),
            }),
        ).toEqual([
            {
                kind: 'shellSettled',
                taskKey: 'task-12',
                status: 'failed',
                exitCode: 1,
                durationMs: 16_000,
            },
        ]);

        expect(
            parseParentTranscriptEntry({
                type: 'SYSTEM_MESSAGE',
                content: [
                    '[Message] sender=root-1/task-13 content=Task id "root-1/task-13" finished with result:',
                    'Tool execution was canceled',
                ].join('\n'),
            }),
        ).toEqual([{ kind: 'shellSettled', taskKey: 'task-13', status: 'stopped' }]);

        expect(
            parseParentTranscriptEntry({
                type: 'SYSTEM_MESSAGE',
                content:
                    '[Message] sender=root-1/task-14 content=Task id "root-1/task-14" was canceled with result:',
            }),
        ).toEqual([{ kind: 'shellSettled', taskKey: 'task-14', status: 'stopped' }]);

        expect(
            parseParentTranscriptEntry({
                type: 'SYSTEM_MESSAGE',
                content:
                    '[Message] sender=root-1/task-15 content=Task id "root-1/task-15" failed with result:',
            }),
        ).toEqual([{ kind: 'shellSettled', taskKey: 'task-15', status: 'failed' }]);

        // Timeout keep-alive alerts must not settle the shell or register as a subagent reply.
        expect(
            parseParentTranscriptEntry({
                type: 'SYSTEM_MESSAGE',
                content:
                    '[Message] sender=root-1/task-11 content=Background command is still running after 300s: bun run watch-ci.ts',
            }),
        ).toEqual([]);
    });
});
