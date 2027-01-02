import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AppSettings, BotSnapshot } from '@caxri/protocol';

import { createFakeAgentMode } from './support/agent-fixture.ts';
import { openCaxriBot } from './support/caxri-bot.ts';
import { expect, test } from './support/fixtures.ts';
import {
    closeAppQuietly,
    createShellSession,
    launchCaxri,
    pageRequest,
} from './support/helpers.ts';

/**
 * Caxri Bot lives inside the primary Workbench window, so it shares app zoom and macOS fullscreen chrome directly with
 * the Workbench (including across a reload after durable events push the original transition out of the event
 * journal).
 */
// eslint-disable-next-line no-empty-pattern -- Playwright requires object destructuring for its fixture argument
test('Caxri Bot view shares window zoom and fullscreen chrome with the Workbench', async ({}, testInfo) => {
    const directory = await mkdtemp(join(tmpdir(), 'caxri-bot-chrome-e2e-'));
    const userData = join(directory, 'user-data');
    const root = join(directory, 'project');
    await mkdir(root);
    const agentMode = await createFakeAgentMode({
        userDataDir: userData,
        providers: { codex: {} },
    });
    const running = await launchCaxri({ agentMode, userDataDir: userData, testRootPath: root });
    try {
        await createShellSession(running.page);
        const settings = await pageRequest<{ value: AppSettings }>(running.page, 'settings.get');
        settings.value['window.zoomLevel'] = 1;
        await pageRequest(running.page, 'settings.update', {
            source: JSON.stringify(settings.value),
        });
        await expect
            .poll(() =>
                running.page.evaluate(() =>
                    document.documentElement.style.getPropertyValue('--window-zoom-factor'),
                ),
            )
            .toBe('1.2');

        const bot = await openCaxriBot(running.page);
        expect(running.app.windows().length).toBe(1);
        await expect(bot.locator('.terminal-pane .xterm-rows')).toContainText('Fake codex ready');
        const header = bot.locator('.caxri-bot-header');
        await expect(header).toBeVisible();
        await expect(
            running.page.locator('.navigation-rail-logo-cap [data-caxri-logo]'),
        ).toHaveCount(0);

        await running.app.evaluate(({ BrowserWindow }) => {
            const window = BrowserWindow.getAllWindows().at(0);
            if (!window) throw new Error('Main window is missing');
            window.isFullScreen = () => true;
            window.emit('enter-full-screen');
            for (let index = 0; index < 300; index += 1) window.emit('enter-full-screen');
        });
        await expect(
            running.page.locator('.navigation-rail-logo-cap img[data-caxri-logo]'),
        ).toBeVisible();
        await expect(header).toHaveCSS('padding-left', '60px');

        // Reloading while fullscreen preserves the fullscreen chrome from Main's live window state.
        await running.page.reload();
        await expect(
            running.page.locator('.navigation-rail-logo-cap img[data-caxri-logo]'),
        ).toBeVisible();
        await testInfo.attach('bot-fullscreen-zoomed', {
            body: await running.page.screenshot(),
            contentType: 'image/png',
        });
    } finally {
        await closeAppQuietly(running.app);
        await rm(directory, { recursive: true, force: true });
    }
});

/**
 * Caxri Bot stays mounted across Navigation Rail switches while running, and `Cmd+[` toggles only the active view's own
 * left sidebar (Bot's Sessions board while on Bot, never Chat's Primary Side Bar behind it).
 */
// eslint-disable-next-line no-empty-pattern -- Playwright requires object destructuring for its fixture argument
test('Caxri Bot view keeps its live Terminal across view switches and toggles its own board with Cmd+[', async ({}, testInfo) => {
    const directory = await mkdtemp(join(tmpdir(), 'caxri-bot-rail-keepalive-e2e-'));
    const userData = join(directory, 'user-data');
    const root = join(directory, 'project');
    await mkdir(root);
    const agentMode = await createFakeAgentMode({
        userDataDir: userData,
        providers: { codex: {} },
    });
    const running = await launchCaxri({ agentMode, userDataDir: userData, testRootPath: root });
    try {
        await createShellSession(running.page);
        const bot = await openCaxriBot(running.page);
        await expect(bot.locator('.terminal-pane .xterm-rows')).toContainText('Fake codex ready');
        const before = await pageRequest<BotSnapshot>(running.page, 'bot.snapshot');
        const botProcessId = before.workbench.terminals.find(
            ({ id }) => id === before.identity.terminalId,
        )?.processId;

        const board = bot.locator('.caxri-bot-board');
        await expect(board).toBeVisible();
        await running.page.keyboard.press('Meta+BracketLeft');
        await expect(board).toHaveCount(0);

        // Switching to Chat shows Chat's Primary Side Bar untouched while Bot stays mounted in keep-alive.
        await running.page.locator('[data-navigation-rail-item="chat"]').click();
        await expect(bot).toBeHidden();
        await expect(running.page.locator('.session-primary-sidebar')).toBeVisible();

        // Opening Settings and returning via Ctrl+Alt+2 brings back the exact same running Bot Terminal.
        await running.page.keyboard.press('Meta+,');
        await expect(running.page.locator('[data-settings-page]')).toBeVisible();
        await running.page.keyboard.press('Control+Alt+Digit2');
        await expect(bot).toBeVisible();
        await expect(board).toHaveCount(0);
        await running.page.keyboard.press('Meta+BracketLeft');
        await expect(board).toBeVisible();
        await expect(bot.locator('.terminal-pane .xterm-rows')).toContainText('Fake codex ready');

        const after = await pageRequest<BotSnapshot>(running.page, 'bot.snapshot');
        expect(
            after.workbench.terminals.find(({ id }) => id === after.identity.terminalId)?.processId,
        ).toBe(botProcessId);
        await testInfo.attach('bot-after-view-switches', {
            body: await running.page.screenshot(),
            contentType: 'image/png',
        });
    } finally {
        await closeAppQuietly(running.app);
        await rm(directory, { recursive: true, force: true });
    }
});
