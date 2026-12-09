import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { E2EApp } from './support/electron-app.ts';
import { expect, test } from './support/fixtures.ts';
import {
    createAdditionalShellSession,
    createProjectSession,
    launchCaxri,
    pageRequest,
    selectedSessionId,
    sessionCard,
} from './support/helpers.ts';
import {
    chooseContextMenuItem,
    isContextMenuItemEnabled,
    waitForContextMenu,
} from './support/native-context-menu.ts';

/**
 * Delivers a URL the way macOS does when the user clicks a `caxri://` link: an `open-url` event on Main's `app`. The
 * packaged Info.plist registration only decides whether macOS routes the click to Caxri; everything after it starts
 * here.
 */
async function clickCaxriLink(app: E2EApp, url: string): Promise<void> {
    await app.evaluate(({ app: electronApp }, link) => {
        electronApp.emit('open-url', { preventDefault: () => {} }, link);
    }, url);
}

test('a copied Session link selects its Session and explains an unavailable one', async () => {
    const testDirectory = await mkdtemp(join(tmpdir(), 'caxri-session-link-e2e-'));
    const userData = join(testDirectory, 'user-data');
    const root = join(testDirectory, 'project');
    await mkdir(root, { recursive: true });

    const running = await launchCaxri({
        clipboard: true,
        userDataDir: userData,
        testRootPath: root,
    });
    try {
        const first = await createProjectSession(running.page);
        await createAdditionalShellSession(running.page);
        const second = await selectedSessionId(running.page);
        expect(second).not.toBe(first);

        await sessionCard(running.page, first).click({ button: 'right' });
        await waitForContextMenu(running.app);
        expect(await isContextMenuItemEnabled(running.app, ['Copy', 'Conversation ID'])).toBe(
            false,
        );
        await chooseContextMenuItem(running.app, ['Copy', 'Session Link']);
        await expect(
            running.page.locator('[data-sonner-toast]').filter({ hasText: 'Session link copied' }),
        ).toBeVisible();
        const copied = `caxri://open/session/${first}`;
        // The clipboard fixture restores the developer's system clipboard after the run.
        await expect.poll(() => running.clipboard.textEquals(copied)).toBe(true);
        await running.clipboard.claimText(copied);

        await clickCaxriLink(running.app, copied);
        await expect.poll(() => selectedSessionId(running.page)).toBe(first);

        await pageRequest(running.page, 'session.archive', { sessionId: second });
        await clickCaxriLink(running.app, `caxri://open/session/${second}`);
        await expect(
            running.page
                .locator('[data-sonner-toast]')
                .filter({ hasText: 'This Session is archived' }),
        ).toBeVisible();
        expect(await selectedSessionId(running.page)).toBe(first);

        await clickCaxriLink(running.app, 'caxri://open/session/no-such-session');
        await expect(
            running.page
                .locator('[data-sonner-toast]')
                .filter({ hasText: 'This Session no longer exists' }),
        ).toBeVisible();
        expect(await selectedSessionId(running.page)).toBe(first);
    } finally {
        await running.app.close();
        await rm(testDirectory, { recursive: true, force: true });
    }
});
