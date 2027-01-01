import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { fakeClaudeChatAgentMode, openAgentChat } from './support/agent-chat-fixture.ts';
import { expect, test } from './support/fixtures.ts';
import {
    closeAppQuietly,
    createProjectSession,
    launchCaxri,
    pageRequest,
    selectedSessionId,
    VISIBLE_SESSION,
} from './support/helpers.ts';

interface BootstrapSnapshot {
    projects: Array<{ id: string }>;
    sessions: Array<{ id: string; lastUserMessageAt?: number; projectId: string }>;
}

/**
 * Verifies the cross-Project "Recently chatted" popover end to end across Renderer, IPC, and Server Core: empty before
 * any message, ordered by human message sends across Projects (excluding merely viewed Sessions), showing the current
 * Session badge, and switching Sessions on click.
 */
test('Recently chatted popover lists cross-Project chatted Sessions in send order and switches on click', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'caxri-session-recent-chatted-e2e-'));
    const userData = join(directory, 'user-data');
    const roots = ['alpha', 'beta'].map((name) => join(directory, name));
    await Promise.all(roots.map((root) => mkdir(root, { recursive: true })));
    const agentMode = await fakeClaudeChatAgentMode(userData);
    const running = await launchCaxri({
        agentMode,
        userDataDir: userData,
        testRootPath: roots[0],
        env: { CAXRI_TEST_ROOT_PATHS: JSON.stringify(roots) },
    });
    try {
        const { page } = running;
        const unchattedShellId = await createProjectSession(page, 'shell');
        const initialBootstrap = await pageRequest<BootstrapSnapshot>(page, 'app.bootstrap');
        const alphaProjectId = initialBootstrap.projects[0]?.id;
        if (!alphaProjectId) throw new Error('Initial Project was not created');

        const { session: alphaSession } = await pageRequest<{ session: { id: string } }>(
            page,
            'session.create',
            { projectId: alphaProjectId, defaultAgent: 'shell' },
        );
        await pageRequest(page, 'session.rename', {
            sessionId: unchattedShellId,
            title: 'Gamma Unchatted',
        });
        await pageRequest(page, 'session.rename', {
            sessionId: alphaSession.id,
            title: 'Alpha Audit',
        });

        // The second Project consumes the next folder grant supplied through CAXRI_TEST_ROOT_PATHS.
        const betaRoot = await pageRequest<string | null>(page, 'dialog.selectDirectory');
        if (betaRoot !== roots[1]) throw new Error('Second Project root fixture was not granted');
        const betaProject = await pageRequest<{ id: string }>(page, 'project.create', {
            rootPath: betaRoot,
        });
        const { session: betaSession } = await pageRequest<{ session: { id: string } }>(
            page,
            'session.create',
            { projectId: betaProject.id, defaultAgent: 'shell' },
        );
        await pageRequest(page, 'session.rename', {
            sessionId: betaSession.id,
            title: 'Beta Review',
        });

        const trigger = page.locator('[data-session-recent-chatted="true"]');
        const emptyState = page.locator('[data-recent-chatted-empty="true"]');
        const list = page.locator('[data-recent-chatted-list="true"]');
        const readLastUserMessageAt = async (sessionId: string): Promise<number | undefined> => {
            const bootstrap = await pageRequest<BootstrapSnapshot>(page, 'app.bootstrap');
            return bootstrap.sessions.find((session) => session.id === sessionId)
                ?.lastUserMessageAt;
        };
        const openChatAndSend = async (sessionId: string, text: string): Promise<number> => {
            await pageRequest(page, 'session.select', { sessionId });
            await expect.poll(() => selectedSessionId(page)).toBe(sessionId);
            await openAgentChat(page, 'Claude Chat');
            const composer = page
                .locator(VISIBLE_SESSION)
                .getByRole('textbox', { name: 'Message' });
            await expect(composer).toBeVisible();
            await composer.fill(text);
            await composer.press('Enter');
            let stamped: number | undefined;
            await expect
                .poll(async () => {
                    stamped = await readLastUserMessageAt(sessionId);
                    return typeof stamped === 'number' && stamped > 0;
                })
                .toBe(true);
            return stamped!;
        };

        // No human message has been sent yet, so the popover renders its empty state.
        await trigger.click();
        await expect(emptyState).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(emptyState).toBeHidden();

        const alphaTimestamp = await openChatAndSend(alphaSession.id, 'hello from alpha');
        const betaTimestamp = await openChatAndSend(betaSession.id, 'hello from beta');
        expect(betaTimestamp).toBeGreaterThan(alphaTimestamp);

        // Selecting a third Session without sending a message must not add it to Recently chatted.
        await pageRequest(page, 'session.select', { sessionId: unchattedShellId });
        await expect.poll(() => selectedSessionId(page)).toBe(unchattedShellId);

        await trigger.click();
        await expect(list).toBeVisible();
        const rows = page.locator('[data-recent-chatted-session]');
        await expect(rows).toHaveCount(2);
        const orderedIds = await rows.evaluateAll((elements) =>
            elements.map((element) => element.dataset.recentChattedSession),
        );
        expect(orderedIds).toEqual([betaSession.id, alphaSession.id]);
        await expect(
            page.locator(`[data-recent-chatted-session="${betaSession.id}"]`),
        ).not.toHaveAttribute('aria-current', 'page');

        // Clicking a row switches to that Session and closes the popover.
        await page.locator(`[data-recent-chatted-session="${betaSession.id}"]`).click();
        await expect(list).toBeHidden();
        await expect.poll(() => selectedSessionId(page)).toBe(betaSession.id);

        // Reopening highlights the current Session and lets the user jump to the other Project's Session.
        await trigger.click();
        await expect(list).toBeVisible();
        await expect(
            page.locator(`[data-recent-chatted-session="${betaSession.id}"]`),
        ).toHaveAttribute('aria-current', 'page');
        await expect(
            page.locator(`[data-recent-chatted-session="${alphaSession.id}"]`),
        ).not.toHaveAttribute('aria-current', 'page');
        await page.locator(`[data-recent-chatted-session="${alphaSession.id}"]`).click();
        await expect(list).toBeHidden();
        await expect.poll(() => selectedSessionId(page)).toBe(alphaSession.id);
    } finally {
        await closeAppQuietly(running.app);
        await rm(directory, { recursive: true, force: true });
    }
});
