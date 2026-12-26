import { describe, expect, it } from 'vitest';

import {
    agentSessionInstructions,
    BUILT_IN_AGENT_CHAT_HTML_RENDER_INSTRUCTION,
} from '../../../configuration/agent-session-instructions.js';
import { applyAgentChatOperation, emptyAgentChatSnapshot } from '../../agent-chat-reducer.js';
import { collectAgentChatTurnArtifacts } from '../../artifacts/agent-chat-turn-artifacts.js';

const RENDER_REF = {
    renderId: 'htmlr-0123456789abcdef01234567',
    title: 'Daily KPI summary',
    height: 320,
} as const;

describe('html render turn projection helpers', () => {
    it('preserves existing turn htmlRenders when incoming state omits them', () => {
        const seeded = {
            ...emptyAgentChatSnapshot('term-1'),
            turns: [{ id: 'turn-1', status: 'running' as const, htmlRenders: [RENDER_REF] }],
        };
        const updated = applyAgentChatOperation(seeded, {
            op: 'state',
            state: { turns: [{ id: 'turn-1', status: 'completed' }] },
        });
        expect(updated.turns[0].htmlRenders).toEqual([RENDER_REF]);

        const cleared = applyAgentChatOperation(updated, {
            op: 'state',
            state: { turns: [{ id: 'turn-1', status: 'completed', htmlRenders: [] }] },
        });
        expect(cleared.turns[0].htmlRenders).toEqual([]);
    });

    it('creates turn artifacts for htmlRenders alone and omits the field when absent', () => {
        expect(collectAgentChatTurnArtifacts('turn-1', [], [RENDER_REF])).toEqual({
            turnId: 'turn-1',
            files: [],
            memories: [],
            trackers: [],
            htmlRenders: [RENDER_REF],
        });
        expect(collectAgentChatTurnArtifacts('turn-1', [])).toBeUndefined();
    });

    it('emits built-in html render guidance only for chat surface', () => {
        const settings = {
            includeBuiltIn: true,
            includeComputerUse: false,
            includeXSearch: false,
            custom: null,
        };
        expect(agentSessionInstructions(settings, 'en', { surface: 'chat' })).toContain(
            BUILT_IN_AGENT_CHAT_HTML_RENDER_INSTRUCTION,
        );
        expect(agentSessionInstructions(settings, 'en', { surface: 'pty' })).not.toContain(
            BUILT_IN_AGENT_CHAT_HTML_RENDER_INSTRUCTION,
        );
        expect(agentSessionInstructions(settings, 'en')).not.toContain(
            BUILT_IN_AGENT_CHAT_HTML_RENDER_INSTRUCTION,
        );
    });
});
