import type { AgentChatItem } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import { buildAgentChatTimeline } from '../agent-chat-timeline';

const render = {
    renderId: 'htmlr-0123456789abcdef01234567',
    title: 'KPI summary',
};

const user = (id: string, turnId: string): AgentChatItem => ({
    id,
    turnId,
    type: 'userMessage',
    text: 'hi',
});

const reply = (id: string, turnId: string): AgentChatItem => ({
    id,
    turnId,
    type: 'agentMessage',
    text: 'done',
    streaming: false,
});

describe('HTML renders in Mobile buildAgentChatTimeline', () => {
    it('surfaces htmlRenders on both running and finished turns', () => {
        const items = [user('u1', 't1'), reply('a1', 't1')];
        const running = buildAgentChatTimeline({
            items,
            turns: [{ id: 't1', status: 'running', htmlRenders: [render] }],
            activeTurnId: 't1',
        });
        expect(running.at(-1)).toMatchObject({
            kind: 'artifacts',
            id: 'artifacts:t1',
            artifacts: { turnId: 't1', htmlRenders: [render] },
        });

        const finished = buildAgentChatTimeline({
            items,
            turns: [{ id: 't1', status: 'completed', htmlRenders: [render] }],
            activeTurnId: undefined,
        });
        const artifacts = finished.find((entry) => entry.kind === 'artifacts');
        expect(
            artifacts?.kind === 'artifacts' ? artifacts.artifacts.htmlRenders : undefined,
        ).toEqual([render]);
    });
});
