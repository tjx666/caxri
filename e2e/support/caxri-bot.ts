import type { Locator, Page } from './fixtures.ts';
import { expect } from './fixtures.ts';
import { pageRequest } from './helpers.ts';

/**
 * The mounted Caxri Bot Navigation Rail view inside the primary Workbench window. Scoping Bot locators through this
 * helper prevents matching hidden Chat Terminals or panes kept alive behind `[hidden]`.
 */
export function botView(workbench: Page): Locator {
    return workbench.locator('[data-navigation-view="bot"]');
}

/**
 * Switches the primary Workbench window to the Caxri Bot Rail view and, when this profile has never started Caxri Bot,
 * presses the first start prompt's Start button with the preselected Agent, so a spec reaches the same running Caxri
 * Bot it did before the prompt existed. A Caxri Bot that already has its rows (running or stopped) resumes without a
 * prompt. `caxri-bot.e2e.ts` covers the prompt itself.
 */
export async function openCaxriBot(workbench: Page): Promise<Locator> {
    await pageRequest(workbench, 'caxriBot.open');
    const bot = botView(workbench);
    await expect(bot).toBeVisible();
    const start = bot.getByRole('button', { name: 'Start Caxri Bot', exact: true });
    await expect
        .poll(async () => {
            if (await start.isVisible()) return 'prompt';
            return (await pageRequest(workbench, 'bot.snapshot')) ? 'started' : 'pending';
        })
        .not.toBe('pending');
    if (await start.isVisible()) await start.click();
    return bot;
}
