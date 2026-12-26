import type {
    AgentChatItem,
    AgentChatTurn,
    AgentChatTurnArtifacts,
    AgentChatTurnMetrics,
    AgentChatWorkItem,
} from '@caxri/protocol';

/**
 * One rendered row of the Chat timeline. Consecutive work collapses into one `work` entry, and a finished turn folds
 * everything but the prompt, the final reply, and notices into a `turn` entry (one per steered segment).
 */
export type AgentChatTimelineEntry =
    | {
          kind: 'item';
          item: Exclude<AgentChatItem, AgentChatWorkItem>;
          /**
           * The reply that ends a finished turn, the only one that carries a Copy action. Commentary between tool calls
           * stays action-free so the transcript does not reserve a row under every reply.
           */
          isFinalReply?: true;
          /**
           * What the finished turn this reply ends changed and filed, shown under the reply above its Copy action.
           */
          artifacts?: AgentChatTurnArtifacts;
          /**
           * The finished turn's generation speed and cost, shown after the reply's time when the turn has no fold row
           * to show them. Absent for a turn that ended before Caxri recorded them, so a replayed history shows only the
           * time.
           */
          metrics?: AgentChatTurnMetrics;
      }
    | {
          kind: 'work';
          id: string;
          items: readonly AgentChatWorkItem[];
          /**
           * The running turn's trailing run of work, which the next tool call still joins. A settled run of one call
           * renders as its own row; an open one keeps the summary so a second call does not reshape the row.
           */
          isOpen?: true;
          /**
           * The thinking the Agent answered a steered message with before going straight back to tools
           * (`agentChatSteerReplyThoughtIds`), which renders expanded because it is the only answer the user gets.
           */
          isSteerReply?: true;
      }
    | {
          /**
           * A finished turn's artifacts when the turn ended without a reply to carry them, such as a stopped turn, or a
           * running turn's published HTML visual cards.
           */
          kind: 'artifacts';
          id: string;
          artifacts: AgentChatTurnArtifacts;
      }
    | {
          kind: 'turn';
          id: string;
          /**
           * How long the turn (or its steered segment) ran, for its fold row's label (`agentChatTurnLabel`), translated
           * where it renders.
           */
          durationMs?: number;
          /**
           * How the turn ended, so a failed or stopped turn's fold row carries its tone, not only its words.
           */
          status: AgentChatTurn['status'];
          stoppedBy?: AgentChatTurn['stoppedBy'];
          /**
           * When the turn started and ended (epoch ms), for the fold row's tooltip; absent when the provider did not
           * say.
           */
          startedAt?: number;
          endedAt?: number;
          /**
           * The finished turn's recorded steps, tokens, and cost, on the row that closes the turn so a steered turn
           * shows them once. Absent for a turn that ended before Caxri recorded them.
           */
          metrics?: AgentChatTurnMetrics;
          /**
           * Shows the fold open until the user folds it: the turn ended on a single-line reply or none, which does not
           * summarize the work (`isOpenByDefault` from `foldAgentChatTurn`).
           */
          isOpenByDefault?: true;
          /**
           * The folded work. Empty for a stopped turn that did no work: its row then only says how it ended.
           */
          entries: ReadonlyArray<Exclude<AgentChatTimelineEntry, { kind: 'turn' }>>;
      };

type Entry<Kind extends AgentChatTimelineEntry['kind']> = Extract<
    AgentChatTimelineEntry,
    { kind: Kind }
>;

/**
 * The last entry built per anchor object, one table per kind so a turn and the first work group inside it, which share
 * their first item, never collide. The projection replaces only the item a patch touches, so an entry whose source
 * items kept their identities is structurally the same entry; handing back the previous one keeps its props stable and
 * lets the row skip rendering while a later turn streams.
 */
const items = new WeakMap<AgentChatItem, Entry<'item'>>();
const works = new WeakMap<AgentChatItem, Entry<'work'>>();
const turns = new WeakMap<AgentChatItem, Entry<'turn'>>();
const artifactLists = new WeakMap<AgentChatTurnArtifacts, Entry<'artifacts'>>();

function areSameEntries(
    left: readonly AgentChatTimelineEntry[],
    right: readonly AgentChatTimelineEntry[],
): boolean {
    return left.length === right.length && left.every((entry, index) => entry === right[index]);
}

/**
 * Compared by value: every `state` patch replaces the `turns` array, and a fresh but equal metrics object must not
 * re-render a settled reply.
 */
function isSameTurnMetrics(
    left: AgentChatTurnMetrics | undefined,
    right: AgentChatTurnMetrics | undefined,
): boolean {
    return (
        left?.outputTokens === right?.outputTokens &&
        left?.generationMs === right?.generationMs &&
        left?.speed === right?.speed &&
        left?.costUsd === right?.costUsd &&
        left?.requests === right?.requests &&
        left?.totalTokens === right?.totalTokens
    );
}

export function firstItem(entry: AgentChatTimelineEntry): AgentChatItem | undefined {
    switch (entry.kind) {
        case 'item': {
            return entry.item;
        }
        case 'work': {
            return entry.items[0];
        }
        case 'turn': {
            return entry.entries.map((child) => firstItem(child)).find(Boolean);
        }
        case 'artifacts': {
            return undefined;
        }
    }
}

/**
 * The entry itself, or the equal one built before when its source items kept their identities. Children of a `turn`
 * entry are reused first, so the comparison is a shallow identity check.
 */
function reuseAgentChatTimelineEntry(entry: AgentChatTimelineEntry): AgentChatTimelineEntry {
    switch (entry.kind) {
        case 'item': {
            const previous = items.get(entry.item);
            if (
                previous &&
                previous.isFinalReply === entry.isFinalReply &&
                previous.artifacts === entry.artifacts &&
                isSameTurnMetrics(previous.metrics, entry.metrics)
            )
                return previous;
            items.set(entry.item, entry);
            return entry;
        }
        case 'work': {
            const anchor = entry.items[0];
            const previous = works.get(anchor);
            if (
                previous &&
                previous.id === entry.id &&
                previous.isOpen === entry.isOpen &&
                previous.isSteerReply === entry.isSteerReply &&
                previous.items.length === entry.items.length &&
                previous.items.every((item, index) => item === entry.items[index])
            )
                return previous;
            works.set(anchor, entry);
            return entry;
        }
        case 'artifacts': {
            const previous = artifactLists.get(entry.artifacts);
            if (previous && previous.id === entry.id) return previous;
            artifactLists.set(entry.artifacts, entry);
            return entry;
        }
        case 'turn': {
            const children = entry.entries.map((child) => reuseAgentChatTimelineEntry(child));
            const next = areSameEntries(children, entry.entries)
                ? entry
                : { ...entry, entries: children as Entry<'turn'>['entries'] };
            const anchor = firstItem(next);
            // A stopped turn that did no work has nothing to anchor on, so it is rebuilt each time.
            if (!anchor) return next;
            const previous = turns.get(anchor);
            if (
                previous &&
                previous.id === next.id &&
                previous.status === next.status &&
                previous.stoppedBy === next.stoppedBy &&
                previous.durationMs === next.durationMs &&
                previous.startedAt === next.startedAt &&
                previous.endedAt === next.endedAt &&
                previous.isOpenByDefault === next.isOpenByDefault &&
                isSameTurnMetrics(previous.metrics, next.metrics) &&
                areSameEntries(previous.entries, next.entries)
            )
                return previous;
            turns.set(anchor, next);
            return next;
        }
    }
}

/**
 * Applies {@link reuseAgentChatTimelineEntry} to a built timeline.
 */
export function reuseAgentChatTimelineEntries(
    entries: readonly AgentChatTimelineEntry[],
): AgentChatTimelineEntry[] {
    return entries.map((entry) => reuseAgentChatTimelineEntry(entry));
}
