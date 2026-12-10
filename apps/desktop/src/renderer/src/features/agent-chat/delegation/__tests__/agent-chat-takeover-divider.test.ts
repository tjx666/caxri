import type { AgentChatItem } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import type { AgentChatTimelineEntry } from '../../transcript/agent-chat-timeline';
import { controlDividerPlacements, takeoverDividerPlacement } from '../agent-chat-takeover-divider';

function message(id: string, createdAt?: number): AgentChatTimelineEntry {
    const item: AgentChatItem = {
        id,
        type: 'userMessage',
        text: id,
        ...(createdAt !== undefined && { createdAt }),
    };
    return { kind: 'item', item };
}

function folded(id: string, createdAt?: number): AgentChatTimelineEntry {
    const item: AgentChatItem = {
        command: 'ls',
        id,
        output: '',
        status: 'completed',
        type: 'command',
        ...(createdAt !== undefined && { createdAt }),
    };
    return {
        kind: 'turn',
        id: `turn:${id}`,
        status: 'completed',
        entries: [{ kind: 'work', id: `work:${id}`, items: [item] }],
    };
}

describe('takeoverDividerPlacement', () => {
    it('goes before the first entry that arrived at or after the takeover', () => {
        const timeline = [message('a', 100), message('b', 200), message('c', 300)];
        expect(takeoverDividerPlacement(timeline, 200, true)).toEqual('b');
        expect(takeoverDividerPlacement(timeline, 201, true)).toEqual('c');
    });

    it('dates a folded turn by its first child', () => {
        expect(takeoverDividerPlacement([message('a', 100), folded('b', 300)], 250, true)).toEqual(
            'turn:b',
        );
    });

    it('shows no divider when nothing arrived since the takeover', () => {
        expect(takeoverDividerPlacement([message('a', 100)], 500, true)).toBeUndefined();
        expect(takeoverDividerPlacement([], 500, true)).toBeUndefined();
    });

    it('does not guess when an earlier entry has no time, as in a replayed history', () => {
        expect(
            takeoverDividerPlacement([message('a'), message('b', 900)], 500, true),
        ).toBeUndefined();
        expect(takeoverDividerPlacement([message('a'), message('b')], 500, true)).toBeUndefined();
    });

    it('does not place it at the first entry when older history was not read back', () => {
        expect(takeoverDividerPlacement([message('a', 900)], 500, false)).toBeUndefined();
        expect(
            takeoverDividerPlacement([message('a', 100), message('b', 900)], 500, false),
        ).toEqual('b');
    });

    it('skips an empty stopped-turn row and artifacts, which carry no time', () => {
        const stopped: AgentChatTimelineEntry = {
            kind: 'turn',
            id: 'turn:x',
            status: 'interrupted',
            entries: [],
        };
        expect(
            takeoverDividerPlacement([message('a', 100), stopped, message('b', 900)], 500, true),
        ).toEqual('b');
    });
});

describe('controlDividerPlacements', () => {
    const takenOver = { kind: 'taken_over', at: 150 } as const;
    const handedBack = { kind: 'handed_back', at: 250, trigger: 'auto' } as const;
    const takenAgain = { kind: 'taken_over', at: 350 } as const;

    it('places a divider before the first entry after each change, in order', () => {
        const timeline = [
            message('a', 100),
            message('b', 200),
            message('c', 300),
            message('d', 400),
        ];
        const placements = controlDividerPlacements(
            timeline,
            [takenOver, handedBack, takenAgain],
            true,
        );
        expect(Object.fromEntries(placements)).toEqual({
            b: [takenOver],
            c: [handedBack],
            d: [takenAgain],
        });
    });

    it('keeps changes that share an entry in order', () => {
        const placements = controlDividerPlacements(
            [message('a', 100), message('b', 900)],
            [takenOver, handedBack],
            true,
        );
        expect(placements.get('b')).toEqual([takenOver, handedBack]);
    });

    it('leaves out a change no entry follows, instead of pinning it under the newest entry', () => {
        const placements = controlDividerPlacements(
            [message('a', 100), message('b', 200)],
            [handedBack, takenAgain],
            true,
        );
        expect(Object.fromEntries(placements)).toEqual({});
    });
});
