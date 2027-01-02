import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as DataCommands from '../bot-data-commands';

const mocks = vi.hoisted(() => ({ ran: [] as string[] }));

vi.mock('../bot-data-commands', async (importOriginal) => ({
    ...(await importOriginal<typeof DataCommands>()),
    switchBotAgent: (current: string | undefined, next: string) => {
        mocks.ran.push(`switch ${current} -> ${next}`);
        return Promise.resolve();
    },
}));

import type { Translate } from '../../../i18n';
import { withLocale } from '../../../i18n';
import { caxriBot as enCaxriBot } from '../../../i18n/locales/en/caxri-bot';
import { setBotBoardVisible, useBotBoardUiStore } from '../bot-board-store';
import { closeBotClearData, openBotClearData, useBotDialogsStore } from '../bot-dialogs-store';
import type { BotPaletteContext } from '../bot-palette';
import { botPaletteCommands, runBotPaletteAction } from '../bot-palette';

const english: Readonly<Record<string, string>> = {
    ...enCaxriBot,
};
const t: Translate = withLocale((key, parameters) =>
    (english[key] ?? key).replaceAll(/\{\{(\w+)\}\}/g, (_, name: string) =>
        String(parameters?.[name] ?? ''),
    ),
);

const context: BotPaletteContext = {
    agent: 'codex',
    boardScope: 'bot',
    isBoardVisible: true,
    isInboxVisible: false,
};

function titles(overrides: Partial<BotPaletteContext> = {}): string[] {
    return botPaletteCommands({ ...context, ...overrides }, t).map(({ title }) => title);
}

beforeEach(() => {
    mocks.ran.length = 0;
});

describe('botPaletteCommands', () => {
    it('offers only the Agents Caxri Bot does not already run', () => {
        expect(titles()).toContain('Switch Caxri Bot to Claude');
        expect(titles()).not.toContain('Switch Caxri Bot to Codex');
        expect(titles({ agent: 'claude' })).toContain('Switch Caxri Bot to Codex');
    });

    it('names the state each column toggle moves to', () => {
        expect(titles()).toEqual(expect.arrayContaining(['Hide Sessions', 'Show Needs you']));
        expect(titles({ isBoardVisible: false, isInboxVisible: true })).toEqual(
            expect.arrayContaining(['Show Sessions', 'Hide Needs you']),
        );
        expect(titles({ boardScope: 'all' })).toContain('Show Only Caxri Bot Sessions');
        expect(titles()).toContain('Show Every Session');
    });

    it('gives every row a unique id, since the palette tracks the highlighted row by it', () => {
        const ids = botPaletteCommands(context, t).map(({ id }) => id);
        expect(new Set(ids).size).toBe(ids.length);
    });
});

describe('closeBotClearData', () => {
    it('lets a late clear close only the dialog it was submitted from', () => {
        openBotClearData();
        const submittedFrom = useBotDialogsStore.getState().clearDataRequestId;
        closeBotClearData();
        openBotClearData();

        const reopened = useBotDialogsStore.getState().clearDataRequestId;
        expect(reopened).not.toBe(submittedFrom);

        closeBotClearData(submittedFrom);
        expect(useBotDialogsStore.getState().clearDataRequestId).toBe(reopened);
        closeBotClearData(reopened);
        expect(useBotDialogsStore.getState().clearDataRequestId).toBeUndefined();
    });
});

describe('runBotPaletteAction', () => {
    it('shows the board when the row changes its scope', () => {
        setBotBoardVisible(false);
        runBotPaletteAction({ kind: 'boardScope', scope: 'all' }, 'codex');
        expect(useBotBoardUiStore.getState()).toMatchObject({
            scope: 'all',
            isVisible: true,
        });
    });

    it('opens Clear Caxri Bot Data as a fresh request', () => {
        const before = useBotDialogsStore.getState().lastClearDataRequestId;
        runBotPaletteAction({ kind: 'clearData' }, 'codex');
        expect(useBotDialogsStore.getState().clearDataRequestId).toBe(before + 1);
    });

    it('switches from the current Agent', () => {
        runBotPaletteAction({ kind: 'switchAgent', agent: 'claude' }, 'codex');
        expect(mocks.ran).toEqual(['switch codex -> claude']);
    });
});
