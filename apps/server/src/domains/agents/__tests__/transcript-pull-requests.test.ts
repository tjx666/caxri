import { describe, expect, it } from 'vitest';

import {
    createTranscriptPullRequestScan,
    lastPullRequestReference,
    resetTranscriptPullRequestScan,
    scanTranscriptPullRequestLine,
} from '../transcript-pull-requests';

function assistantToolUse(id: string, command: string): string {
    return JSON.stringify({
        type: 'assistant',
        message: {
            content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }],
        },
    });
}

function toolResult(toolUseId: string, content: unknown): string {
    return JSON.stringify({
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: toolUseId, content }] },
    });
}

function assistantText(text: string): string {
    return JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
}

function codexResponseItem(payload: Record<string, unknown>): string {
    return JSON.stringify({
        timestamp: '2026-05-25T16:50:51.612Z',
        type: 'response_item',
        payload,
    });
}

function codexExecCommand(callId: string, command: string): string {
    return codexResponseItem({
        type: 'function_call',
        name: 'exec_command',
        arguments: JSON.stringify({ cmd: command, workdir: '/project', yield_time_ms: 10_000 }),
        call_id: callId,
    });
}

function codexCommandOutput(callId: string, output: string): string {
    return codexResponseItem({
        type: 'function_call_output',
        call_id: callId,
        output: `Chunk ID: b50e7a\nProcess exited with code 0\nOutput:\n${output}`,
    });
}

function codexAssistantText(text: string): string {
    return codexResponseItem({
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text }],
    });
}

describe('codex transcript pull request scan', () => {
    it('binds the Session to the PR returned by its own exec_command gh pr create', () => {
        const scan = createTranscriptPullRequestScan();
        scanTranscriptPullRequestLine(
            codexExecCommand(
                'call_1',
                'git push -u origin feat/x && gh pr create --base main --title "fix: x" --body-file - <<\'EOF\'\nbody\nEOF',
            ),
            scan,
        );
        scanTranscriptPullRequestLine(
            codexCommandOutput(
                'call_1',
                'remote: Create a pull request for feat/x on GitHub by visiting:\nremote: https://github.com/example-biz/example-cloud/pull/new/feat/x\nhttps://github.com/example-biz/example-cloud/pull/421\n',
            ),
            scan,
        );
        expect(scan.created).toEqual({
            owner: 'example-biz',
            repo: 'example-cloud',
            number: 421,
            url: 'https://github.com/example-biz/example-cloud/pull/421',
        });
        expect(scan.pendingCreateToolUseIds.size).toBe(0);
    });

    it('accepts the exec script tool with global gh flags and block-shaped outputs', () => {
        const scan = createTranscriptPullRequestScan();
        scanTranscriptPullRequestLine(
            codexResponseItem({
                type: 'custom_tool_call',
                name: 'exec',
                input: 'const r = await tools.exec_command({ cmd: "gh -R example/example pr create --base main --fill" });',
                call_id: 'call_custom',
            }),
            scan,
        );
        scanTranscriptPullRequestLine(
            codexResponseItem({
                type: 'function_call_output',
                call_id: 'call_other',
                output: 'https://github.com/example/example/pull/1',
            }),
            scan,
        );
        expect(scan.created).toBe(undefined);
        scanTranscriptPullRequestLine(
            codexResponseItem({
                type: 'custom_tool_call_output',
                call_id: 'call_custom',
                output: [
                    {
                        type: 'input_text',
                        text: 'Script completed\nhttps://github.com/example/example/pull/2\n',
                    },
                ],
            }),
            scan,
        );
        expect(scan.created?.number).toBe(2);
    });

    it('takes assistant prose as a mention but never user input or the duplicate event_msg', () => {
        const scan = createTranscriptPullRequestScan();
        scanTranscriptPullRequestLine(
            codexResponseItem({
                type: 'message',
                role: 'user',
                content: [
                    {
                        type: 'input_text',
                        text: 'look at https://github.com/example/example/pull/5',
                    },
                ],
            }),
            scan,
        );
        scanTranscriptPullRequestLine(
            JSON.stringify({
                type: 'event_msg',
                payload: {
                    type: 'agent_message',
                    message: 'https://github.com/example/example/pull/6',
                },
            }),
            scan,
        );
        expect(scan.mentioned).toBe(undefined);
        scanTranscriptPullRequestLine(
            codexAssistantText(
                'Opened [PR #137](https://github.com/example-biz/example-cloud/pull/137).',
            ),
            scan,
        );
        expect(scan.mentioned).toEqual({
            owner: 'example-biz',
            repo: 'example-cloud',
            number: 137,
            url: 'https://github.com/example-biz/example-cloud/pull/137',
        });
    });
});

describe('transcript pull request scan', () => {
    it('binds the Session to the PR returned by its own gh pr create', () => {
        const scan = createTranscriptPullRequestScan();
        scanTranscriptPullRequestLine(
            assistantToolUse('toolu_1', 'gh pr create --title "feat: x" --body "..."'),
            scan,
        );
        scanTranscriptPullRequestLine(
            toolResult(
                'toolu_1',
                'Warning: 1 uncommitted change\nhttps://github.com/example-biz/example-cloud/pull/2468',
            ),
            scan,
        );
        expect(scan.created).toEqual({
            owner: 'example-biz',
            repo: 'example-cloud',
            number: 2468,
            url: 'https://github.com/example-biz/example-cloud/pull/2468',
        });
        expect(scan.pendingCreateToolUseIds.size).toBe(0);
    });

    it('prefers a created PR over a later mention, and a mention over nothing', () => {
        const scan = createTranscriptPullRequestScan();
        scanTranscriptPullRequestLine(
            assistantText('Similar to https://github.com/example/example/pull/1 from last week.'),
            scan,
        );
        expect(scan.created).toBeUndefined();
        expect(scan.mentioned?.number).toBe(1);

        scanTranscriptPullRequestLine(assistantToolUse('toolu_2', 'gh pr create -f'), scan);
        scanTranscriptPullRequestLine(
            toolResult('toolu_2', [
                { type: 'text', text: 'https://github.com/example/example/pull/19024\n' },
            ]),
            scan,
        );
        scanTranscriptPullRequestLine(
            assistantText('Also see https://github.com/example/example/pull/2.'),
            scan,
        );
        expect(scan.created?.number).toBe(19024);
        expect(scan.mentioned?.number).toBe(2);
    });

    it('ignores user prompts and unrelated tool results', () => {
        const scan = createTranscriptPullRequestScan();
        scanTranscriptPullRequestLine(
            JSON.stringify({
                type: 'user',
                message: {
                    content: [
                        { type: 'text', text: 'look at https://github.com/example/example/pull/5' },
                    ],
                },
            }),
            scan,
        );
        scanTranscriptPullRequestLine(assistantToolUse('toolu_3', 'gh pr view 7 --json url'), scan);
        scanTranscriptPullRequestLine(
            toolResult('toolu_3', '{"url":"https://github.com/example/example/pull/7"}'),
            scan,
        );
        scanTranscriptPullRequestLine('not json {', scan);
        expect(scan.created ?? scan.mentioned).toBeUndefined();
    });

    it('resets harvested links when the transcript is rewritten', () => {
        const scan = createTranscriptPullRequestScan();
        scanTranscriptPullRequestLine(
            assistantText('https://github.com/example/example/pull/9'),
            scan,
        );
        resetTranscriptPullRequestScan(scan);
        expect(scan.created ?? scan.mentioned).toBeUndefined();
    });

    it('extracts the last well-formed PR link from text', () => {
        expect(
            lastPullRequestReference(
                'a https://github.com/o/r/pull/1/files then https://github.com/o/r/pull/2)',
            ),
        ).toMatchObject({ number: 2 });
        expect(lastPullRequestReference('https://github.com/o/r/issues/3')).toBeUndefined();
    });
});

function antigravityPlanner(
    stepIndex: number,
    toolCalls: Array<{ name: string; args: Record<string, unknown> }>,
    extra: Record<string, unknown> = {},
): string {
    return JSON.stringify({
        step_index: stepIndex,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        tool_calls: toolCalls,
        ...extra,
    });
}

function antigravityGeneric(stepIndex: number, content: string): string {
    return JSON.stringify({
        step_index: stepIndex,
        type: 'GENERIC',
        status: 'DONE',
        content,
    });
}

function antigravitySystemMessage(stepIndex: number, content: string): string {
    return JSON.stringify({
        step_index: stepIndex,
        type: 'SYSTEM_MESSAGE',
        status: 'DONE',
        content,
    });
}

describe('antigravity transcript pull request scan', () => {
    it('binds the Session to a synchronous run_command gh pr create result by step_index', () => {
        const scan = createTranscriptPullRequestScan();
        scanTranscriptPullRequestLine(
            antigravityPlanner(10, [
                {
                    name: 'run_command',
                    args: { CommandLine: '"rtk gh -R example/example pr create --fill"' },
                },
            ]),
            scan,
        );
        scanTranscriptPullRequestLine(
            antigravityGeneric(
                11,
                'Created At: 2026-12-24T08:00:00Z\nCommand exited with code 0.\nhttps://github.com/example/example/pull/421\n',
            ),
            scan,
        );
        expect(scan.created).toEqual({
            owner: 'example',
            repo: 'example',
            number: 421,
            url: 'https://github.com/example/example/pull/421',
        });
        expect(scan.pendingCreateToolUseIds.size).toBe(0);
    });

    it('pairs parallel tool calls using planner.step_index + 1 + tool_index', () => {
        const scan = createTranscriptPullRequestScan();
        scanTranscriptPullRequestLine(
            antigravityPlanner(20, [
                { name: 'update_steps', args: { steps: '[]' } },
                { name: 'run_command', args: { CommandLine: '"gh pr create --fill"' } },
            ]),
            scan,
        );
        scanTranscriptPullRequestLine(
            antigravityGeneric(21, 'https://github.com/example/example/pull/1'),
            scan,
        );
        expect(scan.created).toBeUndefined();
        scanTranscriptPullRequestLine(
            antigravityGeneric(22, 'https://github.com/example/example/pull/22'),
            scan,
        );
        expect(scan.created?.number).toBe(22);
        expect(scan.pendingCreateToolUseIds.size).toBe(0);
    });

    it('matches truncated CommandLine values in compact logs', () => {
        const scan = createTranscriptPullRequestScan();
        scanTranscriptPullRequestLine(
            antigravityPlanner(
                30,
                [
                    {
                        name: 'run_command',
                        args: {
                            CommandLine: String.raw`"gh pr create --title \"fix: demo\" --body \"long body\n<truncated 120 bytes>`,
                        },
                    },
                ],
                { truncated_fields: ['tool_calls'] },
            ),
            scan,
        );
        scanTranscriptPullRequestLine(
            antigravityGeneric(31, 'https://github.com/example/example/pull/31'),
            scan,
        );
        expect(scan.created?.number).toBe(31);
    });

    it('tracks a gh pr create command that moves into a background task and settles via SYSTEM_MESSAGE', () => {
        const scan = createTranscriptPullRequestScan();
        scanTranscriptPullRequestLine(
            antigravityPlanner(40, [
                { name: 'run_command', args: { CommandLine: '"gh pr create --fill"' } },
            ]),
            scan,
        );
        scanTranscriptPullRequestLine(
            antigravityGeneric(
                41,
                [
                    'Created At: 2026-12-24T08:00:00Z',
                    'Tool is running as a background task with task id: conv-1/task-12',
                    'Task Description: gh pr create --fill',
                ].join('\n'),
            ),
            scan,
        );
        expect(scan.created).toBeUndefined();
        expect(scan.pendingCreateToolUseIds.size).toBe(1);
        scanTranscriptPullRequestLine(
            antigravitySystemMessage(
                45,
                [
                    '[Message] sender=conv-1/task-12 content=Task id "conv-1/task-12" finished with result:',
                    'Command exited with code 0.',
                    '',
                    'Command output:',
                    'https://github.com/example/example/pull/88',
                ].join('\n'),
            ),
            scan,
        );
        expect(scan.created?.number).toBe(88);
        expect(scan.pendingCreateToolUseIds.size).toBe(0);
    });

    it('clears a canceled background task without attributing a pull request', () => {
        const scan = createTranscriptPullRequestScan();
        scanTranscriptPullRequestLine(
            antigravityPlanner(50, [
                { name: 'run_command', args: { CommandLine: '"gh pr create --fill"' } },
            ]),
            scan,
        );
        scanTranscriptPullRequestLine(
            antigravityGeneric(
                51,
                'Tool is running as a background task with task id: conv-1/task-14',
            ),
            scan,
        );
        scanTranscriptPullRequestLine(
            antigravitySystemMessage(
                52,
                '[Message] sender=conv-1/task-14 content=Task id "conv-1/task-14" was canceled with result:\nCommand output:\nhttps://github.com/example/example/pull/99',
            ),
            scan,
        );
        expect(scan.created).toBeUndefined();
        expect(scan.pendingCreateToolUseIds.size).toBe(0);
    });

    it('reads visible PLANNER_RESPONSE content alongside tool calls and ignores thinking, USER_INPUT, and unrelated GENERIC', () => {
        const scan = createTranscriptPullRequestScan();
        scanTranscriptPullRequestLine(
            JSON.stringify({
                step_index: 1,
                type: 'USER_INPUT',
                content: 'check https://github.com/example/example/pull/5',
            }),
            scan,
        );
        scanTranscriptPullRequestLine(
            antigravityPlanner(2, [], {
                thinking: 'looking at https://github.com/example/example/pull/6',
            }),
            scan,
        );
        scanTranscriptPullRequestLine(
            antigravityGeneric(3, 'https://github.com/example/example/pull/7'),
            scan,
        );
        expect(scan.created ?? scan.mentioned).toBeUndefined();

        scanTranscriptPullRequestLine(
            antigravityPlanner(
                4,
                [{ name: 'run_command', args: { CommandLine: '"gh pr create --fill"' } }],
                { content: 'See https://github.com/example/example/pull/10 for context.' },
            ),
            scan,
        );
        expect(scan.mentioned?.number).toBe(10);
        scanTranscriptPullRequestLine(
            antigravityGeneric(5, 'https://github.com/example/example/pull/42'),
            scan,
        );
        expect(scan.created?.number).toBe(42);
        expect(scan.mentioned?.number).toBe(10);
    });

    it('clears pending Antigravity step and task keys on reset', () => {
        const scan = createTranscriptPullRequestScan();
        scanTranscriptPullRequestLine(
            antigravityPlanner(60, [
                { name: 'run_command', args: { CommandLine: '"gh pr create --fill"' } },
            ]),
            scan,
        );
        expect(scan.pendingCreateToolUseIds.size).toBe(1);
        resetTranscriptPullRequestScan(scan);
        expect(scan.pendingCreateToolUseIds.size).toBe(0);
    });
});
