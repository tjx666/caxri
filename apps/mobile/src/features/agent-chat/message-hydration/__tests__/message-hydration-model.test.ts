import type { AgentChatItem, AgentChatSnapshot } from '@caxri/protocol';
import { MOBILE_AGENT_CHAT_CLIP_MARKER, MOBILE_AGENT_CHAT_FIELD_MAX_LENGTH } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { MobileGatewayRequestError } from '../../../connection/mobile-gateway-errors';
import type { AgentChatHydratedEntry } from '../message-hydration-model';
import {
    agentChatClippedNotices,
    applyHydratedAgentChatMessages,
    classifyAgentChatHydrationError,
    clearRetryableHydrationFailures,
    pruneHydratedEntries,
    selectAgentChatMessagesToHydrate,
    shouldHydrateAgentChatMessage,
} from '../message-hydration-model';

const clippedText = (suffix = 'end'): string =>
    `${MOBILE_AGENT_CHAT_CLIP_MARKER}${'x'.repeat(MOBILE_AGENT_CHAT_FIELD_MAX_LENGTH - suffix.length)}${suffix}`;

const agentMessage = (
    id: string,
    text: string,
    isStreaming = false,
): Extract<AgentChatItem, { type: 'agentMessage' }> => ({
    id,
    type: 'agentMessage',
    turnId: 'turn-1',
    text,
    streaming: isStreaming,
});

const userMessage = (
    id: string,
    text: string,
): Extract<AgentChatItem, { type: 'userMessage' }> => ({
    id,
    type: 'userMessage',
    turnId: 'turn-1',
    text,
});

const makeSnapshot = (items: AgentChatItem[]): AgentChatSnapshot => ({
    terminalId: 'term-1',
    status: 'ready',
    revision: 1,
    historyId: 'hist-1',
    items,
    requests: [],
    turns: [{ id: 'turn-1', status: 'completed' }],
    truncated: false,
});

describe('shouldHydrateAgentChatMessage', () => {
    it('detects settled agent and user messages clipped by keepTail', () => {
        const agent = agentMessage('a1', clippedText());
        const user = userMessage('u1', clippedText());
        expect(shouldHydrateAgentChatMessage(agent)).toBe(true);
        expect(shouldHydrateAgentChatMessage(user)).toBe(true);
    });

    it('skips streaming replies until they settle', () => {
        const streaming = agentMessage('a1', clippedText(), true);
        const settled = agentMessage('a1', clippedText(), false);
        expect(shouldHydrateAgentChatMessage(streaming)).toBe(false);
        expect(shouldHydrateAgentChatMessage(settled)).toBe(true);
    });

    it('skips short messages that naturally begin with an ellipsis', () => {
        const shortEllipsis = agentMessage('a1', `${MOBILE_AGENT_CHAT_CLIP_MARKER}and so on.`);
        expect(shouldHydrateAgentChatMessage(shortEllipsis)).toBe(false);
    });

    it('skips non-message items such as reasoning', () => {
        const reasoning: AgentChatItem = {
            id: 'r1',
            type: 'reasoning',
            turnId: 'turn-1',
            text: clippedText(),
            streaming: false,
        };
        expect(shouldHydrateAgentChatMessage(reasoning)).toBe(false);
    });
});

describe('selectAgentChatMessagesToHydrate', () => {
    it('selects newest clipped messages first within the concurrency budget', () => {
        const snapshot = makeSnapshot([
            agentMessage('old', clippedText('old')),
            agentMessage('mid', clippedText('mid')),
            agentMessage('new', clippedText('new')),
        ]);
        const selected = selectAgentChatMessagesToHydrate(snapshot, new Map(), new Map(), 2);
        expect(selected.map(({ id }) => id)).toEqual(['new', 'mid']);
    });

    it('respects already in-flight reads and skips loaded or failed items for the same sourceText', () => {
        const oldText = clippedText('old');
        const midText = clippedText('mid');
        const newText = clippedText('new');
        const snapshot = makeSnapshot([
            agentMessage('old', oldText),
            agentMessage('mid', midText),
            agentMessage('new', newText),
        ]);
        const entries = new Map<string, AgentChatHydratedEntry>([
            ['mid', { status: 'loaded', text: 'full mid', sourceText: midText }],
        ]);
        const inFlight = new Map<string, string>([['new', newText]]);
        const selected = selectAgentChatMessagesToHydrate(snapshot, entries, inFlight, 2);
        expect(selected.map(({ id }) => id)).toEqual(['old']);
    });

    it('re-selects an item when its clipped sourceText changed', () => {
        const updatedText = clippedText('v2');
        const snapshot = makeSnapshot([agentMessage('a1', updatedText)]);
        const entries = new Map<string, AgentChatHydratedEntry>([
            ['a1', { status: 'loaded', text: 'full v1', sourceText: clippedText('v1') }],
        ]);
        expect(selectAgentChatMessagesToHydrate(snapshot, entries, new Map(), 2)).toEqual([
            { id: 'a1', sourceText: updatedText },
        ]);
    });
});

describe('applyHydratedAgentChatMessages', () => {
    it('replaces clipped text with hydrated full text while preserving untouched items', () => {
        const first = userMessage('u1', 'short prompt');
        const clipped = clippedText('tail');
        const second = agentMessage('a1', clipped);
        const snapshot = makeSnapshot([first, second]);
        const entries = new Map<string, AgentChatHydratedEntry>([
            ['a1', { status: 'loaded', text: '1. Full start\n...\ntail', sourceText: clipped }],
        ]);

        const hydrated = applyHydratedAgentChatMessages(snapshot, entries);
        expect(hydrated).not.toBe(snapshot);
        expect(hydrated?.items[0]).toBe(first);
        expect((hydrated?.items[1] as { text: string }).text).toBe('1. Full start\n...\ntail');
    });

    it('returns the exact same snapshot reference when nothing was hydrated', () => {
        const snapshot = makeSnapshot([agentMessage('a1', 'short reply')]);
        expect(applyHydratedAgentChatMessages(snapshot, new Map())).toBe(snapshot);
    });
});

describe('agentChatClippedNotices', () => {
    it('returns undefined when no messages are clipped', () => {
        const snapshot = makeSnapshot([agentMessage('a1', 'short reply')]);
        expect(agentChatClippedNotices(snapshot, new Map(), true)).toBeUndefined();
    });

    it('reports loading while live, offline when disconnected, and drops notice once loaded', () => {
        const text = clippedText();
        const snapshot = makeSnapshot([agentMessage('a1', text)]);
        expect(agentChatClippedNotices(snapshot, new Map(), true)?.get('a1')).toEqual({
            kind: 'loading',
        });
        expect(agentChatClippedNotices(snapshot, new Map(), false)?.get('a1')).toEqual({
            kind: 'offline',
        });
        const loaded = new Map<string, AgentChatHydratedEntry>([
            ['a1', { status: 'loaded', text: 'full text', sourceText: text }],
        ]);
        expect(agentChatClippedNotices(snapshot, loaded, true)).toBeUndefined();
    });

    it('marks transient failures retryable and permanent failures non-retryable', () => {
        const t1 = clippedText('1');
        const t2 = clippedText('2');
        const t3 = clippedText('3');
        const snapshot = makeSnapshot([
            agentMessage('a1', t1),
            agentMessage('a2', t2),
            agentMessage('a3', t3),
        ]);
        const entries = new Map<string, AgentChatHydratedEntry>([
            ['a1', { status: 'failed', reason: 'failed', sourceText: t1 }],
            ['a2', { status: 'failed', reason: 'unavailable', sourceText: t2 }],
            ['a3', { status: 'failed', reason: 'tooLong', sourceText: t3 }],
        ]);
        const notices = agentChatClippedNotices(snapshot, entries, true);
        expect(notices?.get('a1')).toEqual({ kind: 'failed', canRetry: true, reason: 'failed' });
        expect(notices?.get('a2')).toEqual({
            kind: 'failed',
            canRetry: false,
            reason: 'unavailable',
        });
        expect(notices?.get('a3')).toEqual({
            kind: 'failed',
            canRetry: false,
            reason: 'tooLong',
        });
    });
});

describe('classifyAgentChatHydrationError & maintenance helpers', () => {
    it('classifies gateway NOT_FOUND and VALIDATION as permanent reasons', () => {
        const notFound = new MobileGatewayRequestError('NOT_FOUND', 'gone');
        const validation = new MobileGatewayRequestError('VALIDATION', 'too big');
        expect(classifyAgentChatHydrationError(notFound)).toBe('unavailable');
        expect(classifyAgentChatHydrationError(validation)).toBe('tooLong');
        expect(classifyAgentChatHydrationError(new Error('network timeout'))).toBe('failed');
    });

    it('clears only retryable failures on reconnect', () => {
        const entries = new Map<string, AgentChatHydratedEntry>([
            ['a1', { status: 'failed', reason: 'failed', sourceText: 's1' }],
            ['a2', { status: 'failed', reason: 'unavailable', sourceText: 's2' }],
            ['a3', { status: 'loaded', text: 'full', sourceText: 's3' }],
        ]);
        const cleared = clearRetryableHydrationFailures(entries);
        expect(cleared.has('a1')).toBe(false);
        expect(cleared.has('a2')).toBe(true);
        expect(cleared.has('a3')).toBe(true);
    });

    it('prunes entries that left the snapshot or changed sourceText', () => {
        const t1 = clippedText('1');
        const snapshot = makeSnapshot([agentMessage('a1', t1)]);
        const entries = new Map<string, AgentChatHydratedEntry>([
            ['a1', { status: 'loaded', text: 'full', sourceText: t1 }],
            ['removed', { status: 'loaded', text: 'old', sourceText: clippedText('2') }],
        ]);
        const pruned = pruneHydratedEntries(entries, snapshot);
        expect(pruned.keys().toArray()).toEqual(['a1']);
    });
});
