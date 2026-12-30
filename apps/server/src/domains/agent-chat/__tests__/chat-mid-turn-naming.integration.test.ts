import { describe, expect, it, vi } from 'vitest';

import { fixture } from './chat-service-fixture';

describe('AgentChatService mid-turn naming hooks', () => {
    it('notifies onAssistantReply and probes an unnamed Chat Session when a live assistant message completes', async () => {
        const onAssistantReply = vi.fn<(terminalId: string) => void>();
        const { coordinator, database, service, terminal, until } = await fixture({
            provider: 'antigravity',
            onAssistantReply,
        });
        await until((snapshot) => snapshot.status === 'ready');
        coordinator.probeTerminal.mockClear();

        await service.send(terminal.id, { text: 'check retry behavior' });
        await until(
            (snapshot) => snapshot.turns.at(-1)?.status === 'completed' && !snapshot.activeTurnId,
        );

        expect(onAssistantReply).toHaveBeenCalledWith(terminal.id);
        expect(coordinator.probeTerminal).toHaveBeenCalledWith(terminal.id);

        // Once the Session has a real title, subsequent assistant replies skip redundant unnamed probes.
        database.renameSession(terminal.sessionId, 'Named Session');
        coordinator.probeTerminal.mockClear();
        onAssistantReply.mockClear();

        await service.send(terminal.id, { text: 'follow up' });
        await until(
            (snapshot) =>
                snapshot.turns.length === 2 && snapshot.turns.at(-1)?.status === 'completed',
        );

        expect(onAssistantReply).toHaveBeenCalledWith(terminal.id);
        expect(coordinator.probeTerminal).not.toHaveBeenCalled();
    });
});
