import { agentChatTaskPatchSchema, serverEventSchema } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { decodeChildTranscriptLines } from '../transcript';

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
