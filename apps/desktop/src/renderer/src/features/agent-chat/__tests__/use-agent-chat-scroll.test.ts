import { describe, expect, it } from 'vitest';

import type { AgentChatFollowEntry } from '../hooks/use-agent-chat-scroll';
import {
    AGENT_CHAT_FOLLOW_THRESHOLD_PX,
    AGENT_CHAT_FOLLOW_TRACE_CAPACITY,
    agentChatAnchoredScrollTop,
    agentChatFollowScrollTop,
    agentChatFollowTrace,
    agentChatSettledSpacerHeight,
    agentChatTrailingInView,
    agentChatTurnSpacerHeight,
    createAgentChatFollowTrace,
    isAgentChatCatchUpScroll,
    isFollowingAfterScroll,
    isLatestInView,
    isNewAgentChatPrompt,
    isScrolledToEnd,
} from '../hooks/use-agent-chat-scroll';

describe('isScrolledToEnd', () => {
    it('follows while the view is within the threshold of the end', () => {
        expect(isScrolledToEnd({ scrollHeight: 1000, scrollTop: 600, clientHeight: 400 })).toBe(
            true,
        );
        expect(
            isScrolledToEnd({
                scrollHeight: 1000,
                scrollTop: 600 - AGENT_CHAT_FOLLOW_THRESHOLD_PX,
                clientHeight: 400,
            }),
        ).toBe(true);
    });

    it('stops following once the user scrolled up past the threshold', () => {
        expect(isScrolledToEnd({ scrollHeight: 1000, scrollTop: 500, clientHeight: 400 })).toBe(
            false,
        );
    });

    it('treats a hidden zero-height view as not at the end', () => {
        expect(isScrolledToEnd({ scrollHeight: 0, scrollTop: 0, clientHeight: 0 })).toBe(false);
    });
});

describe('isFollowingAfterScroll', () => {
    it("keeps following when the view's own scroll to the end is reported after a sent message grew the content", () => {
        // Send scrolled to the end at 600; the pending message then added 150px before the scroll event arrived.
        expect(
            isFollowingAfterScroll(
                { scrollHeight: 1150, scrollTop: 600, clientHeight: 400 },
                { isFollowing: true, lastScrollTop: 600 },
            ),
        ).toBe(true);
    });

    it('keeps following when scroll anchoring pushed the view down as a sent message rendered', () => {
        // Recorded in a Chat: the view sat at the end at 36 and the browser moved it to 42 as the content grew to 810.
        expect(
            isFollowingAfterScroll(
                { scrollHeight: 810, scrollTop: 42, clientHeight: 706 },
                { isFollowing: true, lastScrollTop: 36 },
            ),
        ).toBe(true);
    });

    it('stops following once the user scrolled up away from the end', () => {
        expect(
            isFollowingAfterScroll(
                { scrollHeight: 1000, scrollTop: 400, clientHeight: 400 },
                { isFollowing: true, lastScrollTop: 600 },
            ),
        ).toBe(false);
    });

    it('keeps reading history when a scroll down stops short of the end', () => {
        expect(
            isFollowingAfterScroll(
                { scrollHeight: 1000, scrollTop: 300, clientHeight: 400 },
                { isFollowing: false, lastScrollTop: 200 },
            ),
        ).toBe(false);
    });

    it('resumes following once a scroll reaches the end, as when a row collapsed at the end', () => {
        expect(
            isFollowingAfterScroll(
                { scrollHeight: 1000, scrollTop: 600, clientHeight: 400 },
                { isFollowing: false, lastScrollTop: 600 },
            ),
        ).toBe(true);
        expect(
            isFollowingAfterScroll(
                { scrollHeight: 1000, scrollTop: 600, clientHeight: 400 },
                { isFollowing: false, lastScrollTop: undefined },
            ),
        ).toBe(true);
    });
});

describe('isLatestInView', () => {
    it('counts the latest entry in view while its end is on screen, whatever space is kept below it', () => {
        expect(isLatestInView({ contentBottom: 400, viewHeight: 800 })).toBe(true);
        expect(
            isLatestInView({
                contentBottom: 800 + AGENT_CHAT_FOLLOW_THRESHOLD_PX,
                viewHeight: 800,
            }),
        ).toBe(true);
    });

    it('reports the latest entry out of view once its end is below the view', () => {
        expect(
            isLatestInView({
                contentBottom: 801 + AGENT_CHAT_FOLLOW_THRESHOLD_PX,
                viewHeight: 800,
            }),
        ).toBe(false);
    });
});

describe('agentChatFollowScrollTop', () => {
    it('keeps the end in view when a dock shrinks the view while following', () => {
        // At the end of a 1000px timeline in a 400px view, a dock grows and the view shrinks to 300px.
        expect(agentChatFollowScrollTop({ scrollHeight: 1000, clientHeight: 400 }, true)).toBe(600);
        expect(agentChatFollowScrollTop({ scrollHeight: 1000, clientHeight: 300 }, true)).toBe(700);
    });

    it('leaves the view alone while the user reads history, and never goes above the top', () => {
        expect(
            agentChatFollowScrollTop({ scrollHeight: 1000, clientHeight: 300 }, false),
        ).toBeNull();
        expect(agentChatFollowScrollTop({ scrollHeight: 200, clientHeight: 300 }, true)).toBe(0);
    });
});

describe('agentChatAnchoredScrollTop', () => {
    it('keeps a clicked row in place when the content above or around it changes height', () => {
        // The row sat 300px below the view's top; expanding it pushed it to 420px, so the view scrolls by 120px.
        expect(agentChatAnchoredScrollTop(500, 300, 420)).toBe(620);
        // Collapsing pulled it up to 260px.
        expect(agentChatAnchoredScrollTop(500, 300, 260)).toBe(460);
    });

    it('never scrolls above the top', () => {
        expect(agentChatAnchoredScrollTop(10, 300, 100)).toBe(0);
    });
});

describe('agentChatTurnSpacerHeight', () => {
    it('leaves room for the latest turn to rest at the top of the view', () => {
        expect(agentChatTurnSpacerHeight(800, 120)).toBe(568);
        expect(agentChatTurnSpacerHeight(800, 120, 0)).toBe(680);
    });

    it('needs no room once the turn fills the view', () => {
        expect(agentChatTurnSpacerHeight(800, 688)).toBe(0);
        expect(agentChatTurnSpacerHeight(800, 2000)).toBe(0);
    });
});

describe('agentChatSettledSpacerHeight', () => {
    it('keeps the whole space when a turn ends with the view at its end', () => {
        // Content ends at 2000 with 568px kept below it, and the view sits on the end of that space.
        expect(
            agentChatSettledSpacerHeight({
                contentEnd: 2000,
                turnSpaceHeight: 568,
                viewBottom: 2568,
            }),
        ).toBe(568);
    });

    it('consumes the space by as much as the view scrolled back', () => {
        expect(
            agentChatSettledSpacerHeight({
                contentEnd: 2000,
                turnSpaceHeight: 568,
                viewBottom: 2368,
            }),
        ).toBe(368);
        expect(
            agentChatSettledSpacerHeight({
                contentEnd: 2000,
                turnSpaceHeight: 568,
                viewBottom: 1500,
            }),
        ).toBe(0);
    });

    it('keeps no space in a Chat opened at its end', () => {
        expect(
            agentChatSettledSpacerHeight({
                contentEnd: 2000,
                turnSpaceHeight: 568,
                viewBottom: 2000,
            }),
        ).toBe(0);
    });

    it('grows the space as a finished turn folds, so the view stays where it was', () => {
        // The turn folded 200px of work rows: the content now ends at 1800 and the turn needs 768px to rest at the top.
        expect(
            agentChatSettledSpacerHeight({
                contentEnd: 1800,
                turnSpaceHeight: 768,
                viewBottom: 2568,
            }),
        ).toBe(768);
    });

    it('keeps the space through a measurement a fraction short at a non-integer zoom', () => {
        // At 83% zoom the view's bottom read 0.4px short of the space laid out; shrinking by it snapped the content a
        // device pixel shorter, the browser clamped the view, and the next scroll event repeated it frame after frame.
        expect(
            agentChatSettledSpacerHeight({
                contentEnd: 2000,
                currentHeight: 568,
                turnSpaceHeight: 568,
                viewBottom: 2567.6,
            }),
        ).toBe(568);
    });

    it('still consumes the space once the view scrolled back a whole pixel', () => {
        expect(
            agentChatSettledSpacerHeight({
                contentEnd: 2000,
                currentHeight: 568,
                turnSpaceHeight: 568,
                viewBottom: 2566.8,
            }),
        ).toBeCloseTo(566.8);
    });

    it('shrinks to a smaller turn space even by less than a pixel', () => {
        expect(
            agentChatSettledSpacerHeight({
                contentEnd: 2000,
                currentHeight: 568,
                turnSpaceHeight: 567.5,
                viewBottom: 2568,
            }),
        ).toBe(567.5);
    });
});

describe('agentChatTrailingInView', () => {
    it('counts a trailing slot the view reaches, so it never reads as space below the turn', () => {
        // The space ends at 2568 and the return hint slot runs to 2608, where the view rests.
        expect(
            agentChatTrailingInView({ trailingBottom: 2608, trailingTop: 2568, viewBottom: 2608 }),
        ).toBe(40);
        expect(
            agentChatSettledSpacerHeight({
                contentEnd: 2000,
                currentHeight: 568,
                turnSpaceHeight: 768,
                viewBottom: 2608 - 40,
            }),
        ).toBe(568);
    });

    it('counts only the part above the view, and nothing once the view ends above it', () => {
        expect(
            agentChatTrailingInView({ trailingBottom: 2608, trailingTop: 2568, viewBottom: 2580 }),
        ).toBe(12);
        expect(
            agentChatTrailingInView({ trailingBottom: 2608, trailingTop: 2568, viewBottom: 2400 }),
        ).toBe(0);
        expect(
            agentChatTrailingInView({ trailingBottom: 2568, trailingTop: 2568, viewBottom: 2700 }),
        ).toBe(0);
    });
});

describe('isNewAgentChatPrompt', () => {
    it('treats the first prompt seen as the conversation loading, and any later one as a new turn', () => {
        expect(isNewAgentChatPrompt(undefined, 'u1')).toBe(false);
        expect(isNewAgentChatPrompt('u1', 'u1')).toBe(false);
        expect(isNewAgentChatPrompt('u1', 'u2')).toBe(true);
    });
});

describe('isAgentChatCatchUpScroll', () => {
    it('treats the first move a Chat makes onto its end as a catch-up, however short', () => {
        expect(
            isAgentChatCatchUpScroll({ from: 0, hasMoved: false, to: 120, viewHeight: 600 }),
        ).toBe(true);
        expect(
            isAgentChatCatchUpScroll({ from: 0, hasMoved: false, to: 18_000, viewHeight: 600 }),
        ).toBe(true);
    });

    it('treats following a view that only changed size as a catch-up, however short', () => {
        // The composer strip folding away by one 33px row once an opened Chat finished starting.
        expect(
            isAgentChatCatchUpScroll({
                from: 1189,
                hasMoved: true,
                isViewResize: true,
                to: 1156,
                viewHeight: 651,
            }),
        ).toBe(true);
        expect(
            isAgentChatCatchUpScroll({ from: 1189, hasMoved: true, to: 1156, viewHeight: 651 }),
        ).toBe(false);
    });

    it('treats a jump of more than one screen or a visibility return as a catch-up once the view has moved', () => {
        expect(
            isAgentChatCatchUpScroll({ from: 4000, hasMoved: true, to: 4601, viewHeight: 600 }),
        ).toBe(true);
        expect(
            isAgentChatCatchUpScroll({
                from: 4000,
                hasMoved: true,
                isVisibilityReturn: true,
                to: 4120,
                viewHeight: 600,
            }),
        ).toBe(true);
    });

    it('leaves a streaming reply that moves the view a few lines at a time as an ordinary scroll', () => {
        expect(
            isAgentChatCatchUpScroll({ from: 4000, hasMoved: true, to: 4060, viewHeight: 600 }),
        ).toBe(false);
        expect(
            isAgentChatCatchUpScroll({ from: 4000, hasMoved: true, to: 4600, viewHeight: 600 }),
        ).toBe(false);
    });
});

const geometry: Omit<AgentChatFollowEntry, 'isFollowing' | 'reason' | 't'> = {
    view: 'abcd1234',
    scrollTop: 4200,
    lastScrollTop: 4450,
    scrollHeight: 5250,
    clientHeight: 800,
    spacerHeight: 0,
    isTurnLive: false,
    isViewVisible: true,
    isDocumentVisible: true,
};

describe('createAgentChatFollowTrace', () => {
    it('stamps each transition with its time and cause', () => {
        let t = 1000;
        const trace = createAgentChatFollowTrace(() => t);
        trace.record({ ...geometry, isFollowing: false, reason: 'scroll-up' });
        t = 1500;
        trace.record({ ...geometry, isFollowing: true, reason: 'jump' });
        expect(trace.entries()).toEqual([
            { t: 1000, ...geometry, isFollowing: false, reason: 'scroll-up' },
            { t: 1500, ...geometry, isFollowing: true, reason: 'jump' },
        ]);
    });

    it('keeps only the most recent transitions', () => {
        const trace = createAgentChatFollowTrace(() => 0);
        for (let index = 0; index <= AGENT_CHAT_FOLLOW_TRACE_CAPACITY; index += 1)
            trace.record({ ...geometry, scrollTop: index, isFollowing: false, reason: 'stop' });
        const entries = trace.entries();
        expect(entries).toHaveLength(AGENT_CHAT_FOLLOW_TRACE_CAPACITY);
        expect(entries[0]?.scrollTop).toBe(1);
    });
});

describe('agentChatFollowTrace', () => {
    it('publishes one shared trace for a CDP session to read', () => {
        const trace = agentChatFollowTrace();
        expect(agentChatFollowTrace()).toBe(trace);
        trace.record({ ...geometry, isFollowing: false, reason: 'anchor' });
        expect(globalThis.__caxriChatFollowTrace?.entries().at(-1)?.reason).toBe('anchor');
    });
});
