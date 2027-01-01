import { describe, expect, it } from 'vitest';

import { fixture } from './chat-service-fixture';

describe('AgentChatService lastUserMessageAt stamping', () => {
    it('stamps lastUserMessageAt for human sends and leaves it untouched for delegated sends', async () => {
        const { database, service, terminal, until } = await fixture({
            provider: 'claude',
        });
        await until((snapshot) => snapshot.status === 'ready');
        expect(database.getSession(terminal.sessionId)?.lastUserMessageAt).toBeUndefined();

        await service.send(terminal.id, { text: 'delegated notice' }, 'queue', 'delegation');
        await until(
            (snapshot) => snapshot.turns.at(-1)?.status === 'completed' && !snapshot.activeTurnId,
        );
        expect(database.getSession(terminal.sessionId)?.lastUserMessageAt).toBeUndefined();

        await service.send(terminal.id, { text: 'human reply' });
        await until(
            (snapshot) =>
                snapshot.turns.length >= 2 &&
                snapshot.turns.at(-1)?.status === 'completed' &&
                !snapshot.activeTurnId,
        );
        expect(database.getSession(terminal.sessionId)?.lastUserMessageAt).toBeGreaterThan(0);
    });
});
