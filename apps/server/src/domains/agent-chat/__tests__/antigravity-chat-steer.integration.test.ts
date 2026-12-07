import { describe, expect, it, vi } from 'vitest';

import { fixture } from './chat-service-fixture';

describe('AgentChatService steering a fake Antigravity ACP agent', () => {
    it('steers a running turn with a new prompt, which ends the earlier one without ending the turn', async () => {
        const { logWrite, service, terminal, until } = await fixture({ provider: 'antigravity' });
        await service.send(terminal.id, { text: 'slow please' });
        await until((snapshot) => snapshot.activeTurnId !== undefined);
        await service.send(terminal.id, { text: 'and then' }, 'steer');
        const done = await until(
            (snapshot) => snapshot.turns.at(-1)?.status === 'completed' && !snapshot.activeTurnId,
        );
        expect(done.turns).toHaveLength(1);
        expect(done.queue ?? []).toEqual([]);
        expect(done.items.filter((item) => item.type === 'userMessage')).toMatchObject([
            { text: 'slow please' },
            { text: 'and then', delivery: 'steered' },
        ]);
        expect(done.items.at(-1)).toMatchObject({
            text: expect.stringContaining('You said: and then') as string,
        });
        /**
         * Each prompt's answer is logged content-free, so a turn agy never answers shows as a prompt with no line.
         */
        const promptAnswers = () =>
            logWrite.mock.calls.flatMap((call) =>
                call[1] === 'agent_chat.prompt_answered' ? [call[2]?.fields] : [],
            );
        // The superseded prompt may answer just after the steered one ended the turn.
        await vi.waitFor(() => expect(promptAnswers()).toHaveLength(2));
        const answers = promptAnswers();
        // `stale` when prompt 0 answers after the steered prompt already ended the turn.
        const earlierOutcome = expect.stringMatching(/^(superseded|stale)$/) as string;
        expect(answers).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    prompt: 0,
                    outcome: earlierOutcome,
                    stopReason: 'end_turn',
                    terminalId: terminal.id,
                }),
                expect.objectContaining({ prompt: 1, outcome: 'current', stopReason: 'end_turn' }),
            ]),
        );
        expect(JSON.stringify(answers)).not.toContain('and then');
    });

    it("takes a delegating Agent's redirect into the exact running turn, and refuses one for a turn that ended", async () => {
        const { service, terminal, until } = await fixture({ provider: 'antigravity' });
        await service.send(terminal.id, { text: 'slow please' });
        const running = await until((snapshot) => snapshot.activeTurnId !== undefined);
        const launchId = service.delegation.liveLaunchId(terminal.id) ?? '';
        const turnId = running.activeTurnId ?? '';
        await service.delegation.steerToLaunch(terminal.id, launchId, {
            turnId,
            inputEpoch: undefined,
            text: 'new direction',
        });
        const done = await until(
            (snapshot) => snapshot.turns.at(-1)?.status === 'completed' && !snapshot.activeTurnId,
        );
        expect(done.turns).toHaveLength(1);
        expect(done.items.filter((item) => item.type === 'userMessage')).toMatchObject([
            { text: 'slow please' },
            { text: 'new direction', delivery: 'steered' },
        ]);
        await expect(
            service.delegation.steerToLaunch(terminal.id, launchId, {
                turnId,
                inputEpoch: undefined,
                text: 'too late',
            }),
        ).rejects.toMatchObject({ details: { steerRefusal: 'turn_changed' } });
    });
});
