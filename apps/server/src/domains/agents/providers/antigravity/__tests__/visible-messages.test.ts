import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readAntigravityVisibleMessages } from '../conversation/visible-messages';
import { writeAntigravityConversation } from './fixtures/conversation-database';

const ID = '2f2f7b1a-7563-4119-bf5d-6969b2323e4a';

describe('readAntigravityVisibleMessages', () => {
    let home: string;

    beforeEach(async () => {
        home = await mkdtemp(join(tmpdir(), 'caxri-antigravity-visible-'));
    });

    afterEach(async () => {
        await rm(home, { force: true, recursive: true });
    });

    it('streams visible messages in oldest-first order, strips injected envelopes, and flags truncation', async () => {
        const path = await writeAntigravityConversation(home, {
            id: ID,
            cwd: '/workspace/demo',
            turns: [
                {
                    prompt: 'Oldest turn',
                    reply: 'Oldest reply',
                    at: 1_790_000_000,
                },
                {
                    prompt: '# AGENTS.md instructions\nHidden instructions',
                    reply: 'Visible middle reply',
                    at: 1_790_000_010,
                },
                {
                    prompt: 'Latest question\n<system-reminder>hidden</system-reminder>',
                    reply: 'Latest answer',
                    at: 1_790_000_020,
                },
            ],
        });

        const full = readAntigravityVisibleMessages(path, {
            maxMessages: 20,
            maxRetainedChars: 10_000,
        });
        expect(full).toEqual({
            messages: [
                { role: 'user', text: 'Oldest turn' },
                { role: 'assistant', text: 'Oldest reply' },
                { role: 'assistant', text: 'Visible middle reply' },
                { role: 'user', text: 'Latest question' },
                { role: 'assistant', text: 'Latest answer' },
            ],
            isTruncated: false,
        });

        const bounded = readAntigravityVisibleMessages(path, {
            maxMessages: 2,
            maxRetainedChars: 10_000,
        });
        expect(bounded).toEqual({
            messages: [
                { role: 'user', text: 'Latest question' },
                { role: 'assistant', text: 'Latest answer' },
            ],
            isTruncated: true,
        });
    });

    it('returns undefined when the database file does not exist', () => {
        expect(
            readAntigravityVisibleMessages(join(home, 'missing.db'), {
                maxMessages: 10,
                maxRetainedChars: 1_000,
            }),
        ).toBeUndefined();
    });
});
