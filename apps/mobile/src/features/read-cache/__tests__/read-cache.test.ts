import type { AgentChatSnapshot, AgentTimelineItem } from '@caxri/protocol';
import { agentChatModelLabel } from '@caxri/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildAgentChatTimeline } from '../../agent-chat/agent-chat-timeline';
import {
    cachedChatSchema,
    cachedLastNewSessionAgentSchema,
    cachedTimelineSchema,
    liveReadSaveScope,
    READ_CACHE_MAX_CONVERSATIONS,
    READ_CACHE_MAX_ITEMS,
    readCacheFileName,
    trimChatSnapshot,
    trimTimelineItems,
} from '../read-cache-model';
import type { ReadCacheFiles } from '../read-cache-store';
import { createReadCache, READ_CACHE_WRITE_DELAY_MS } from '../read-cache-store';

const scope = JSON.stringify(['host-1', 'device-1', 1]);

const memoryFiles = () => {
    const files = new Map<string, { modifiedAt: number; text: string }>();
    let clock = 0;
    const backend: ReadCacheFiles = {
        clear: () => files.clear(),
        list: () => [...files].map(([name, file]) => ({ name, modifiedAt: file.modifiedAt })),
        read: (name) => Promise.resolve(files.get(name)?.text ?? null),
        remove: (name) => {
            files.delete(name);
        },
        write: (name, text) => {
            clock += 1;
            files.set(name, { modifiedAt: clock, text });
        },
    };
    return { backend, files };
};

const chat = (items: AgentChatSnapshot['items']): AgentChatSnapshot => ({
    terminalId: 'terminal-1',
    revision: 7,
    status: 'ready',
    truncated: false,
    items,
    turns: [
        { id: 't1', status: 'completed' },
        { id: 't2', status: 'completed' },
    ],
    requests: [
        {
            id: 'request-1',
            turnId: 't2',
            kind: 'question',
            questions: [{ id: 'q1', header: 'Pick', question: 'Which?', options: [] }],
        } as unknown as AgentChatSnapshot['requests'][number],
    ],
    model: 'opus',
    models: [
        { id: 'opus', displayName: 'Opus', efforts: ['high'], defaultEffort: 'high' },
        { id: 'sonnet', displayName: 'Sonnet', efforts: [] },
    ],
});

describe('read cache model', () => {
    it('keeps only what a reader recognizes the work by, never output, diffs, or image previews', () => {
        const trimmed = trimChatSnapshot(
            chat([
                {
                    id: 'u1',
                    turnId: 't1',
                    type: 'userMessage',
                    text: 'Look at this',
                    images: [{ mediaType: 'image/png', preview: 'data' } as never],
                },
                {
                    id: 'c1',
                    turnId: 't2',
                    type: 'command',
                    command: 'pnpm test',
                    output: 'secret output',
                    status: 'completed',
                },
                {
                    id: 'f1',
                    turnId: 't2',
                    type: 'fileChange',
                    status: 'completed',
                    changes: [{ path: 'src/a.ts', kind: 'update', diff: '+source line' }],
                },
                {
                    id: 'x1',
                    turnId: 't2',
                    type: 'toolCall',
                    name: 'webSearch',
                    status: 'completed',
                    summary: 'caxri',
                    output: 'result body',
                },
            ]),
        );
        expect(JSON.stringify(trimmed)).not.toMatch(/secret output|source line|result body|"data"/);
        expect(trimmed.items[0]).toMatchObject({ text: 'Look at this', images: [{}] });
        expect(trimmed.items[1]).toMatchObject({ command: 'pnpm test', output: '' });
        expect(trimmed.items[3]).toMatchObject({ name: 'webSearch', summary: 'caxri' });
        expect(trimmed.requests).toEqual([]);
        expect(trimmed.model).toBe('opus');
        expect(trimmed.models?.map((model) => model.displayName)).toEqual(['Opus']);
        expect(cachedChatSchema.safeParse(trimmed).success).toBe(true);
    });

    it('keeps ultracode, the permission level, and plan mode for the offline composer', () => {
        const trimmed = trimChatSnapshot({
            ...chat([]),
            ultracode: true,
            permissionMode: 'fullAccess',
            planMode: false,
        });
        expect(trimmed).toMatchObject({
            ultracode: true,
            permissionMode: 'fullAccess',
            planMode: false,
        });
        expect(trimChatSnapshot(chat([]))).not.toHaveProperty('permissionMode');
    });

    it('keeps the newest whole turns of a long Chat and says the rest were cut', () => {
        const items = Array.from({ length: READ_CACHE_MAX_ITEMS + 5 }, (_, index) => ({
            id: `a${index}`,
            turnId: index < 10 ? 't1' : 't2',
            type: 'agentMessage' as const,
            text: `reply ${index}`,
            streaming: false,
        }));
        const trimmed = trimChatSnapshot(chat(items));
        expect(trimmed.items).toHaveLength(READ_CACHE_MAX_ITEMS - 5);
        expect(trimmed.items[0]?.id).toBe('a10');
        expect(trimmed.truncated).toBe(true);
        expect(trimmed.turns.map((turn) => turn.id)).toEqual(['t2']);
    });

    it('keeps the tail of a single turn longer than the cache', () => {
        const items = Array.from({ length: READ_CACHE_MAX_ITEMS + 5 }, (_, index) => ({
            id: `a${index}`,
            turnId: 't2',
            type: 'agentMessage' as const,
            text: `reply ${index}`,
            streaming: false,
        }));
        const trimmed = trimChatSnapshot(chat(items));
        expect(trimmed.items).toHaveLength(READ_CACHE_MAX_ITEMS);
        expect(trimmed.items[0]?.id).toBe('a5');
        expect(trimmed.turns.map((turn) => turn.id)).toEqual(['t2']);
    });

    it('keeps the request of a single turn longer than the cache in front of its newest work', () => {
        const items: AgentChatSnapshot['items'] = [
            { id: 'u1', turnId: 't2', type: 'userMessage', text: 'Fix it' },
            ...Array.from({ length: READ_CACHE_MAX_ITEMS + 5 }, (_, index) => ({
                id: `a${index}`,
                turnId: 't2',
                type: 'agentMessage' as const,
                text: `reply ${index}`,
                streaming: false,
            })),
        ];
        const trimmed = trimChatSnapshot(chat(items));
        expect(trimmed.items).toHaveLength(READ_CACHE_MAX_ITEMS);
        expect(trimmed.items.map((entry) => entry.id).slice(0, 2)).toEqual(['u1', 'a6']);
        expect(trimmed.items.at(-1)?.id).toBe(`a${READ_CACHE_MAX_ITEMS + 4}`);
    });

    it('opens a running turn as running, with the model the default alias resolves to', () => {
        const trimmed = trimChatSnapshot({
            ...chat([]),
            activeTurnId: 't2',
            model: 'claude-opus-5-5[1m]',
            models: [
                {
                    id: 'default',
                    displayName: 'Default (recommended)',
                    resolvedId: 'claude-opus-5-5[1m]',
                    efforts: ['high'],
                },
                { id: 'opus', displayName: 'Opus', resolvedId: 'claude-opus-5-5', efforts: [] },
                { id: 'sonnet', displayName: 'Sonnet', efforts: [] },
            ],
        });
        expect(trimmed.activeTurnId).toBe('t2');
        expect(agentChatModelLabel(trimmed)?.model).toBe('Opus');
        expect(cachedChatSchema.safeParse(trimmed).success).toBe(true);
    });

    it('opens a saved Chat with the same turn artifacts the live read shows', () => {
        const items: AgentChatSnapshot['items'] = [
            { id: 'u1', turnId: 't1', type: 'userMessage', text: 'Fix it' },
            {
                id: 'f1',
                turnId: 't1',
                type: 'fileChange',
                status: 'completed',
                changes: [{ path: 'a.ts', kind: 'update', diff: '@@ -1 +1 @@\n-a\n+b' }],
            },
            ...Array.from({ length: READ_CACHE_MAX_ITEMS - 5 }, (_, index) => ({
                id: `r${index}`,
                turnId: 't1',
                type: 'reasoning' as const,
                text: `step ${index}`,
                streaming: false,
            })),
            { id: 'a1', turnId: 't1', type: 'agentMessage', text: 'Done', streaming: false },
            ...Array.from({ length: 10 }, (_, index) => ({
                id: `b${index}`,
                turnId: 't2',
                type: 'agentMessage' as const,
                text: `reply ${index}`,
                streaming: false,
            })),
        ];
        const live = { ...chat(items), requests: [] };
        const artifactRows = (snapshot: AgentChatSnapshot) =>
            buildAgentChatTimeline(snapshot)
                .filter((entry) => entry.kind === 'artifacts')
                .map((entry) => entry.id);
        expect(artifactRows(live)).toEqual(['artifacts:t1']);
        // The saved copy either holds a turn whole or leaves it for the live read to add above.
        const saved = trimChatSnapshot(live);
        expect(saved.items.some((item) => item.turnId === 't1')).toBe(false);
        expect(artifactRows(saved)).toEqual([]);
    });

    it('drops tool and system details from a saved Conversation', () => {
        const items = [
            { id: 'm1', type: 'userMessage', text: 'hi' },
            {
                id: 't1',
                type: 'toolCall',
                name: 'Bash',
                status: 'succeeded',
                summary: 'ls',
                detail: { kind: 'text', text: 'Terminal output' },
            },
        ] as unknown as AgentTimelineItem[];
        const trimmed = trimTimelineItems(items);
        expect(JSON.stringify(trimmed)).not.toContain('Terminal output');
        expect(trimmed[1]).toMatchObject({ summary: 'ls' });
    });
});

describe('live read save scope', () => {
    const next = JSON.stringify(['host-2', 'device-2', 1]);

    it('saves a live read under the pairing it was read under while that pairing is current', () => {
        expect(liveReadSaveScope(scope, scope)).toBe(scope);
    });

    it('never saves a read from the previous pairing under the new scope, or without a pairing', () => {
        expect(liveReadSaveScope(scope, next)).toBeNull();
        expect(liveReadSaveScope(scope, null)).toBeNull();
        expect(liveReadSaveScope(undefined, next)).toBeNull();
    });
});

describe('read cache store', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('reads an entry only back under the pairing and shape that wrote it', async () => {
        const { backend } = memoryFiles();
        const cache = createReadCache(backend);
        cache.setScope(scope);
        const key = { kind: 'timeline', sessionId: 'session-1' } as const;
        cache.save(scope, key, { items: [], truncated: false });
        cache.flush();
        const repaired = JSON.stringify(['host-1', 'device-1', 2]);
        await expect(cache.load(scope, key, cachedTimelineSchema)).resolves.toMatchObject({
            value: { items: [], truncated: false },
        });
        await expect(cache.load(repaired, key, cachedTimelineSchema)).resolves.toBeNull();
        await expect(cache.load(scope, key, cachedChatSchema)).resolves.toBeNull();
    });

    it('writes once per pause and reads the latest value back', async () => {
        const { backend, files } = memoryFiles();
        const write = vi.spyOn(backend, 'write');
        const cache = createReadCache(backend, () => 42);
        cache.setScope(scope);
        const key = { kind: 'timeline', sessionId: 'session/1' } as const;
        cache.save(scope, key, { items: [], truncated: false });
        cache.save(scope, key, { items: [], truncated: true });
        expect(write).not.toHaveBeenCalled();
        vi.advanceTimersByTime(READ_CACHE_WRITE_DELAY_MS);
        expect(write).toHaveBeenCalledTimes(1);
        expect(files.keys().toArray()).toEqual([readCacheFileName(key)]);
        await expect(cache.load(scope, key, cachedTimelineSchema)).resolves.toEqual({
            savedAt: 42,
            value: { items: [], truncated: true },
        });
    });

    it('writes pending entries at once when the app leaves the foreground', () => {
        const { backend, files } = memoryFiles();
        const cache = createReadCache(backend);
        cache.setScope(scope);
        cache.save(scope, { kind: 'dashboard' }, {});
        cache.flush();
        expect(files.has('dashboard.json')).toBe(true);
    });

    it('never writes back a forgotten pairing after clear', async () => {
        const { backend, files } = memoryFiles();
        const cache = createReadCache(backend);
        cache.setScope(scope);
        cache.save(scope, { kind: 'dashboard' }, {});
        cache.flush();
        cache.save(scope, { kind: 'chat', terminalId: 'terminal-1' }, {});
        cache.clear();
        vi.advanceTimersByTime(READ_CACHE_WRITE_DELAY_MS);
        cache.flush();
        expect(files.size).toBe(0);
        await expect(cache.load(scope, { kind: 'dashboard' }, cachedTimelineSchema)).resolves.toBe(
            null,
        );
    });

    it('keeps only the most recently saved Conversations and Chats', () => {
        const { backend, files } = memoryFiles();
        const cache = createReadCache(backend);
        cache.setScope(scope);
        cache.save(scope, { kind: 'dashboard' }, {});
        for (let index = 0; index <= READ_CACHE_MAX_CONVERSATIONS; index += 1) {
            cache.save(scope, { kind: 'timeline', sessionId: `s${index}` }, {});
            cache.flush();
        }
        expect(files.has('dashboard.json')).toBe(true);
        expect(files.has('timeline-s0.json')).toBe(false);
        expect(files.has(`timeline-s${READ_CACHE_MAX_CONVERSATIONS}.json`)).toBe(true);
        expect(files.size).toBe(READ_CACHE_MAX_CONVERSATIONS + 1);
    });

    it('treats an unreadable or failing disk as a miss', async () => {
        const { backend } = memoryFiles();
        const cache = createReadCache({
            ...backend,
            read: () => Promise.reject(new Error('io')),
            write: () => {
                throw new Error('full');
                cache.setScope(scope);
            },
        });
        cache.save(scope, { kind: 'dashboard' }, {});
        expect(() => cache.flush()).not.toThrow();
        await expect(cache.load(scope, { kind: 'dashboard' }, cachedTimelineSchema)).resolves.toBe(
            null,
        );
    });

    it('drops a write whose pairing stopped being current before it flushed', () => {
        const { backend, files } = memoryFiles();
        const cache = createReadCache(backend);
        cache.setScope(scope);
        cache.save(scope, { kind: 'chat', terminalId: 'terminal-1' }, {});
        cache.setScope(JSON.stringify(['host-2', 'device-2', 1]));
        vi.advanceTimersByTime(READ_CACHE_WRITE_DELAY_MS);
        cache.save(scope, { kind: 'dashboard' }, {});
        cache.flush();
        expect(files.size).toBe(0);
    });

    it('writes nothing while unpaired', () => {
        const { backend, files } = memoryFiles();
        const cache = createReadCache(backend);
        cache.save(scope, { kind: 'dashboard' }, {});
        cache.flush();
        expect(files.size).toBe(0);
    });

    it('persists the last New Session Agent per pairing and rejects invalid values', async () => {
        const { backend, files } = memoryFiles();
        const cache = createReadCache(backend);
        cache.setScope(scope);
        const key = { kind: 'lastNewSessionAgent' } as const;
        cache.save(scope, key, 'codex');
        cache.flush();
        expect(readCacheFileName(key)).toBe('last-new-session-agent.json');
        expect(files.has('last-new-session-agent.json')).toBe(true);
        await expect(
            cache.load(scope, key, cachedLastNewSessionAgentSchema),
        ).resolves.toMatchObject({ value: 'codex' });
        const otherScope = JSON.stringify(['host-2', 'device-1', 1]);
        await expect(
            cache.load(otherScope, key, cachedLastNewSessionAgentSchema),
        ).resolves.toBeNull();
        cache.save(scope, key, 'unknown-agent');
        cache.flush();
        await expect(cache.load(scope, key, cachedLastNewSessionAgentSchema)).resolves.toBeNull();
    });
});
