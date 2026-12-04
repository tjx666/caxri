import type { SessionRecord, TerminalRecord } from '@caxri/protocol';

import type { Translate } from '../../../i18n';
import { sessionTitleForDisplay } from '../../session/session-title';

export interface OnePasswordRequestChipCopy {
    /**
     * The Session a click opens: the one named on the chip.
     */
    sessionId: string;
    /**
     * The chip's visible text: `1Password` and the asking Session, plus how many others ask too.
     */
    text: string;
    /**
     * Accessible name and tooltip: who asks, with which command, and what a click does.
     */
    description: string;
}

/**
 * Copy for the status bar chip that says which Session's Agent is running a 1Password CLI command, or undefined when
 * none is. 1Password's own authorization prompt names only Caxri and the account, so this is where the user learns who
 * asked and why (issue #4236). Each Session counts once, however many of its Chats call `op`; the first in workbench
 * order is named.
 */
export function onePasswordRequestChipCopy(
    terminals: ReadonlyArray<Pick<TerminalRecord, 'onePasswordCommand' | 'sessionId'>>,
    sessions: ReadonlyArray<Pick<SessionRecord, 'id' | 'title'>>,
    t: Translate,
): OnePasswordRequestChipCopy | undefined {
    const commands = new Map<string, string>();
    for (const terminal of terminals)
        if (terminal.onePasswordCommand && !commands.has(terminal.sessionId))
            commands.set(terminal.sessionId, terminal.onePasswordCommand);
    const first = commands.entries().next();
    if (first.done) return undefined;
    const [sessionId, command] = first.value;
    const title = sessions.find((session) => session.id === sessionId)?.title;
    const session = title === undefined ? t('session.untitled') : sessionTitleForDisplay(title, t);
    const others = commands.size - 1;
    const description = t('statusBar.onePassword.description', { session, command });
    return {
        sessionId,
        text:
            others === 0
                ? t('statusBar.onePassword.text', { session })
                : t('statusBar.onePassword.textWithOthers', { session, count: others }),
        description:
            others === 0
                ? description
                : `${description} ${t(
                      others === 1
                          ? 'statusBar.onePassword.othersDescriptionOne'
                          : 'statusBar.onePassword.othersDescriptionOther',
                      { count: others },
                  )}`,
    };
}
