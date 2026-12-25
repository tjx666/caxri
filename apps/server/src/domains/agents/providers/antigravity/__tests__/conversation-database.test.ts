import { Buffer } from 'node:buffer';
import { chmod, link, mkdir, mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { MAX_AGENT_CHAT_IMAGE_BYTES } from '@caxri/protocol';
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
    readAntigravityLatestGenerationUsage,
} from '../conversation-database';
import type { StoreReadFailureReport } from '../diagnostics/store-read-failures';
import { setStoreReadFailureSink } from '../diagnostics/store-read-failures';
import { decodeWireFields, wireMessage } from '../protobuf-wire';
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

    it('skips unwanted protobuf fields while keeping wanted fields intact', () => {
        const nested = encodeMessage([
            [1, 'ignored'],
            [2, 42],
        ]);
        const message = encodeMessage([
            [1, 7],
            [2, 'large-unwanted-payload'],
            [3, nested],
        ]);
        expect(decodeWireFields(message, new Set([1, 3]))).toEqual([
            { number: 1, varint: 7 },
            { number: 3, bytes: nested },
        ]);
        const decoded = decodeWireFields(message, new Set([3]));
        expect(wireMessage(decoded, 3, new Set([2]))).toEqual([{ number: 2, varint: 42 }]);
    });

    it('falls back to normalized model_display_name when response_model is empty', async () => {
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
        const database = new Database(path);
        const usagePayload = encodeMessage([
            [2, 10],
            [3, 5],
        ]);
        const chatModel = encodeMessage([
            [4, usagePayload],
            [21, 'Gemini Neon (High)'],
        ]);
        database.prepare('UPDATE gen_metadata SET data = ? WHERE idx = 0').run(
            encodeMessage([
                [1, chatModel],
                [2, 1],
            ]),
        );
        database.close();
        expect(readAntigravityConversationUsage(path)?.generations[0]?.model).toBe('gemini-neon');

        const claudeDatabase = new Database(path);
        const claudeModel = encodeMessage([
            [4, usagePayload],
            [21, 'Claude Opus 5.5 (High)'],
        ]);
        claudeDatabase.prepare('UPDATE gen_metadata SET data = ? WHERE idx = 0').run(
            encodeMessage([
                [1, claudeModel],
                [2, 1],
            ]),
        );
        claudeDatabase.close();
        expect(readAntigravityConversationUsage(path)?.generations[0]?.model).toBe(
            'claude-opus-5-5',
        );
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
        await expect(readAntigravityUserImageCounts(environment, ID)).resolves.toEqual([2, 0]);
        await expect(readAntigravityUserImage(environment, ID, 0, 0)).resolves.toEqual({
            mediaType: 'image/png',
            data: Buffer.from(png).toString('base64'),
        });
        await expect(readAntigravityUserImage(environment, ID, 0, 1)).resolves.toEqual({
            mediaType: 'image/jpeg',
            data: Buffer.from(jpeg).toString('base64'),
        });
        await expect(readAntigravityUserImage(environment, ID, 0, 2)).resolves.toBeNull();
        await expect(readAntigravityUserImage(environment, ID, 1, 0)).resolves.toBeNull();
        await expect(readAntigravityUserImage(environment, ID, 2, 0)).resolves.toBeUndefined();
        await expect(
            readAntigravityUserImageCounts(environment, 'missing'),
        ).resolves.toBeUndefined();
    });

    it('counts and reads agy 1.6.x .user_uploaded images via uri and source_uri with mixed inline fallback', async () => {
        const parentId = '11111111-2222-4333-8444-555555555555';
        const uploadDirectory = join(
            home,
            '.gemini',
            'antigravity-cli',
            'brain',
            ID,
            '.user_uploaded',
        );
        const parentUploadDirectory = join(
            home,
            '.gemini',
            'antigravity-cli',
            'brain',
            parentId,
            '.user_uploaded',
        );
        await mkdir(uploadDirectory, { recursive: true });
        await mkdir(parentUploadDirectory, { recursive: true });
        const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]);
        const webp = Uint8Array.from([0x52, 0x49, 0x46, 0x46]);
        const gif = Uint8Array.from([0x47, 0x49, 0x46, 0x38]);
        const inlineBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47]);
        const pngPath = join(uploadDirectory, 'uploaded_media_1.png');
        const jpegPath = join(uploadDirectory, 'uploaded_media_2.jpg');
        const webpPath = join(uploadDirectory, 'uploaded_media_3.webp');
        const parentGifPath = join(parentUploadDirectory, 'uploaded_media_parent.gif');
        const missingPath = join(uploadDirectory, 'uploaded_media_missing.png');
        await writeFile(pngPath, png);
        await writeFile(jpegPath, jpeg);
        await writeFile(webpPath, webp);
        await writeFile(parentGifPath, gif);

        await writeAntigravityConversation(home, {
            id: ID,
            turns: [
                {
                    prompt: 'mixed images',
                    at: 1_700_000_000,
                    media: [
                        { mimeType: 'image/png', uri: pngPath, sourceUri: pngPath },
                        { mimeType: 'image/png', uri: missingPath },
                        { mimeType: 'image/jpeg', sourceUri: jpegPath },
                        { mimeType: 'image/webp', uri: pathToFileURL(webpPath).href },
                        { mimeType: 'image/gif', uri: parentGifPath },
                        { mimeType: 'image/png', inlineData: inlineBytes },
                    ],
                },
            ],
        });

        const environment = { homeDirectory: home, variables: {} };
        await expect(readAntigravityUserImageCounts(environment, ID)).resolves.toEqual([6]);
        await expect(readAntigravityUserImage(environment, ID, 0, 0)).resolves.toEqual({
            mediaType: 'image/png',
            data: Buffer.from(png).toString('base64'),
        });
        await expect(readAntigravityUserImage(environment, ID, 0, 1)).resolves.toBeNull();
        await expect(readAntigravityUserImage(environment, ID, 0, 2)).resolves.toEqual({
            mediaType: 'image/jpeg',
            data: Buffer.from(jpeg).toString('base64'),
        });
        await expect(readAntigravityUserImage(environment, ID, 0, 3)).resolves.toEqual({
            mediaType: 'image/webp',
            data: Buffer.from(webp).toString('base64'),
        });
        await expect(readAntigravityUserImage(environment, ID, 0, 4)).resolves.toEqual({
            mediaType: 'image/gif',
            data: Buffer.from(gif).toString('base64'),
        });
        await expect(readAntigravityUserImage(environment, ID, 0, 5)).resolves.toEqual({
            mediaType: 'image/png',
            data: Buffer.from(inlineBytes).toString('base64'),
        });
    });

    it('rejects out-of-scope, symlink, hardlink, empty, and oversized .user_uploaded references', async () => {
        const brainDirectory = join(home, '.gemini', 'antigravity-cli', 'brain');
        const conversationDirectory = join(brainDirectory, ID);
        const uploadDirectory = join(conversationDirectory, '.user_uploaded');
        const outsideDirectory = join(home, 'outside');
        await mkdir(uploadDirectory, { recursive: true });
        await mkdir(outsideDirectory, { recursive: true });

        const secretPath = join(outsideDirectory, 'secret.png');
        const hardlinkTarget = join(outsideDirectory, 'shared.png');
        const hardlinkPath = join(uploadDirectory, 'hardlink.png');
        const symlinkPath = join(uploadDirectory, 'symlink.png');
        const emptyPath = join(uploadDirectory, 'empty.png');
        const oversizedPath = join(uploadDirectory, 'oversized.png');
        const planPath = join(conversationDirectory, 'plan.png');
        const logPath = join(conversationDirectory, '.system_generated', 'logs', 'trace.png');
        await writeFile(secretPath, Uint8Array.from([1, 2, 3]));
        await writeFile(hardlinkTarget, Uint8Array.from([4, 5, 6]));
        await link(hardlinkTarget, hardlinkPath);
        await symlink(secretPath, symlinkPath);
        await writeFile(emptyPath, Uint8Array.from([]));
        await writeFile(oversizedPath, Uint8Array.from([1]));
        await truncate(oversizedPath, MAX_AGENT_CHAT_IMAGE_BYTES + 1);
        await writeFile(planPath, Uint8Array.from([7, 8, 9]));
        await mkdir(join(conversationDirectory, '.system_generated', 'logs'), { recursive: true });
        await writeFile(logPath, Uint8Array.from([10, 11, 12]));

        await writeAntigravityConversation(home, {
            id: ID,
            turns: [
                {
                    prompt: 'reject unsafe media',
                    at: 1_700_000_000,
                    media: [
                        // Structural rejections (not counted at all).
                        { mimeType: 'image/png', uri: secretPath },
                        { mimeType: 'image/png', uri: planPath },
                        { mimeType: 'image/png', uri: logPath },
                        { mimeType: 'image/png', uri: `${uploadDirectory}/../plan.png` },
                        { mimeType: 'image/png', uri: `${uploadDirectory}/sub/../empty.png` },
                        // Structurally valid .user_uploaded names rejected when opened.
                        { mimeType: 'image/png', uri: symlinkPath },
                        { mimeType: 'image/png', uri: hardlinkPath },
                        { mimeType: 'image/png', uri: emptyPath },
                        { mimeType: 'image/png', uri: oversizedPath },
                    ],
                },
            ],
        });

        const environment = { homeDirectory: home, variables: {} };
        await expect(readAntigravityUserImageCounts(environment, ID)).resolves.toEqual([4]);
        for (let index = 0; index < 4; index += 1) {
            // eslint-disable-next-line no-await-in-loop -- checks each rejected slot deterministically
            await expect(readAntigravityUserImage(environment, ID, 0, index)).resolves.toBeNull();
        }

        // A symlinked .user_uploaded directory must also fail closed.
        const linkedId = '22222222-3333-4444-8555-666666666666';
        const linkedConversationDirectory = join(brainDirectory, linkedId);
        await mkdir(linkedConversationDirectory, { recursive: true });
        await symlink(outsideDirectory, join(linkedConversationDirectory, '.user_uploaded'));
        await writeAntigravityConversation(home, {
            id: linkedId,
            turns: [
                {
                    prompt: 'symlinked upload dir',
                    at: 1_700_000_010,
                    media: [
                        {
                            mimeType: 'image/png',
                            uri: join(linkedConversationDirectory, '.user_uploaded', 'secret.png'),
                        },
                    ],
                },
            ],
        });
        await expect(readAntigravityUserImage(environment, linkedId, 0, 0)).resolves.toBeNull();
    });

    it('reads the newest non-zero gen_metadata usage without needing steps', async () => {
        const path = await writeAntigravityConversation(home, {
            id: ID,
            turns: [
                {
                    prompt: 'First',
                    reply: 'Answer 1',
                    at: 1_790_000_000,
                    usage: { input: 100, output: 20, cacheRead: 300, cacheWrite: 10 },
                },
                {
                    prompt: 'Second',
                    reply: 'Answer 2',
                    at: 1_790_000_010,
                    usage: { input: 240, output: 55, cacheRead: 1_500, cacheWrite: 40 },
                },
            ],
        });
        const database = new Database(path);
        // Append trailing zero-usage and empty rows to confirm the reader falls back to the latest non-zero row.
        const zeroRow = encodeMessage([
            [
                1,
                [
                    [
                        4,
                        [
                            [2, 0],
                            [3, 0],
                            [4, 0],
                            [5, 0],
                        ],
                    ],
                ],
            ],
        ]);
        database
            .prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)')
            .run(2, zeroRow, zeroRow.length);
        database
            .prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)')
            .run(3, Buffer.alloc(0), 0);
        // Drop steps to prove this fast path only reads gen_metadata.
        database.exec('DROP TABLE steps');
        database.close();

        const environment = { homeDirectory: home, variables: {} };
        expect(readAntigravityLatestGenerationUsage(environment, ID)).toEqual({
            input: 240,
            output: 55,
            cacheRead: 1_500,
            cacheWrite: 40,
        });
    });

    it('returns undefined without reporting errors for missing, empty, or invalid ids', async () => {
        const reports: StoreReadFailureReport[] = [];
        setStoreReadFailureSink((report) => reports.push(report));
        try {
            const environment = { homeDirectory: home, variables: {} };
            expect(readAntigravityLatestGenerationUsage(environment, '../escape')).toBeUndefined();
            expect(
                readAntigravityLatestGenerationUsage(
                    environment,
                    'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
                ),
            ).toBeUndefined();

            const emptyId = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';
            await writeAntigravityConversation(home, {
                id: emptyId,
                turns: [{ prompt: 'no generation yet', at: 1_790_000_000 }],
            });
            expect(readAntigravityLatestGenerationUsage(environment, emptyId)).toBeUndefined();
            expect(reports).toEqual([]);
        } finally {
            setStoreReadFailureSink(undefined);
        }
    });
});
