import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { isAntigravityLatestStepCheckpoint } from '../conversation-database';
import type { StoreReadFailureReport } from '../diagnostics/store-read-failures';
import { setStoreReadFailureSink } from '../diagnostics/store-read-failures';
import { writeAntigravityConversation } from './fixtures/conversation-database';

const ID = '0d5a5fdf-001d-44f8-b06c-ece668b72852';

describe('isAntigravityLatestStepCheckpoint', () => {
    let home: string;

    beforeEach(async () => {
        home = await mkdtemp(join(tmpdir(), 'caxri-antigravity-checkpoint-'));
    });

    afterEach(async () => {
        await rm(home, { force: true, recursive: true });
    });

    it('detects when the latest recorded step is a completed CHECKPOINT compaction', async () => {
        const environment = { homeDirectory: home, variables: {} };
        const path = await writeAntigravityConversation(home, {
            id: ID,
            turns: [{ prompt: 'hello', reply: 'hi', at: 1_790_000_000 }],
        });
        expect(isAntigravityLatestStepCheckpoint(environment, ID)).toBe(false);

        const database = new Database(path);
        database.prepare('INSERT INTO steps (idx, step_type, status) VALUES (?, 23, 1)').run(2);
        expect(isAntigravityLatestStepCheckpoint(environment, ID)).toBe(false);

        database.prepare('UPDATE steps SET status = 3 WHERE idx = 2').run();
        expect(isAntigravityLatestStepCheckpoint(environment, ID)).toBe(true);

        database.prepare('INSERT INTO steps (idx, step_type, status) VALUES (?, 14, 3)').run(3);
        database.close();
        expect(isAntigravityLatestStepCheckpoint(environment, ID)).toBe(false);
    });

    it('returns false without reporting errors for missing or invalid conversation ids', () => {
        const reports: StoreReadFailureReport[] = [];
        setStoreReadFailureSink((report) => reports.push(report));
        try {
            const environment = { homeDirectory: home, variables: {} };
            expect(isAntigravityLatestStepCheckpoint(environment, '../escape')).toBe(false);
            expect(
                isAntigravityLatestStepCheckpoint(
                    environment,
                    'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
                ),
            ).toBe(false);
            expect(reports).toEqual([]);
        } finally {
            setStoreReadFailureSink(undefined);
        }
    });
});
