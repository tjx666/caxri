import type { SessionRecord, TerminalRecord } from '@caxri/protocol';
import { isChatTerminal, isPinnedSession } from '@caxri/protocol';
import { pathBasename } from '@caxri/utils';

import type { Translate } from '../../i18n';

/**
 * The hover title of a Terminal tab: its untruncated title, plus "(Chat)" for an Agent shown as a Chat. Only the active
 * tab carries the rail's Terminal | Chat switch, so without this an inactive tab gives no hint which view it opens to.
 * `WorkTab` speaks `accessibleLabel` (or `labelTooltip` when omitted) in place of a shorter visible label so screen
 * readers hear the view without repeating a pinned Session's full path tooltip. No visible slot: the rail reserves none
 * for it (DESIGN.md principle 8).
 */
export function terminalTabTooltip(
    title: string,
    terminal: Pick<TerminalRecord, 'provider' | 'surface'>,
    t: Translate,
): string {
    return terminal.provider && isChatTerminal(terminal)
        ? t('terminal.tab.chatTooltip', { title })
        : title;
}

/**
 * The Workbench Root can change while an existing Terminal keeps its original cwd.
 */
export function terminalTabPresentation(
    title: string,
    terminal: Pick<TerminalRecord, 'provider' | 'surface'>,
    t: Translate,
    session: Pick<SessionRecord, 'pinnedAt' | 'rootPath'> | undefined,
) {
    const tooltip = terminalTabTooltip(title, terminal, t);
    if (!session || !isPinnedSession(session)) return { labelTooltip: tooltip };
    return {
        accessibleLabel: tooltip,
        detail: pathBasename(session.rootPath),
        labelTooltip: `${tooltip}\n${session.rootPath}`,
    };
}
