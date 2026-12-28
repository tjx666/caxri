import { describe, expect, it } from 'vitest';

import {
    antigravityCommands,
    antigravityInBandError,
    antigravityUsageLimitError,
    isAntigravityNoOpCompaction,
} from '../items';

describe('Antigravity ACP commands and error classification', () => {
    it('withholds /logout and disambiguates native /goal in available commands', () => {
        expect(
            antigravityCommands([
                { name: 'logout', description: 'Sign out' },
                {
                    name: 'goal',
                    description: 'Run until the specified goal is completely finished.',
                },
                { name: 'compact', description: 'Compact' },
            ]),
        ).toEqual([
            {
                name: 'goal',
                description: 'Run until the specified goal is completely finished.',
                goal: true,
            },
            { name: 'compact', description: 'Compact' },
        ]);

        // Duplicate goal commands (custom skill alongside built-in) are not tagged as native goal.
        expect(
            antigravityCommands([
                {
                    name: 'goal',
                    description: 'Run until the specified goal is completely finished.',
                },
                { name: 'goal', description: 'Custom team goal skill' },
            ]),
        ).toEqual([
            { name: 'goal', description: 'Run until the specified goal is completely finished.' },
        ]);

        // Workflow skills are marked steerable while control commands stay turn-exclusive.
        expect(
            antigravityCommands([
                { name: 'logout', description: 'Sign out' },
                { name: 'compact', description: 'Compact' },
                { name: 'usage', description: 'Usage' },
                { name: 'clear', description: 'Clear' },
                { name: 'reset', description: 'Reset' },
                { name: 'review-pr', description: 'Review the open pull request' },
                { name: 'audit-usage', description: 'Audit usage report' },
            ]),
        ).toEqual([
            { name: 'compact', description: 'Compact' },
            { name: 'usage', description: 'Usage' },
            { name: 'clear', description: 'Clear' },
            { name: 'reset', description: 'Reset' },
            { name: 'review-pr', description: 'Review the open pull request', steerable: true },
            { name: 'audit-usage', description: 'Audit usage report', steerable: true },
        ]);
    });

    it('ignores retry notices, ignores backtick-quoted warnings, and detects no-op compaction', () => {
        const message = (text: string) => ({
            id: 'm1',
            turnId: 't1',
            type: 'agentMessage' as const,
            text,
            streaming: false,
        });
        expect(
            antigravityInBandError([message('\n⚠ Model produced invalid output.\n')]),
        ).toBeUndefined();
        expect(
            antigravityInBandError([
                message('\n⚠ Model produced invalid output.\nHere is the real answer.\n'),
            ]),
        ).toBeUndefined();
        expect(
            antigravityInBandError([
                message('\n⚠ Model produced invalid output.\n⚠ PERMISSION_DENIED (code 403): no'),
            ]),
        ).toBe('PERMISSION_DENIED (code 403): no');
        expect(
            antigravityInBandError([
                message('Checked parser:\n⚠ `request failed (code 500)` is handled'),
            ]),
        ).toBeUndefined();
        expect(
            antigravityInBandError([
                message('Working...\n⚠ PERMISSION_DENIED (code 403): access denied'),
            ]),
        ).toBe('PERMISSION_DENIED (code 403): access denied');
        expect(
            antigravityInBandError([
                message('Working...\n⚠ 502 (code 502): upstream gateway failure'),
            ]),
        ).toBe('502 (code 502): upstream gateway failure');
        expect(
            antigravityInBandError([message('Working...\n⚠ request failed: stream idle timeout')]),
        ).toBe('request failed: stream idle timeout');
        expect(
            antigravityInBandError([
                message(
                    'Working...\n⚠ mediaresolve: request inline media budget exceeded: request media exceeds limit 25165824',
                ),
            ]),
        ).toBe(
            'mediaresolve: request inline media budget exceeded: request media exceeds limit 25165824',
        );
        expect(
            antigravityInBandError([
                message(
                    'Working...\n⚠ Unable to process input: the file or media data is empty, corrupted, or malformed.',
                ),
            ]),
        ).toBe(
            'Unable to process input: the file or media data is empty, corrupted, or malformed.',
        );
        expect(
            antigravityInBandError([
                message('Working...\n⚠ Selected model is unavailable for your account.'),
            ]),
        ).toBe('Selected model is unavailable for your account.');
        expect(
            antigravityUsageLimitError('5-hour third-party usage limit reached. Resets in 1h.'),
        ).toMatchObject({ window: 'unknown', resetsAt: expect.any(Number) as number });
        expect(
            antigravityUsageLimitError('Weekly quota limit reached. Resets in 2d.'),
        ).toMatchObject({ window: 'unknown', resetsAt: expect.any(Number) as number });
        expect(
            antigravityUsageLimitError('Your usage limit has been reached. Resets in 30m.'),
        ).toMatchObject({ window: 'unknown', resetsAt: expect.any(Number) as number });
        expect(isAntigravityNoOpCompaction([message('Nothing to compact.')])).toBe(true);
        expect(isAntigravityNoOpCompaction([message('Compacted.')])).toBe(false);
    });
});
