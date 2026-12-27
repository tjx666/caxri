/**
 * Always-on, in-memory record of when an Agent Chat transcript starts or stops following its end, published read-only
 * on `globalThis.__caxriChatFollowTrace` for a CDP session (see the `debug` skill).
 *
 * It exists for a failure that leaves no other evidence: a user comes back to a Chat whose turn finished while they
 * were elsewhere and finds its last lines below the composer behind Jump to latest, although they never scrolled.
 * Whatever stopped following happened minutes earlier in a hidden Session, and a recorder installed after the report
 * cannot see it. Each entry names the transition's cause from a closed set and the view's geometry at that moment;
 * never text. Read it with `__caxriChatFollowTrace.entries()`; see {@link agentChatFollowTrace}.
 *
 * Why following started or stopped. `scroll-up` and `scroll-end` come from a scroll event judged by
 * `isFollowingAfterScroll`; `stop` is a caller moving into history (find, the message rail, edge keys, a history page);
 * `anchor` is a user toggling a row; `reach-end` is a layout pass finding the view at the end; `jump` is Jump to
 * latest; `new-prompt` is a new user message starting a turn.
 */
export type AgentChatFollowReason =
    'anchor' | 'jump' | 'new-prompt' | 'reach-end' | 'scroll-end' | 'scroll-up' | 'stop';

export interface AgentChatFollowEntry {
    t: number;
    /**
     * The Chat's label (a Terminal id prefix), or `null` for a view that has none, such as a task tab.
     */
    view: string | null;
    isFollowing: boolean;
    reason: AgentChatFollowReason;
    scrollTop: number;
    /**
     * Where the view was last put or seen before this transition; see `isFollowingAfterScroll`.
     */
    lastScrollTop: number | null;
    scrollHeight: number;
    clientHeight: number;
    /**
     * Height of the space kept below the latest turn.
     */
    spacerHeight: number | null;
    isTurnLive: boolean;
    /**
     * Whether the view was rendered at all (`checkVisibility`): `false` inside a kept-alive Session hidden off screen.
     */
    isViewVisible: boolean;
    isDocumentVisible: boolean;
}

/**
 * Ring capacity. Transitions are rare (a few per turn), so this spans hours of use.
 */
export const AGENT_CHAT_FOLLOW_TRACE_CAPACITY = 300;

export interface AgentChatFollowTrace {
    record(entry: Omit<AgentChatFollowEntry, 't'>): void;
    entries(): AgentChatFollowEntry[];
}

export function createAgentChatFollowTrace(now: () => number = Date.now): AgentChatFollowTrace {
    const ring: AgentChatFollowEntry[] = [];
    return {
        record(entry) {
            ring.push({ t: now(), ...entry });
            if (ring.length > AGENT_CHAT_FOLLOW_TRACE_CAPACITY) ring.shift();
        },
        entries: () => [...ring],
    };
}

declare global {
    // eslint-disable-next-line vars-on-top -- `declare global { var ... }` is the required ambient form
    var __caxriChatFollowTrace: { entries(): AgentChatFollowEntry[] } | undefined;
}

const sharedTrace = createAgentChatFollowTrace();

/**
 * The window's follow trace, published on first use so a CDP session can read it with
 * `__caxriChatFollowTrace.entries()`.
 */
export function agentChatFollowTrace(): AgentChatFollowTrace {
    if (!Object.hasOwn(globalThis, '__caxriChatFollowTrace')) {
        Object.defineProperty(globalThis, '__caxriChatFollowTrace', {
            configurable: true,
            value: { entries: () => sharedTrace.entries() },
        });
    }
    return sharedTrace;
}
