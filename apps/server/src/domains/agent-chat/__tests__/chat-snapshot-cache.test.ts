import { Buffer } from 'node:buffer';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AgentChatItem, AgentChatSnapshot } from '@caxri/protocol';
import { emptyAgentChatSnapshot } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CaxriDatabase } from '../../db';
import { ChatProjection } from '../chat-projection';
import { chatStateStore } from '../chat-state-store';
import type { ChatState } from '../chat-states';
import { restoreChatChoice } from '../model-choice/chat-choice';
import {
    MAX_PERSISTED_CHAT_ITEMS,
    MAX_PERSISTED_CHAT_SNAPSHOT_BYTES,
    parseCachedChatSnapshot,
    serializeChatTailSnapshot,
} from '../snapshot-cache/cache';

const temporaryDirectories: string[] = [];

afterEach(() => {
    while (temporaryDirectories.length > 0) {
        const directory = temporaryDirectories.pop();
        if (directory) rmSync(directory, { recursive: true, force: true });
    }
});

function createDatabase(): { db: CaxriDatabase; terminalId: string } {
    const directory = mkdtempSync(join(tmpdir(), 'caxri-chat-snapshot-cache-'));
    temporaryDirectories.push(directory);
    const database = new CaxriDatabase(join(directory, 'caxri.sqlite'));
    const project = database.createProject(directory);
    const { session } = database.createSession(project.id, null);
    const chat = database.createTerminal(session.id, 'antigravity', undefined, 'chat');
    return { db: database, terminalId: chat.id };
}

function makeItem(index: number, overrides: Partial<AgentChatItem> = {}): AgentChatItem {
    return {
        id: `item-${index}`,
        turnId: `turn-${Math.floor(index / 2)}`,
        type: 'agentMessage',
        text: `Message ${index}`,
        streaming: false,
        ...overrides,
    } as AgentChatItem;
}

function makeLogger(): StructuredLogger {
    return {
        write: vi.fn(),
        child: vi.fn(),
    } as unknown as StructuredLogger;
}

describe('chat-snapshot-cache serialization and parsing', () => {
    it('rejects active turns and empty snapshots', () => {
        const empty = emptyAgentChatSnapshot('terminal-1');
        expect(serializeChatTailSnapshot(empty)).toBeUndefined();

        const active: AgentChatSnapshot = {
            ...empty,
            activeTurnId: 'turn-1',
            items: [makeItem(1)],
            turns: [{ id: 'turn-1', status: 'running' }],
        };
        expect(serializeChatTailSnapshot(active)).toBeUndefined();
    });

    it('strips transient state, settles streaming flags, trims to 80 items, and enforces the byte budget', () => {
        const items = Array.from({ length: MAX_PERSISTED_CHAT_ITEMS + 15 }, (_, index) =>
            makeItem(index, { streaming: index === MAX_PERSISTED_CHAT_ITEMS + 14 }),
        );
        const turns = Array.from({ length: Math.ceil(items.length / 2) }, (_, index) => ({
            id: `turn-${index}`,
            status: 'completed' as const,
        }));
        const snapshot: AgentChatSnapshot = {
            ...emptyAgentChatSnapshot('terminal-1'),
            revision: 42,
            historyId: 'hist-1',
            status: 'ready',
            failure: { reason: 'process_exited' },
            operation: 'compacting',
            operationStartedAt: 10,
            requests: [{ id: 'req-1', kind: 'command', command: 'echo hi' }],
            queue: [{ id: 'q-1', text: 'later' }],
            queuePaused: true,
            queuePauseReason: 'stopped',
            tasks: [
                {
                    id: 't-1',
                    kind: 'shell',
                    title: 'bg',
                    status: 'running',
                    isBackground: true,
                    canStop: false,
                },
            ],
            items,
            turns,
            truncated: false,
        };

        const json = serializeChatTailSnapshot(snapshot);
        expect(json).toBeDefined();
        const parsed = parseCachedChatSnapshot(
            { agentSessionId: 'sess-1', snapshotJson: json!, updatedAt: 1 },
            'sess-1',
            'terminal-1',
        );
        expect(parsed).toBeDefined();
        expect(parsed?.status).toBe('stopped');
        expect(parsed?.revision).toBe(0);
        expect(parsed?.historyId).toBe('hist-1');
        expect(parsed?.items).toHaveLength(MAX_PERSISTED_CHAT_ITEMS);
        expect(parsed?.items[0]?.id).toBe('item-15');
        expect(parsed?.items.at(-1)).toMatchObject({ streaming: false });
        expect(parsed?.truncated).toBe(true);
        expect(parsed?.requests).toEqual([]);
        expect(parsed?.failure).toBeUndefined();
        expect(parsed?.operation).toBeUndefined();
        expect(parsed?.queue).toBeUndefined();
        expect(parsed?.tasks).toBeUndefined();
        const keptTurnIds = new Set(parsed?.items.map((item) => item.turnId));
        expect(parsed?.turns.every((turn) => keptTurnIds.has(turn.id))).toBe(true);

        const oversized: AgentChatSnapshot = {
            ...emptyAgentChatSnapshot('terminal-1'),
            items: Array.from({ length: 10 }, (_, index) =>
                makeItem(index, { text: 'x'.repeat(45_000) }),
            ),
            turns: Array.from({ length: 5 }, (_, index) => ({
                id: `turn-${index}`,
                status: 'completed' as const,
            })),
        };
        const boundedJson = serializeChatTailSnapshot(oversized);
        expect(boundedJson).toBeDefined();
        expect(Buffer.byteLength(boundedJson!, 'utf8')).toBeLessThanOrEqual(
            MAX_PERSISTED_CHAT_SNAPSHOT_BYTES,
        );
        const bounded = JSON.parse(boundedJson!) as AgentChatSnapshot;
        expect(bounded.truncated).toBe(true);
        expect(bounded.items.length).toBeLessThan(10);

        const singleTooLarge: AgentChatSnapshot = {
            ...emptyAgentChatSnapshot('terminal-1'),
            items: [makeItem(0, { text: 'x'.repeat(MAX_PERSISTED_CHAT_SNAPSHOT_BYTES) })],
            turns: [{ id: 'turn-0', status: 'completed' }],
        };
        expect(serializeChatTailSnapshot(singleTooLarge)).toBeUndefined();
    });

    it('fails open on mismatched session, terminal, corrupt JSON, or schema mismatch', () => {
        const validJson = serializeChatTailSnapshot({
            ...emptyAgentChatSnapshot('terminal-1'),
            items: [makeItem(1)],
            turns: [{ id: 'turn-0', status: 'completed' }],
        })!;

        expect(
            parseCachedChatSnapshot(
                { agentSessionId: 'sess-1', snapshotJson: validJson, updatedAt: 1 },
                'sess-2',
                'terminal-1',
            ),
        ).toBeUndefined();
        expect(
            parseCachedChatSnapshot(
                { agentSessionId: 'sess-1', snapshotJson: validJson, updatedAt: 1 },
                'sess-1',
                'terminal-other',
            ),
        ).toBeUndefined();
        expect(
            parseCachedChatSnapshot(
                { agentSessionId: 'sess-1', snapshotJson: '{broken', updatedAt: 1 },
                'sess-1',
                'terminal-1',
            ),
        ).toBeUndefined();
        expect(
            parseCachedChatSnapshot(
                { agentSessionId: 'sess-1', snapshotJson: '{"bad":true}', updatedAt: 1 },
                'sess-1',
                'terminal-1',
            ),
        ).toBeUndefined();
    });
});

describe('ChatProjection.hydrateFromCache', () => {
    it('preserves historyId across hydration and a matching full replay', () => {
        const projection = new ChatProjection({
            terminalId: 'terminal-1',
            revision: 7,
            taskRevisionFloors: new Map(),
            logger: makeLogger(),
            send: () => {},
            onChange: () => {},
            delegatedTask: () => ({}),
        });
        const cached: AgentChatSnapshot = {
            ...emptyAgentChatSnapshot('terminal-1'),
            historyId: 'hist-stable',
            items: [makeItem(2), makeItem(3)],
            turns: [{ id: 'turn-1', status: 'completed' }],
            truncated: true,
        };
        projection.hydrateFromCache(cached);
        expect(projection.snapshot.revision).toBe(7);
        expect(projection.snapshot.historyId).toBe('hist-stable');
        expect(projection.snapshot.status).toBe('stopped');

        projection.apply([
            { op: 'reset' },
            { op: 'upsertItem', item: makeItem(1) },
            { op: 'upsertItem', item: makeItem(2) },
            { op: 'upsertItem', item: makeItem(3) },
            {
                op: 'state',
                state: {
                    turns: [
                        { id: 'turn-0', status: 'completed' },
                        { id: 'turn-1', status: 'completed' },
                    ],
                },
            },
        ]);
        expect(projection.snapshot.historyId).toBe('hist-stable');
    });
});

describe('restoreChatChoice deduplication', () => {
    it('merges start defaults with stored choice into a single configure call for Antigravity', async () => {
        const { db: database, terminalId } = createDatabase();
        chatStateStore(database).setChoice(terminalId, { model: 'gemini-pro' });
        const configure = vi.fn().mockResolvedValue(undefined);
        const logger = makeLogger();
        const projection = new ChatProjection({
            terminalId,
            revision: 0,
            taskRevisionFloors: new Map(),
            logger,
            send: () => {},
            onChange: () => {},
            delegatedTask: () => ({}),
        });
        projection.apply([
            {
                op: 'state',
                state: {
                    model: 'gemini-flash',
                    effort: 'medium',
                    models: [
                        {
                            id: 'gemini-flash',
                            displayName: 'Flash',
                            efforts: ['low', 'medium', 'high'],
                            defaultEffort: 'medium',
                        },
                        {
                            id: 'gemini-pro',
                            displayName: 'Pro',
                            efforts: ['low', 'high'],
                            defaultEffort: 'high',
                        },
                    ],
                },
            },
        ]);
        const state = { projection } as ChatState;

        await restoreChatChoice(
            {
                options: {
                    database,
                    defaults: {
                        observeModels: vi.fn(),
                        resolve: vi.fn().mockResolvedValue({
                            model: 'gemini-flash',
                            effort: 'low',
                        }),
                    },
                    logger,
                },
                states: { apply: (_id, ops) => projection.apply(ops) },
            },
            terminalId,
            'antigravity',
            { configure },
            state,
        );

        expect(configure).toHaveBeenCalledTimes(1);
        expect(configure).toHaveBeenCalledWith({
            model: {
                id: 'gemini-pro',
                displayName: 'Pro',
                efforts: ['low', 'high'],
                defaultEffort: 'high',
            },
            effort: 'low',
        });
        expect(projection.snapshot.customChoice).toBe(true);
        database.close();
    });

    it('falls back to the stored model defaultEffort when the global default effort is unsupported', async () => {
        const { db: database, terminalId } = createDatabase();
        chatStateStore(database).setChoice(terminalId, { model: 'gemini-pro' });
        const configure = vi.fn().mockResolvedValue(undefined);
        const logger = makeLogger();
        const projection = new ChatProjection({
            terminalId,
            revision: 0,
            taskRevisionFloors: new Map(),
            logger,
            send: () => {},
            onChange: () => {},
            delegatedTask: () => ({}),
        });
        projection.apply([
            {
                op: 'state',
                state: {
                    model: 'gemini-flash',
                    effort: 'medium',
                    models: [
                        {
                            id: 'gemini-flash',
                            displayName: 'Flash',
                            efforts: ['low', 'medium', 'high'],
                            defaultEffort: 'medium',
                        },
                        {
                            id: 'gemini-pro',
                            displayName: 'Pro',
                            efforts: ['low', 'high'],
                            defaultEffort: 'high',
                        },
                    ],
                },
            },
        ]);
        const state = { projection } as ChatState;

        await restoreChatChoice(
            {
                options: {
                    database,
                    defaults: {
                        observeModels: vi.fn(),
                        resolve: vi.fn().mockResolvedValue({
                            model: 'gemini-flash',
                            effort: 'medium',
                        }),
                    },
                    logger,
                },
                states: { apply: (_id, ops) => projection.apply(ops) },
            },
            terminalId,
            'antigravity',
            { configure },
            state,
        );

        expect(configure).toHaveBeenCalledTimes(1);
        expect(configure).toHaveBeenCalledWith({
            model: {
                id: 'gemini-pro',
                displayName: 'Pro',
                efforts: ['low', 'high'],
                defaultEffort: 'high',
            },
            effort: 'high',
        });
        database.close();
    });
});
