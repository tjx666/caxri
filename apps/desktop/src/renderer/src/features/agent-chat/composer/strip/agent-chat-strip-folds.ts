import { createStore } from '../../../../lib/store';

/**
 * A collapsible section in the composer strip, or the usage guard card above it.
 */
export type AgentChatStripSection = 'background' | 'plan' | 'usageGuard';

interface AgentChatStripFoldsState {
    /**
     * Per Chat Terminal, explicit fold states that differ from each section's default.
     */
    overrides: ReadonlyMap<string, ReadonlyMap<AgentChatStripSection, boolean>>;
}

/**
 * Whether `section` starts collapsed before the user toggles it in a Chat Terminal. Plan and Background work start
 * collapsed so long step or task lists never shrink the transcript by default; the usage guard stays open because it
 * explains why sending is paused and shows its hand-off document.
 */
export function isAgentChatStripSectionCollapsedByDefault(section: AgentChatStripSection): boolean {
    return section === 'background' || section === 'plan';
}

/**
 * Whether `section` is collapsed for `terminalId` under `overrides`.
 */
export function isAgentChatStripSectionCollapsed(
    overrides: ReadonlyMap<string, ReadonlyMap<AgentChatStripSection, boolean>>,
    terminalId: string,
    section: AgentChatStripSection,
): boolean {
    return (
        overrides.get(terminalId)?.get(section) ??
        isAgentChatStripSectionCollapsedByDefault(section)
    );
}

/**
 * Remembered for this window's lifetime, so a section the user toggled stays that way when it leaves with its work and
 * comes back on the next turn, and when the user switches Sessions and back.
 */
const useStripFoldsStore = createStore<AgentChatStripFoldsState>('agentChatStripFolds', () => ({
    overrides: new Map(),
}));

/**
 * `overrides` with `section` flipped for `terminalId`, dropping the entry once it matches the section's default.
 */
export function withToggledFold(
    overrides: ReadonlyMap<string, ReadonlyMap<AgentChatStripSection, boolean>>,
    terminalId: string,
    section: AgentChatStripSection,
): ReadonlyMap<string, ReadonlyMap<AgentChatStripSection, boolean>> {
    const isDefaultCollapsed = isAgentChatStripSectionCollapsedByDefault(section);
    const isNextCollapsed = !isAgentChatStripSectionCollapsed(overrides, terminalId, section);
    const terminalOverrides = new Map(overrides.get(terminalId));
    if (isNextCollapsed === isDefaultCollapsed) terminalOverrides.delete(section);
    else terminalOverrides.set(section, isNextCollapsed);
    const next = new Map(overrides);
    if (terminalOverrides.size === 0) next.delete(terminalId);
    else next.set(terminalId, terminalOverrides);
    return next;
}

/**
 * `overrides` with `section` expanded for `terminalId`, or the same map reference when it is already expanded.
 */
export function withExpandedStripSection(
    overrides: ReadonlyMap<string, ReadonlyMap<AgentChatStripSection, boolean>>,
    terminalId: string,
    section: AgentChatStripSection,
): ReadonlyMap<string, ReadonlyMap<AgentChatStripSection, boolean>> {
    return isAgentChatStripSectionCollapsed(overrides, terminalId, section)
        ? withToggledFold(overrides, terminalId, section)
        : overrides;
}

export function toggleAgentChatStripFold(terminalId: string, section: AgentChatStripSection): void {
    useStripFoldsStore.setState(({ overrides }) => ({
        overrides: withToggledFold(overrides, terminalId, section),
    }));
}

/**
 * Expands `section` for `terminalId` when it is collapsed; a no-op otherwise.
 */
export function expandAgentChatStripSection(
    terminalId: string,
    section: AgentChatStripSection,
): void {
    useStripFoldsStore.setState(({ overrides }) => {
        const next = withExpandedStripSection(overrides, terminalId, section);
        return next === overrides ? { overrides } : { overrides: next };
    });
}

export function useIsAgentChatStripSectionCollapsed(
    terminalId: string,
    section: AgentChatStripSection,
): boolean {
    return useStripFoldsStore(({ overrides }) =>
        isAgentChatStripSectionCollapsed(overrides, terminalId, section),
    );
}
