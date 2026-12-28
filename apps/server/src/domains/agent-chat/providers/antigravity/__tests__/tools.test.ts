import { describe, expect, it } from 'vitest';

import { mapAcpPermission, mapAcpToolCall, mergeAcpToolCall } from '../../acp/items';
import { AcpUpdates } from '../../acp/updates';
import {
    antigravityBackgroundTaskId,
    antigravityCommandExitCode,
    antigravityToolCallPlan,
    antigravityToolPresentation,
    isAntigravityBackgroundTaskCall,
    isAntigravityChildToolCallId,
    isAntigravityCommandCanceledTermination,
    isAntigravityManageTaskKill,
} from '../tools';

function call(update: Record<string, unknown>) {
    const merged = mergeAcpToolCall(undefined, { toolCallId: 'call-1', ...update });
    if (!merged) throw new Error('Expected a tool call');
    return merged;
}

describe('antigravityToolPresentation', () => {
    it('names a tool by its Antigravity identifier and reads its PascalCase subject', () => {
        expect(
            mapAcpToolCall(
                call({
                    name: 'view_file',
                    title: 'Read README.md',
                    kind: 'read',
                    status: 'completed',
                    rawInput: { AbsolutePath: '/repo/README.md' },
                }),
                't1',
                false,
                antigravityToolPresentation,
            ),
        ).toMatchObject({ name: 'Read', summary: '/repo/README.md', status: 'completed' });
    });

    it('keeps an unknown tool identifier as its name', () => {
        expect(
            mapAcpToolCall(
                call({ name: 'browser_subagent', title: 'Browse', kind: 'other' }),
                undefined,
                false,
                antigravityToolPresentation,
            ),
        ).toMatchObject({ name: 'browser_subagent' });
    });

    it('reads a shell command from CommandLine and asks for it as a command', () => {
        const command = call({
            name: 'run_command',
            title: 'git status',
            kind: 'execute',
            rawInput: { CommandLine: 'git status --short', Cwd: '/repo' },
        });
        expect(mapAcpToolCall(command, 't1', false, antigravityToolPresentation)).toMatchObject({
            type: 'command',
            command: 'git status --short',
        });
        expect(
            mapAcpPermission(
                command,
                [
                    { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
                    { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
                ],
                antigravityToolPresentation,
            ),
        ).toMatchObject({ kind: 'command', command: 'git status --short' });
    });

    it('marks run_command failed when rawOutput or output reports a non-zero exit code', () => {
        const byField = call({
            name: 'run_command',
            title: 'bun test',
            kind: 'execute',
            status: 'completed',
            rawInput: { CommandLine: 'bun test' },
            rawOutput: { exit_code: 1, combinedOutput: '1 test failed' },
        });
        expect(antigravityCommandExitCode(byField)).toBe(1);
        expect(mapAcpToolCall(byField, 't1', false, antigravityToolPresentation)).toMatchObject({
            type: 'command',
            status: 'failed',
            output: '1 test failed',
        });

        const byText = call({
            name: 'run_command',
            title: 'false',
            kind: 'execute',
            status: 'completed',
            rawInput: { CommandLine: 'false' },
            content: [
                {
                    type: 'content',
                    content: { type: 'text', text: 'Command exited with code 2\nboom' },
                },
            ],
        });
        expect(mapAcpToolCall(byText, 't1', false, antigravityToolPresentation)).toMatchObject({
            type: 'command',
            status: 'failed',
        });
    });

    it('normalizes MCP and Swarm tool calls for shared presentation', () => {
        expect(
            mapAcpToolCall(
                call({
                    name: 'call_mcp_tool',
                    kind: 'other',
                    status: 'completed',
                    rawInput: {
                        ServerName: 'exa',
                        ToolName: 'web_search_exa',
                        Arguments: { query: 'antigravity' },
                    },
                }),
                't1',
                false,
                antigravityToolPresentation,
            ),
        ).toMatchObject({ name: 'mcp__exa__web_search_exa', summary: 'antigravity' });

        expect(
            mapAcpToolCall(
                call({
                    name: 'mcp_linear_get_issue',
                    kind: 'other',
                    status: 'completed',
                    rawInput: { toolSummary: 'Fetch issue' },
                }),
                't1',
                false,
                antigravityToolPresentation,
            ),
        ).toMatchObject({ name: 'mcp__linear__get_issue', summary: 'Fetch issue' });

        expect(
            mapAcpToolCall(
                call({
                    name: 'swarm',
                    kind: 'other',
                    status: 'completed',
                    rawInput: { action: 'add', name: 'reviewer' },
                }),
                't1',
                false,
                antigravityToolPresentation,
            ),
        ).toMatchObject({ name: 'Swarm', summary: 'add @reviewer' });

        expect(
            mapAcpToolCall(
                call({
                    name: 'exit_plan_mode',
                    kind: 'other',
                    status: 'completed',
                    rawInput: { Description: 'Start implementation' },
                }),
                't1',
                false,
                antigravityToolPresentation,
            ),
        ).toMatchObject({ name: 'ExitPlanMode', summary: 'Start implementation' });

        expect(
            mapAcpToolCall(
                call({
                    name: 'generate_image',
                    kind: 'other',
                    status: 'completed',
                    rawInput: { ScriptPath: '/repo/scripts/render.py', toolSummary: 'Render' },
                }),
                't1',
                false,
                antigravityToolPresentation,
            ),
        ).toMatchObject({ name: 'ImageGeneration', summary: '/repo/scripts/render.py' });
    });
});

describe('Antigravity child calls, update_steps, and background commands', () => {
    it('filters forwarded child subagent tool calls without dropping root session calls', () => {
        const root = '11111111-1111-4111-8111-111111111111';
        const child = '22222222-2222-4222-8222-222222222222';
        expect(isAntigravityChildToolCallId(`${child}:call-1`, root)).toBe(true);
        expect(isAntigravityChildToolCallId(`${root}:call-1`, root)).toBe(false);
        expect(isAntigravityChildToolCallId('call-1', root)).toBe(false);
    });

    it('projects update_steps into snapshot.plan and suppresses generic tool rows', () => {
        const applied: unknown[] = [];
        const updates = new AcpUpdates({
            apply: (operations) => applied.push(...operations),
            activeTurnId: () => 't1',
            sessionId: () => '11111111-1111-4111-8111-111111111111',
            presentation: antigravityToolPresentation,
            shouldIgnoreToolCallId: isAntigravityChildToolCallId,
            toolCallPlan: antigravityToolCallPlan,
        });
        updates.onSessionUpdate({
            sessionUpdate: 'tool_call',
            toolCallId: '22222222-2222-4222-8222-222222222222:sub-1',
            name: 'view_file',
            kind: 'read',
            status: 'completed',
        });
        expect(applied).toEqual([]);

        updates.onSessionUpdate({
            sessionUpdate: 'tool_call',
            toolCallId: 'steps-1',
            name: 'update_steps',
            title: 'Run update_steps',
            kind: 'other',
            status: 'completed',
            rawInput: {
                steps: [
                    { title: 'Audit', status: 'done' },
                    { title: 'Patch', status: 'in_progress' },
                    { title: 'Optional', status: 'skipped' },
                    { title: 'Broken', status: 'failed' },
                    { title: 'Verify', status: 'pending' },
                ],
            },
        });
        expect(applied).toEqual([
            {
                op: 'state',
                state: {
                    plan: {
                        turnId: 't1',
                        steps: [
                            { step: 'Audit', status: 'completed' },
                            { step: 'Patch', status: 'inProgress' },
                            { step: 'Optional', status: 'skipped' },
                            { step: 'Broken', status: 'failed' },
                            { step: 'Verify', status: 'pending' },
                        ],
                    },
                },
            },
        ]);
    });

    it('detects the background task placeholder in content blocks or rawOutput', () => {
        const baseCall = {
            id: 'call-1',
            title: 'bun run watch.ts',
            kind: 'execute',
            status: 'in_progress',
            rawInput: { CommandLine: 'bun run watch.ts' },
            content: [],
        };
        expect(
            isAntigravityBackgroundTaskCall({
                ...baseCall,
                content: [
                    {
                        type: 'content',
                        content: {
                            type: 'text',
                            text: 'Tool is running as a background task with task id: abc/task-1',
                        },
                    },
                ],
            }),
        ).toBe(true);
        expect(
            isAntigravityBackgroundTaskCall({
                ...baseCall,
                rawOutput: 'Tool is running as a background task with task id: abc/task-2',
            }),
        ).toBe(true);
        expect(
            isAntigravityBackgroundTaskCall({
                ...baseCall,
                rawOutput: {
                    output: 'Tool is running as a background task with task id: abc/task-3',
                },
            }),
        ).toBe(true);
        expect(isAntigravityBackgroundTaskCall(baseCall)).toBe(false);
        expect(
            antigravityBackgroundTaskId({
                ...baseCall,
                rawOutput: 'Tool is running as a background task with task id: abc/task-42',
            }),
        ).toBe('abc/task-42');
        expect(
            antigravityBackgroundTaskId(
                {
                    ...baseCall,
                    rawOutput:
                        'Created At: 2026-12-23T01:00:00Z\nTool is running as a background task with task id: ROOT-1/task-42',
                },
                'root-1',
            ),
        ).toBe('ROOT-1/task-42');
        expect(
            isAntigravityBackgroundTaskCall(
                {
                    ...baseCall,
                    rawOutput:
                        'Command exited with code 0.\n\nCommand output:\nTool is running as a background task with task id: root-1/task-42',
                },
                'root-1',
            ),
        ).toBe(false);
        expect(
            antigravityBackgroundTaskId(
                {
                    ...baseCall,
                    rawOutput: 'Tool is running as a background task with task id: other/task-1',
                },
                'root-1',
            ),
        ).toBeUndefined();
    });

    it('detects manage_task kill calls and canceled command termination payloads', () => {
        expect(
            isAntigravityManageTaskKill(
                call({
                    name: 'manage_task',
                    kind: 'other',
                    status: 'completed',
                    rawInput: { Action: 'kill', TaskId: 'root/task-1' },
                }),
            ),
        ).toBe(true);
        expect(
            isAntigravityManageTaskKill(
                call({
                    name: 'manage_task',
                    kind: 'other',
                    status: 'completed',
                    rawInput: { Action: 'status', TaskId: 'root/task-1' },
                }),
            ),
        ).toBe(false);

        const canceled = call({
            name: 'run_command',
            kind: 'execute',
            status: 'failed',
            rawOutput: {
                exit_code: -1,
                output: 'Command was terminated by signal or canceled.\n',
            },
        });
        expect(
            isAntigravityCommandCanceledTermination(canceled, antigravityCommandExitCode(canceled)),
        ).toBe(true);

        const regularFailure = call({
            name: 'run_command',
            kind: 'execute',
            status: 'failed',
            rawOutput: { exit_code: 1, output: 'Command exited with code 1.' },
        });
        expect(
            isAntigravityCommandCanceledTermination(
                regularFailure,
                antigravityCommandExitCode(regularFailure),
            ),
        ).toBe(false);
    });

    it('projects send_message into a bounded single-line summary', () => {
        const longMessage = `${'alpha '.repeat(25)}\nsecond line should be dropped`;
        const presentation = mapAcpToolCall(
            call({
                name: 'send_message',
                kind: 'other',
                status: 'completed',
                rawInput: { Recipient: 'reviewer-agent', Message: longMessage },
            }),
            't1',
            false,
            antigravityToolPresentation,
        );
        expect(presentation.type).toBe('toolCall');
        if (presentation.type !== 'toolCall') return;
        expect(presentation.name).toBe('SendMessage');
        expect(presentation.summary).toMatch(/^to reviewer-agent: alpha /u);
        expect(presentation.summary).not.toContain('\n');
        expect(presentation.summary?.length).toBeLessThanOrEqual(80);
    });
});
