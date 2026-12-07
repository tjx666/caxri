import { Buffer } from 'node:buffer';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readAntigravityUserImage, readAntigravityUserImageCounts } from '../conversation/images';
import {
    antigravityConversationId,
    antigravityConversationStamp,
    classifyAntigravityReadFailure,
    readAntigravityConversation,
    readAntigravityConversationHead,
    readAntigravityConversationHeadResult,
    readAntigravityConversationResult,
    readAntigravityConversationSummary,
    readAntigravityConversationUsage,
} from '../conversation-database';
import type { StoreReadFailureReport } from '../diagnostics/store-read-failures';
import { setStoreReadFailureSink } from '../diagnostics/store-read-failures';
import { decodeWireFields } from '../protobuf-wire';
import { writeAntigravityConversation } from './fixtures/conversation-database';
import { encodeMessage } from './fixtures/protobuf-encode';

const ID = '0d5a5fdf-001d-44f8-b06c-ece668b72852';
const PROJECT = '/workspace/demo-app';
const NOT_A_DATABASE = 'not sqlite, but long enough to be read as a database header'.repeat(8);

describe('Antigravity conversation database', () => {
    let home: string;

    beforeEach(async () => {
        home = await mkdtemp(join(tmpdir(), 'caxri-antigravity-db-'));
    });

    afterEach(async () => {
        await rm(home, { force: true, recursive: true });
    });

    it('reads visible messages, per-call usage, and step times without thinking text', async () => {
        const path = await writeAntigravityConversation(home, {
            id: ID,
            cwd: PROJECT,
            title: 'Fix invoice rounding',
            turns: [
                {
                    prompt: 'Why does the invoice total drift?',
                    reply: 'Rounding happens per line item.',
                    at: 1_790_000_000,
                    model: 'gemini-3-flash',
                    usage: { input: 1200, output: 300, cacheRead: 4000, reasoning: 200 },
                },
                { prompt: 'Thanks', at: 1_790_000_100 },
            ],
        });
        await chmod(path, 0o444);

        const conversation = readAntigravityConversation(path);

        expect(conversation).toEqual({
            source: 17,
            messages: [
                { role: 'user', text: 'Why does the invoice total drift?' },
                { role: 'assistant', text: 'Rounding happens per line item.' },
                { role: 'user', text: 'Thanks' },
            ],
            generations: [
                {
                    index: 0,
                    at: 1_790_000_001_000,
                    model: 'gemini-3-flash',
                    input: 1200,
                    output: 300,
                    cacheRead: 4000,
                    cacheWrite: 0,
                    reasoning: 200,
                },
            ],
            activity: [1_790_000_000_000, 1_790_000_001_000, 1_790_000_100_000],
        });
        expect(JSON.stringify(conversation)).not.toContain('thinking');
        expect(
            readAntigravityConversationSummary({ homeDirectory: home, variables: {} }, ID),
        ).toEqual({ cwd: PROJECT, title: 'Fix invoice rounding' });
    });

    it('reads usage without the message payloads and the head without step metadata', async () => {
        const path = await writeAntigravityConversation(home, {
            id: ID,
            turns: [
                {
                    prompt: '',
                    reply: 'Which file?',
                    at: 1_790_000_000,
                    usage: { input: 10, output: 5 },
                },
                { prompt: 'The invoice module', at: 1_790_000_100 },
            ],
        });
        const full = readAntigravityConversation(path);
        // Dropping a column proves a reader never selects it: the full reader, which needs both, stops reading.
        const database = new Database(path);
        database.exec('ALTER TABLE steps DROP COLUMN step_payload');
        database.close();
        expect(readAntigravityConversation(path)).toBeUndefined();
        expect(readAntigravityConversationUsage(path)).toEqual({
            activity: full?.activity,
            generations: full?.generations,
        });

        const headPath = await writeAntigravityConversation(home, {
            id: '1d5a5fdf-001d-44f8-b06c-ece668b72852',
            source: 16,
            turns: [
                { prompt: '', at: 1_790_000_000 },
                { prompt: 'The invoice module', at: 1_790_000_100 },
            ],
        });
        const headDatabase = new Database(headPath);
        headDatabase.exec('ALTER TABLE steps DROP COLUMN metadata');
        headDatabase.close();
        expect(readAntigravityConversationHead(headPath)).toEqual({
            source: 16,
            firstPrompt: 'The invoice module',
        });
    });

    it('reads a file that is not a database as no conversation', async () => {
        const path = join(home, 'broken.db');
        await writeFile(path, 'not sqlite');
        expect(readAntigravityConversation(path)).toBeUndefined();
        expect(readAntigravityConversation(join(home, 'missing.db'))).toBeUndefined();
    });

    it('names why a read failed with a closed reason', async () => {
        const missing = join(home, 'missing.db');
        expect(readAntigravityConversationResult(missing)).toEqual({
            ok: false,
            reason: 'missing',
        });

        const corrupt = join(home, 'corrupt.db');
        await writeFile(corrupt, NOT_A_DATABASE);
        expect(readAntigravityConversationResult(corrupt)).toEqual({
            ok: false,
            reason: 'corrupt',
        });

        const changed = await writeAntigravityConversation(home, { id: ID, turns: [] });
        const database = new Database(changed);
        database.exec('DROP TABLE steps');
        database.close();
        expect(readAntigravityConversationResult(changed)).toEqual({
            ok: false,
            reason: 'schema',
        });
        expect(readAntigravityConversationHeadResult(changed)).toEqual({
            ok: false,
            reason: 'schema',
        });
    });

    it('classifies better-sqlite3 result codes', () => {
        expect(classifyAntigravityReadFailure({ code: 'SQLITE_BUSY' }, '/x')).toBe('locked');
        expect(classifyAntigravityReadFailure({ code: 'SQLITE_LOCKED' }, '/x')).toBe('locked');
        expect(classifyAntigravityReadFailure({ code: 'SQLITE_CORRUPT' }, '/x')).toBe('corrupt');
        expect(classifyAntigravityReadFailure({ code: 'SQLITE_NOTADB' }, '/x')).toBe('corrupt');
        expect(
            classifyAntigravityReadFailure(
                { code: 'SQLITE_ERROR', message: 'no such column: metadata' },
                '/x',
            ),
        ).toBe('schema');
        expect(classifyAntigravityReadFailure({ code: 'SQLITE_IOERR' }, '/x')).toBe('unreadable');
    });

    it('reports a failing read per streak and at each doubling, never a missing file', async () => {
        const reports: StoreReadFailureReport[] = [];
        setStoreReadFailureSink((report) => reports.push(report));
        try {
            const corrupt = join(home, 'corrupt.db');
            await writeFile(corrupt, NOT_A_DATABASE);
            for (let attempt = 0; attempt < 5; attempt += 1) readAntigravityConversation(corrupt);
            readAntigravityConversation(join(home, 'missing.db'));
            expect(reports).toEqual([
                { site: 'conversation', reason: 'corrupt', count: 1 },
                { site: 'conversation', reason: 'corrupt', count: 2 },
                { site: 'conversation', reason: 'corrupt', count: 4 },
            ]);

            const good = await writeAntigravityConversation(home, { id: ID, turns: [] });
            readAntigravityConversation(good);
            readAntigravityConversation(corrupt);
            expect(reports.at(-1)).toEqual({ site: 'conversation', reason: 'corrupt', count: 1 });
        } finally {
            setStoreReadFailureSink(undefined);
        }
    });

    it('covers the write-ahead log in the conversation stamp', async () => {
        const path = await writeAntigravityConversation(home, { id: ID, turns: [] });
        const before = await antigravityConversationStamp(path);
        await writeFile(`${path}-wal`, 'x'.repeat(128));
        const after = await antigravityConversationStamp(path);
        expect(after?.size).toBe((before?.size ?? 0) + 128);
    });

    it('accepts only conversation id file names', () => {
        expect(antigravityConversationId(`${ID}.db`)).toBe(ID);
        expect(antigravityConversationId(`${ID}.db-wal`)).toBeUndefined();
        expect(antigravityConversationId('conversation_summaries.db')).toBeUndefined();
    });

    it('stops at a truncated field instead of throwing', () => {
        const message = encodeMessage([
            [1, 15],
            [20, 'answer'],
        ]);
        expect(decodeWireFields(message.subarray(0, -2))).toEqual([{ number: 1, varint: 15 }]);
    });

    it('counts and reads inline raster images from USER_INPUT media fields only', async () => {
        const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]);
        await writeAntigravityConversation(home, {
            id: ID,
            turns: [
                {
                    prompt: '[Image #1] [Image #2] compare these',
                    at: 1_700_000_000,
                    media: [
                        { mimeType: 'image/png', inlineData: png },
                        // Unsupported MIME and path-only media are ignored.
                        { mimeType: 'application/pdf', inlineData: Uint8Array.from([1, 2, 3]) },
                        { mimeType: 'image/png', uri: '/etc/passwd' },
                        { mimeType: 'image/jpeg', inlineData: jpeg },
                    ],
                },
                {
                    prompt: 'no images here',
                    at: 1_700_000_010,
                },
            ],
        });
        const environment = { homeDirectory: home, variables: {} };
        expect(readAntigravityUserImageCounts(environment, ID)).toEqual([2, 0]);
        expect(readAntigravityUserImage(environment, ID, 0, 0)).toEqual({
            mediaType: 'image/png',
            data: Buffer.from(png).toString('base64'),
        });
        expect(readAntigravityUserImage(environment, ID, 0, 1)).toEqual({
            mediaType: 'image/jpeg',
            data: Buffer.from(jpeg).toString('base64'),
        });
        expect(readAntigravityUserImage(environment, ID, 0, 2)).toBeNull();
        expect(readAntigravityUserImage(environment, ID, 1, 0)).toBeNull();
        expect(readAntigravityUserImage(environment, ID, 2, 0)).toBeUndefined();
        expect(readAntigravityUserImageCounts(environment, 'missing')).toBeUndefined();
    });
});
