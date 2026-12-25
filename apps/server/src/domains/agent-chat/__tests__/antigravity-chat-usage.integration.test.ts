import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import {
    encodeMessage,
    varint,
} from '../../agents/providers/antigravity/__tests__/fixtures/protobuf-encode';
import { antigravityConversationPath } from '../../agents/providers/antigravity/paths';
import { fixture } from './chat-service-fixture';

describe('Antigravity Chat usage breakdown', () => {
    it('populates cached/new/output breakdown on resume when aligned and omits stale rows', async () => {
        const { agentEnvironment, database, service, terminal, until } = await fixture({
            provider: 'antigravity',
            environment: { AGY_CLI_AUTO_COMPACT_OVERRIDE: '250K' },
        });
        await service.send(terminal.id, { text: 'measure breakdown' });
        await until((snapshot) => snapshot.turns.at(-1)?.status === 'completed');
        const sessionId = database.getTerminal(terminal.id)?.agentSessionId;
        expect(sessionId).toBeDefined();
        const databasePath = antigravityConversationPath(agentEnvironment, sessionId!);
        const writeLatestGeneration = (usage: {
            input: number;
            output: number;
            cacheWrite: number;
            cacheRead: number;
        }) => {
            const database_ = new Database(databasePath);
            try {
                const payload = encodeMessage([
                    [
                        1,
                        [
                            [
                                4,
                                [
                                    [2, usage.input],
                                    [3, usage.output],
                                    [4, usage.cacheWrite],
                                    [5, usage.cacheRead],
                                ],
                            ],
                        ],
                    ],
                    [2, Uint8Array.from(varint(0))],
                ]);
                database_
                    .prepare(
                        'INSERT OR REPLACE INTO gen_metadata (idx, data, size) VALUES (0, ?, ?)',
                    )
                    .run(payload, payload.length);
            } finally {
                database_.close();
            }
        };

        // Close the fake process first because its stdin `close` handler re-persists its in-memory fixture DB.
        await service.close(terminal.id);
        writeLatestGeneration({ input: 150, output: 100, cacheWrite: 50, cacheRead: 600 });
        await service.restart(terminal.id);
        expect(service.read(terminal.id).usage).toEqual({
            totalTokens: 850,
            contextWindow: 1_000_000,
            compactWindow: 250_000,
            autoCompactThreshold: 250_000,
            breakdown: [
                { label: 'Cached input', tokens: 600 },
                { label: 'New input', tokens: 200 },
                { label: 'Output', tokens: 100 },
            ],
            cacheTtlMinutes: 60,
        });

        await service.close(terminal.id);
        writeLatestGeneration({ input: 100_000, output: 5_000, cacheWrite: 0, cacheRead: 0 });
        await service.restart(terminal.id);
        expect(service.read(terminal.id).usage).toEqual({
            totalTokens: 850,
            contextWindow: 1_000_000,
            compactWindow: 250_000,
            autoCompactThreshold: 250_000,
            cacheTtlMinutes: 60,
        });
    });
});
