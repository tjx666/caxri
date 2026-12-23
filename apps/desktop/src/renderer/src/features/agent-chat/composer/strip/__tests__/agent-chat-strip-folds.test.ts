import { describe, expect, it } from 'vitest';

import {
    isAgentChatStripSectionCollapsed,
    isAgentChatStripSectionCollapsedByDefault,
    withExpandedStripSection,
    withToggledFold,
} from '../agent-chat-strip-folds';

describe('agentChatStripFolds', () => {
    it('defaults Plan and Background work to collapsed and keeps the usage guard open', () => {
        expect(isAgentChatStripSectionCollapsedByDefault('plan')).toBe(true);
        expect(isAgentChatStripSectionCollapsedByDefault('background')).toBe(true);
        expect(isAgentChatStripSectionCollapsedByDefault('usageGuard')).toBe(false);

        const empty = new Map();
        expect(isAgentChatStripSectionCollapsed(empty, 'chat-a', 'plan')).toBe(true);
        expect(isAgentChatStripSectionCollapsed(empty, 'chat-a', 'background')).toBe(true);
        expect(isAgentChatStripSectionCollapsed(empty, 'chat-a', 'usageGuard')).toBe(false);
    });

    it('toggles overrides per Chat Terminal and drops entries returned to their default', () => {
        const expandedPlan = withToggledFold(new Map(), 'chat-a', 'plan');
        expect(isAgentChatStripSectionCollapsed(expandedPlan, 'chat-a', 'plan')).toBe(false);
        expect(isAgentChatStripSectionCollapsed(expandedPlan, 'chat-b', 'plan')).toBe(true);

        const withGuardCollapsed = withToggledFold(expandedPlan, 'chat-a', 'usageGuard');
        expect(isAgentChatStripSectionCollapsed(withGuardCollapsed, 'chat-a', 'usageGuard')).toBe(
            true,
        );
        expect(withGuardCollapsed.get('chat-a')?.size).toBe(2);

        const backToPlanDefault = withToggledFold(withGuardCollapsed, 'chat-a', 'plan');
        expect(isAgentChatStripSectionCollapsed(backToPlanDefault, 'chat-a', 'plan')).toBe(true);
        expect([...(backToPlanDefault.get('chat-a')?.keys() ?? [])]).toEqual(['usageGuard']);

        const allDefault = withToggledFold(backToPlanDefault, 'chat-a', 'usageGuard');
        expect(allDefault.size).toBe(0);
    });

    it('expands a collapsed section and keeps the map identity when already open', () => {
        const empty = new Map();
        expect(withExpandedStripSection(empty, 'chat-a', 'usageGuard')).toBe(empty);

        const expandedBackground = withExpandedStripSection(empty, 'chat-a', 'background');
        expect(isAgentChatStripSectionCollapsed(expandedBackground, 'chat-a', 'background')).toBe(
            false,
        );
        expect(withExpandedStripSection(expandedBackground, 'chat-a', 'background')).toBe(
            expandedBackground,
        );

        const collapsedGuard = withToggledFold(empty, 'chat-a', 'usageGuard');
        const reopenedGuard = withExpandedStripSection(collapsedGuard, 'chat-a', 'usageGuard');
        expect(isAgentChatStripSectionCollapsed(reopenedGuard, 'chat-a', 'usageGuard')).toBe(false);
        expect(reopenedGuard.size).toBe(0);
    });
});
