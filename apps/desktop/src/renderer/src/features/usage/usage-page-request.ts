import type { UsageRange } from '@caxri/protocol';
import { usageTabPath } from '@caxri/protocol';

import { createStore } from '../../lib/store';
import { getBootstrap } from '../../stores/selectors';
import { openEditorTab } from '../editor/document-commands';
import type { UsageAgentFilter, UsageFilters } from './usage-filter-store';
import { ALL_AGENTS } from './usage-filter-store';

/**
 * What the opener asked the Usage page to show. `sessionId` narrows the report to one Caxri Session (the status bar's
 * usage chip); its absence asks for the whole report, clearing a Session filter an earlier request left on the page.
 */
export interface UsagePageRequest {
    readonly sessionId?: string;
}

/**
 * Temporary page-local overrides applied by a Session-narrowed open so the clicked Session's full usage is visible
 * without overwriting the user's remembered Agent or range filter in `useUsageFilterStore`.
 */
export interface UsageSessionFilterOverride {
    readonly agent?: UsageAgentFilter;
    readonly range?: UsageRange;
    readonly sessionId: string | undefined;
}

/**
 * Builds the page-local Session override for a pending open request. A Session-narrowed open forces all time and all
 * Agents so a remembered shorter window or different Agent filter never hides the clicked Session's usage; an
 * unfiltered open clears both the Session and any temporary overrides so remembered filters apply again.
 */
export function usageSessionFilterOverrideForRequest(
    request: UsagePageRequest | undefined,
): UsageSessionFilterOverride {
    if (request?.sessionId) {
        return {
            agent: ALL_AGENTS,
            range: 'all',
            sessionId: request.sessionId,
        };
    }
    return { sessionId: undefined };
}

/**
 * Clears the active Session filter along with any untouched temporary overrides so remembered filters apply again,
 * while manual filter edits already persisted in `useUsageFilterStore` stay in place.
 */
export function clearUsageSessionOverride(): UsageSessionFilterOverride {
    return { sessionId: undefined };
}

/**
 * Combines the user's remembered filters with any active Session-open temporary overrides.
 */
export function resolveUsageSessionFilters(
    remembered: Pick<UsageFilters, 'agent' | 'range'>,
    override: UsageSessionFilterOverride,
): { agent: UsageAgentFilter; range: UsageRange; sessionId: string | undefined } {
    return {
        agent: override.agent ?? remembered.agent,
        range: override.range ?? remembered.range,
        sessionId: override.sessionId,
    };
}

interface UsagePageRequestState {
    /**
     * A request waiting to be applied, or `undefined` once the page has taken it. A handoff rather than a setting, like
     * the log panel's prefill: the Usage tab path is one fixed identity with no room for parameters, and the page that
     * has to receive the filter may not be mounted yet when the opener asks.
     */
    pending: UsagePageRequest | undefined;
    consumeUsagePageRequest: () => void;
}

export const useUsagePageRequestStore = createStore<UsagePageRequestState>(
    'usagePageRequest',
    (set) => ({
        pending: undefined,
        consumeUsagePageRequest: () => set({ pending: undefined }),
    }),
);

/**
 * Opens the Usage tab, narrowed to `sessionId` when given and showing every Session otherwise.
 */
export function openUsagePage(sessionId?: string): void {
    useUsagePageRequestStore.setState({ pending: sessionId === undefined ? {} : { sessionId } });
    openEditorTab(usageTabPath());
}

/**
 * The status bar usage chip's click: the Usage page narrowed to the Session that owns `terminalId`, or the whole report
 * when the Terminal is no longer known.
 */
export function openUsagePageForTerminal(terminalId: string): void {
    openUsagePage(
        getBootstrap()?.terminals.find((terminal) => terminal.id === terminalId)?.sessionId,
    );
}
