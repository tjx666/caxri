import type { BotIdentity, ServerEvent } from '@caxri/protocol';

/**
 * What one Server event asks the in-window Caxri Bot view to do. The Workbench store handles fullscreen, Command
 * Palette, attach-epoch bumps, and `caxriBot.openRequested`; this reducer covers only Caxri Bot's own scoped snapshot,
 * board, and Inbox.
 */
interface BotEventEffect {
    /**
     * Refetch the whole `bot.board`; the caller debounces, because a busy Workbench emits bursts of `state.changed`.
     */
    board: boolean;
    /**
     * Run `bot.ensure` again: the Server that owned Caxri Bot's PTY is gone. The Server restores only the Workbench's
     * selected Session, never Caxri Bot's, so without this the view waits on a Terminal nothing restarts.
     */
    ensure: boolean;
    /**
     * Re-read `bot.inbox.list`.
     */
    inbox: boolean;
    /**
     * Sessions whose pull request changed. Only their rows' pull-request fields are patched from a fresh
     * `session.pullRequests` read, so the rest of the board keeps its row objects and does not re-render (issue
     * caxri#1411).
     */
    pullRequestSessionIds: readonly string[];
    /**
     * Re-read `bot.snapshot` and update `useCaxriBotStore`.
     */
    snapshot: boolean;
}

const NO_EFFECT: BotEventEffect = {
    board: false,
    ensure: false,
    inbox: false,
    pullRequestSessionIds: [],
    snapshot: false,
};

/**
 * Maps one Server event onto Caxri Bot's refreshes.
 *
 * `identity` is undefined until `bot.ensure` or `bot.snapshot` resolves. A `records` change is then answered with a
 * snapshot read anyway, because without Caxri Bot's IDs there is no way to prove it did not name them; the caller
 * defers that read until the first snapshot lands.
 */
export function botEventEffect(
    event: ServerEvent,
    identity: BotIdentity | undefined,
): BotEventEffect {
    switch (event.event) {
        case 'state.changed': {
            const { payload } = event;
            if (payload.kind === 'selection') return NO_EFFECT;
            const isOwnRecord =
                payload.kind === 'full' ||
                identity === undefined ||
                payload.sessionIds.includes(identity.sessionId) ||
                payload.terminalIds.includes(identity.terminalId);
            return { ...NO_EFFECT, board: true, snapshot: isOwnRecord };
        }
        case 'runtime.status':
            return event.payload.status === 'ready'
                ? {
                      ...NO_EFFECT,
                      board: true,
                      ensure: true,
                      inbox: true,
                      snapshot: true,
                  }
                : NO_EFFECT;
        case 'host.connectionChanged':
            return event.payload.status === 'replaced'
                ? NO_EFFECT
                : {
                      ...NO_EFFECT,
                      board: true,
                      ensure: event.payload.isHostReplaced,
                      inbox: true,
                      snapshot: true,
                  };
        case 'settings.changed':
        case 'keybindings.changed':
        case 'theme.changed':
            return event.payload.error ? NO_EFFECT : { ...NO_EFFECT, snapshot: true };
        case 'botInbox.changed':
            return { ...NO_EFFECT, inbox: true };
        case 'sessionPullRequests.changed':
            return { ...NO_EFFECT, pullRequestSessionIds: event.payload.sessionIds };
        default:
            return NO_EFFECT;
    }
}
