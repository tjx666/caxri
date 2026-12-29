import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { normalizeModelDisplayName } from '../conversation/generations';
import { readAntigravityConversationUsage } from '../conversation-database';
import { writeAntigravityConversation } from './fixtures/conversation-database';
import { encodeMessage } from './fixtures/protobuf-encode';

const ID = '2d5a5fdf-001d-44f8-b06c-ece668b72852';

describe('normalizeModelDisplayName', () => {
    it('maps Orchestrator display variants while stripping ordinary effort suffixes', () => {
        expect(normalizeModelDisplayName('Orchestrator (Neon)')).toBe(
            'gemini-pro-orchestrator-neon',
        );
        expect(normalizeModelDisplayName('Orchestrator (Carbon)')).toBe('gemini-pro-orchestrator');
        expect(normalizeModelDisplayName('Orchestrator (G1 Pro)')).toBe(
            'gemini-pro-orchestrator-g1-pro',
        );
        expect(normalizeModelDisplayName('Gemini Neon (High)')).toBe('gemini-neon');
        expect(normalizeModelDisplayName('Claude Opus 5.5 (High)')).toBe('claude-opus-5-5');
    });
});

describe('Antigravity generation display fallback', () => {
    let home: string;

    beforeEach(async () => {
        home = await mkdtemp(join(tmpdir(), 'caxri-agy-gen-'));
    });

    afterEach(async () => {
        await rm(home, { force: true, recursive: true });
    });

    it('falls back to normalized Orchestrator variants when response_model is empty', async () => {
        const path = await writeAntigravityConversation(home, {
            id: ID,
            turns: [
                {
                    prompt: 'Display fallback',
                    reply: 'Reply',
                    at: 1_790_000_000,
                    model: '',
                    usage: { input: 10, output: 5 },
                },
            ],
        });
        const usagePayload = encodeMessage([
            [2, 10],
            [3, 5],
        ]);
        for (const [displayName, expected] of [
            ['Orchestrator (Neon)', 'gemini-pro-orchestrator-neon'],
            ['Orchestrator (Carbon)', 'gemini-pro-orchestrator'],
        ] as const) {
            const database = new Database(path);
            const chatModel = encodeMessage([
                [4, usagePayload],
                [21, displayName],
            ]);
            database.prepare('UPDATE gen_metadata SET data = ? WHERE idx = 0').run(
                encodeMessage([
                    [1, chatModel],
                    [2, 1],
                ]),
            );
            database.close();
            expect(readAntigravityConversationUsage(path)?.generations[0]?.model).toBe(expected);
        }
    });
});
