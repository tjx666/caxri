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
 * Abbreviates a macOS (`/Users/<name>`) or Linux (`/home/<name>`) home prefix to `~` for compact tab tooltips while
 * leaving system paths (`/tmp/...`, macOS Shared folder) untouched.
 */
export function abbreviateHomePath(path: string): string {
    return path.replace(/^\/(?:Users\/(?!Shared(?:\/|$))[^/]+|home\/[^/]+)(?=\/|$)/u, '~');
}

/**
 * Resolves the label detail and tooltip for a Terminal tab. Pinned Sessions show the active Workbench Root path when
 * the Session has switched away from its owning Project root, abbreviated with `~` for scannability.
 */
export function terminalTabPresentation(
    title: string,
    terminal: Pick<TerminalRecord, 'provider' | 'surface'>,
    t: Translate,
    session:
        | (Pick<SessionRecord, 'pinnedAt' | 'rootPath'> &
              Partial<Pick<SessionRecord, 'projectId' | 'workbenchRootProjectId'>>)
        | undefined,
    workbenchRootPath?: string,
) {
    const tooltip = terminalTabTooltip(title, terminal, t);
    if (!session || !isPinnedSession(session)) return { labelTooltip: tooltip };
    const effectiveRootPath =
        workbenchRootPath &&
        session.workbenchRootProjectId !== undefined &&
        session.workbenchRootProjectId !== session.projectId
            ? workbenchRootPath
            : session.rootPath;
    return {
        accessibleLabel: tooltip,
        detail: pathBasename(effectiveRootPath),
        labelTooltip: `${tooltip}\n${abbreviateHomePath(effectiveRootPath)}`,
    };
}
