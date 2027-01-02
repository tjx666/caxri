import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    request: vi.fn(),
    showConfirm: vi.fn(),
}));

vi.mock('../../../lib/caxri', () => ({
    caxri: { request: mocks.request, window: { showConfirm: mocks.showConfirm } },
}));

import { useNavigationViewStore } from '../../../stores/navigation/navigation-view';
import { useCaxriBotStore } from '../bot-client';
import { stopBotFromWorkbench } from '../bot-stop-commands';

function answerStatus(state: string): void {
    mocks.request.mockImplementation((method: string) =>
        Promise.resolve(method === 'bot.status' ? { state } : null),
    );
}

beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    useNavigationViewStore.setState({ activeView: 'chat', previousView: 'chat' });
    useCaxriBotStore.setState({
        identity: { projectId: 'p', sessionId: 's', terminalId: 't' },
        workbench: undefined,
    });
});

describe('stopBotFromWorkbench', () => {
    it('stops an idle Caxri Bot without asking, clears runtime, and returns to Chat if Bot was active', async () => {
        answerStatus('idle');
        useNavigationViewStore.setState({ activeView: 'bot', previousView: 'chat' });

        await stopBotFromWorkbench();

        expect(mocks.showConfirm).not.toHaveBeenCalled();
        expect(mocks.request).toHaveBeenCalledWith('caxriBot.stop');
        expect(useCaxriBotStore.getState().identity).toBeUndefined();
        expect(useNavigationViewStore.getState().activeView).toBe('chat');
    });

    it('asks before ending a running Caxri Bot turn and stops only once confirmed', async () => {
        answerStatus('working');
        mocks.showConfirm.mockResolvedValue(true);

        await stopBotFromWorkbench();

        expect(mocks.showConfirm).toHaveBeenCalledWith(
            expect.objectContaining({
                title: 'Stop the running turn?',
                confirmLabel: 'Stop Caxri Bot',
            }),
        );
        expect(mocks.request).toHaveBeenCalledWith('caxriBot.stop');
    });

    it('keeps a running Caxri Bot when the question is cancelled', async () => {
        answerStatus('working');
        mocks.showConfirm.mockResolvedValue(false);

        await stopBotFromWorkbench();

        expect(mocks.request).not.toHaveBeenCalledWith('caxriBot.stop');
        expect(useCaxriBotStore.getState().identity?.terminalId).toBe('t');
    });
});
