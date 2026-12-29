import type { SessionRecord, TerminalRecord } from '@caxri/protocol';

import type { Translate } from '../../i18n';
import {
    indexedSessionAgentTerminal,
    sessionTerminalIndex,
} from '../session/session-agent-terminal';
import type { SessionStatusSummary } from './session-status';
import { summarizeSessionStatuses } from './session-status';

/**
 * Pure presentation copy and summary helpers for the PrimarySidebar's Project and Pinned heading rows. Kept out of the
 * components so the wording, pluralization, and status rollup are covered by fast unit tests instead of an Electron E2E
 * workflow (see the `unit-testing` skill).
 */

/**
 * The collapsed heading's Agent summary. Every Session in `statusSessions` without an ordinary row in `ownSessions`
 * sits nested under a host, so it counts the way its nested row reads.
 */
export function summarizeGroupHeadingStatuses(
    statusSessions: readonly SessionRecord[],
    ownSessions: readonly SessionRecord[],
    terminals: readonly TerminalRecord[],
    t: Translate,
    approvalSessionIds?: ReadonlySet<string>,
): SessionStatusSummary {
    const terminalIndex = sessionTerminalIndex(terminals);
    return summarizeSessionStatuses(
        statusSessions,
        (session) => indexedSessionAgentTerminal(session, terminalIndex),
        t,
        ownSessions,
        approvalSessionIds,
    );
}

/**
 * Accessible name for a Project heading. The heading renders its Session count as a decorative digit next to the title,
 * so the count has to be named here; otherwise assistive technology either loses it entirely or reads the title
 * followed by a bare number with nothing saying what was counted. A collapsed heading also draws a decorative Agent
 * summary (running arc, count, attention dot), which is named the same way.
 */
export function describeProjectSessionCount(
    title: string,
    sessionCount: number,
    agentSummary: SessionStatusSummary | undefined,
    t: Translate,
    isHoldingSelection = false,
): string {
    const name = t(
        sessionCount === 1
            ? 'primarySidebar.projectHeading.nameOne'
            : 'primarySidebar.projectHeading.nameOther',
        { count: sessionCount, title },
    );
    return describeGroupHeadingWithDetails(name, agentSummary, t, isHoldingSelection);
}

/**
 * Accessible name for the Pinned group heading. The heading shows no Session count visually, so its membership reaches
 * assistive technology here; when collapsed, the decorative Agent summary (running arc, count, attention dot) is named
 * the same way a collapsed Project heading names its own.
 */
export function describePinnedHeading(
    sessionCount: number,
    agentSummary: SessionStatusSummary | undefined,
    t: Translate,
    isHoldingSelection = false,
): string {
    const name = t(
        sessionCount === 1
            ? 'primarySidebar.pinned.headingAriaLabelOne'
            : 'primarySidebar.pinned.headingAriaLabelOther',
        { count: sessionCount },
    );
    return describeGroupHeadingWithDetails(name, agentSummary, t, isHoldingSelection);
}

function describeGroupHeadingWithDetails(
    name: string,
    agentSummary: SessionStatusSummary | undefined,
    t: Translate,
    isHoldingSelection: boolean,
): string {
    const agentStatus = agentSummary && describeProjectAgentStatus(agentSummary, t);
    const details = [
        isHoldingSelection && t('primarySidebar.pinned.holdsSelection'),
        agentStatus,
    ].filter(Boolean);
    return details.length > 0
        ? t('primarySidebar.projectHeading.withStatus', {
              name,
              status: details.join(t('primarySidebar.projectHeading.separator')),
          })
        : name;
}

/**
 * Whether a collapsed Project or Pinned heading should wear the selected Session's fill. Collapsing folds the selected
 * row away, and with it the only selection fill that says which group holds the open Session, so the heading takes it
 * over until the group expands. For a Project, `statusSessions` holds its own and nested Sessions but never a pinned
 * one: a pinned Session's row stays in the Pinned group, so its Project gets no fill (and the collapsed Pinned heading
 * takes it instead).
 */
export function shouldHeadingHoldSelection(
    isExpanded: boolean,
    statusSessions: ReadonlyArray<{ id: string }>,
    selectedSessionId: string | undefined,
): boolean {
    if (isExpanded || selectedSessionId === undefined) return false;
    return statusSessions.some((session) => session.id === selectedSessionId);
}

function describeProjectAgentStatus(
    { attention, running }: SessionStatusSummary,
    t: Translate,
): string | undefined {
    const parts = [
        running > 0 && t('primarySidebar.projectHeading.running', { count: running }),
        attention > 0 &&
            t(
                attention === 1
                    ? 'primarySidebar.projectHeading.attentionOne'
                    : 'primarySidebar.projectHeading.attentionOther',
                { count: attention },
            ),
    ].filter(Boolean);
    return parts.length > 0 ? parts.join(t('primarySidebar.projectHeading.separator')) : undefined;
}
