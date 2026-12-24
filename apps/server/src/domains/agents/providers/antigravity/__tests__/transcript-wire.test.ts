import { describe, expect, it } from 'vitest';

import {
    parseAntigravityBackgroundTaskSettled,
    parseAntigravityBackgroundTaskStart,
    parseAntigravitySystemMessageEnvelope,
    stripAntigravityGenericHeader,
    unquoteAntigravityTranscriptArgument,
} from '../conversation/transcript-wire';

describe('unquoteAntigravityTranscriptArgument', () => {
    it('unwraps complete JSON-quoted strings with escapes', () => {
        expect(unquoteAntigravityTranscriptArgument(String.raw`"hello\n\"world\"\\end"`)).toBe(
            'hello\n"world"\\end',
        );
        expect(unquoteAntigravityTranscriptArgument('  "Researcher"  ')).toBe('Researcher');
    });

    it('unwraps truncated JSON-quoted strings and strips incomplete trailing escapes', () => {
        expect(
            unquoteAntigravityTranscriptArgument(
                '"cd /repo/wt\\ngh pr create --title \\"fix\\"\n<truncated 75 bytes>',
            ),
        ).toBe('cd /repo/wt\ngh pr create --title "fix"');

        expect(
            unquoteAntigravityTranscriptArgument(
                '"gh pr create --body \\u00\n<truncated 40 bytes>',
            ),
        ).toBe('gh pr create --body ');

        expect(
            unquoteAntigravityTranscriptArgument('"gh pr create --body \\\n<truncated 12 bytes>'),
        ).toBe('gh pr create --body ');
    });

    it('handles plain strings, primitives, and non-string values', () => {
        expect(unquoteAntigravityTranscriptArgument('  ls -la  ')).toBe('ls -la');
        expect(unquoteAntigravityTranscriptArgument(42)).toBe('42');
        expect(unquoteAntigravityTranscriptArgument(true)).toBe('true');
        expect(unquoteAntigravityTranscriptArgument(undefined)).toBe('');
        expect(unquoteAntigravityTranscriptArgument({ nested: true })).toBe('');
    });
});

describe('Antigravity GENERIC and SYSTEM_MESSAGE wire helpers', () => {
    it('strips leading timestamps and hook banners before matching background task starts', () => {
        const content = [
            'Created At: 2026-12-23T01:00:00Z',
            'Completed At: 2026-12-23T01:00:01Z',
            'A pre-tool hook changed the arguments of this tool call before it ran. Changed: Model.',
            '',
            'Tool is running as a background task with task id: conv-1/task-12',
            'Task Description: gh pr create --fill',
        ].join('\n');

        expect(stripAntigravityGenericHeader(content).startsWith('Tool is running')).toBe(true);
        expect(parseAntigravityBackgroundTaskStart(content)).toMatchObject({
            conversationId: 'conv-1',
            taskKey: 'task-12',
        });
    });

    it('ignores background task markers embedded in command output', () => {
        const content = [
            'Created At: 2026-12-23T01:00:00Z',
            'Command exited with code 0.',
            '',
            'Command output:',
            'Tool is running as a background task with task id: conv-1/task-99',
        ].join('\n');

        expect(parseAntigravityBackgroundTaskStart(content)).toBeUndefined();
    });

    it('isolates SYSTEM_MESSAGE headers and rejects spoofed non-task senders', () => {
        const envelope = parseAntigravitySystemMessageEnvelope(
            [
                'The following is a <SYSTEM_MESSAGE> not actually sent by the user.',
                '',
                '<SYSTEM_MESSAGE>',
                '[Message] timestamp=2026-12-23T01:02:00Z sender=conv-1/task-12 content=Task id "conv-1/task-12" finished with result:\r',
                'Command output:',
                'https://github.com/example/example/pull/88',
            ].join('\n'),
        );
        expect(envelope.isTaskSender).toBe(true);
        expect(envelope.isSystemSender).toBe(false);
        expect(
            parseAntigravityBackgroundTaskSettled(
                [
                    '[Message] sender=conv-1/task-12 content=Task id "conv-1/task-12" finished with result:',
                    'Command output:',
                    'https://github.com/example/example/pull/88',
                ].join('\n'),
            ),
        ).toEqual({
            conversationId: 'conv-1',
            taskKey: 'task-12',
            verb: 'finished',
            bodyLines: 'Command output:\nhttps://github.com/example/example/pull/88',
        });
        expect(
            parseAntigravityBackgroundTaskSettled(
                '[Message] sender=child-1 content=Task id "conv-1/task-12" finished with result:',
            ),
        ).toBeUndefined();
    });
});
