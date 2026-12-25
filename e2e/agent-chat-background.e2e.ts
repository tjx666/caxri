import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openBackgroundWork } from './support/agent-chat-background-work.ts';
import { expectComposerValue } from './support/agent-chat-composer.ts';
import {
    fakeClaudeChatAgentMode,
    fakeCodexChatAgentMode,
    openAgentChat,
} from './support/agent-chat-fixture.ts';
import { allowE2EErrors, expect, test } from './support/fixtures.ts';
import {
    closeAppQuietly,
    createProjectSession,
    launchCaxri,
    VISIBLE_SESSION,
} from './support/helpers.ts';

/**
 * A temporary Project root and profile with the chosen fake Agent provider.
 */
async function fixture(prefix: string, provider: 'claude' | 'codex') {
    const temporary = await mkdtemp(join(tmpdir(), prefix));
    const directory = await realpath(temporary);
    const userData = join(directory, 'user-data');
    const root = join(directory, 'project');
    await mkdir(root, { recursive: true });
    const agentMode =
        provider === 'codex'
            ? await fakeCodexChatAgentMode(directory, userData)
            : await fakeClaudeChatAgentMode(userData);
    return { directory, agentMode, userData, root };
}

// eslint-disable-next-line no-empty-pattern -- Playwright requires a destructured fixture argument.
test('a Codex Chat opens a subagent and a background shell beside the Chat', async ({}, testInfo) => {
    const { directory, agentMode, userData, root } = await fixture(
        'caxri-agent-chat-tasks-',
        'codex',
    );
    const running = await launchCaxri({ agentMode, userDataDir: userData, testRootPath: root });
    try {
        const { page } = running;
        await createProjectSession(page, 'shell');
        await openAgentChat(page, 'Codex Chat');
        const chat = page.locator(VISIBLE_SESSION);
        const message = chat.getByRole('textbox', { name: 'Message' });

        await message.fill('start a subagent hold');
        await message.press('Enter');
        // The composer strip's Background work section lists the running subagent.
        const strip = await openBackgroundWork(chat);
        const openSubagent = strip.getByRole('button', { name: /^Open Inspect the fixtures/u });
        await expect(openSubagent).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath('codex-subagent-strip.png') });

        await openSubagent.click();
        const subagent = page.getByRole('region', { name: /Inspect the fixtures/u });
        await expect(subagent).toBeVisible();
        // `ls fixtures` reads as the listing it is, the same as in the Chat's own timeline: its work group sums it up
        // as a listing and opens to the command's own row.
        const work = subagent.getByRole('button', { name: /^Listed 1 folder/u });
        await expect(work).toBeVisible();
        await work.click();
        await expect(subagent.getByRole('button', { name: /^Listed fixtures/u })).toBeVisible();
        await expect(subagent.getByText(/still working/u).first()).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath('codex-subagent-tab.png') });
        await subagent.getByRole('button', { name: 'Stop' }).click();
        await expect(subagent.getByRole('button', { name: 'Stop' })).toHaveCount(0);

        await message.fill('run it in the background');
        await message.press('Enter');
        await expect(chat.getByText('The dev server is running in the background.')).toBeVisible();
        await (
            await openBackgroundWork(chat)
        )
            .getByRole('button', { name: /^Open .*bun run dev/u })
            .click();
        const shell = page.getByRole('region', { name: /bun run dev/u });
        await expect(shell.getByText(/tick \d+/u).first()).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath('codex-shell-tab.png') });
        await shell.getByRole('button', { name: 'Stop' }).click();
        await expect(shell.getByRole('button', { name: 'Stop' })).toHaveCount(0);
        await page.screenshot({ path: testInfo.outputPath('codex-shell-stopped.png') });

        // A wait names the subagent it waited for by its Background work title, as the Codex TUI does.
        await message.fill('use a subagent');
        await message.press('Enter');
        await expect(chat.getByText('The helper finished.')).toBeVisible();
        // The turn ended on a one-line reply, so its work stays in view without expanding the fold.
        await expect(
            chat.getByRole('button', { name: /^Worked(?: for |$)/u }).last(),
        ).toHaveAttribute('aria-expanded', 'true');
        const lastTurn = chat.locator('[data-disclosure="agent-chat-turn"]').last();
        const subagentSummary = lastTurn.getByRole('button', {
            name: 'Ran 1 agent, waited for Inspect the fixtures',
        });
        await expect(subagentSummary).toBeVisible();
        await expect(
            lastTurn.getByRole('button', { name: /^Started agent.*Inspect the fixtures/u }),
        ).toHaveCount(0);
        await subagentSummary.click();
        await expect(
            lastTurn.getByRole('button', { name: /^Started agent.*Inspect the fixtures/u }),
        ).toBeVisible();
        await expect(
            lastTurn.getByRole('button', { name: 'Waited for Inspect the fixtures', exact: true }),
        ).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath('codex-subagent-wait.png') });
    } finally {
        await closeAppQuietly(running.app);
        await rm(directory, { recursive: true, force: true });
    }
});

// eslint-disable-next-line no-empty-pattern -- Playwright requires a destructured fixture argument.
test('a Codex Chat stops all of its running background work at once', async ({}, testInfo) => {
    const { directory, agentMode, userData, root } = await fixture(
        'caxri-agent-chat-stop-all-',
        'codex',
    );
    const running = await launchCaxri({ agentMode, userDataDir: userData, testRootPath: root });
    try {
        const { page } = running;
        await createProjectSession(page, 'shell');
        await openAgentChat(page, 'Codex Chat');
        const chat = page.locator(VISIBLE_SESSION);
        const message = chat.getByRole('textbox', { name: 'Message' });

        await message.fill('start a subagent hold');
        await message.press('Enter');
        await expect(chat.getByText('A helper is working on it.')).toBeVisible();
        // A single running task takes no header: it keeps its own Stop, with no fold and no Stop all.
        const sole = await openBackgroundWork(chat);
        await expect(
            sole.getByRole('button', { name: /^Stop Inspect the fixtures/u }),
        ).toBeVisible();
        await expect(sole.getByRole('button', { name: 'Stop all' })).toHaveCount(0);
        await expect(sole.locator('[data-agent-chat-strip-fold]')).toHaveCount(0);
        await page.screenshot({ path: testInfo.outputPath('codex-background-single.png') });

        await message.fill('run it in the background');
        await message.press('Enter');
        await expect(chat.getByText('The dev server is running in the background.')).toBeVisible();
        // Two running tasks: the header starts collapsed with Stop all, and unfolding reveals each row's Stop.
        const strip = chat.getByRole('region', { name: 'Background work' });
        const fold = strip.locator('[data-agent-chat-strip-fold]');
        const stopAll = strip.getByRole('button', { name: 'Stop all' });
        await expect(fold).toHaveAttribute('aria-expanded', 'false');
        await expect(fold).toContainText('2 running');
        await expect(strip.getByRole('listitem')).toHaveCount(0);
        await expect(stopAll).toHaveCount(1);
        await fold.click();
        await expect(fold).toHaveAttribute('aria-expanded', 'true');
        await expect(strip.getByRole('button', { name: /^Stop / })).toHaveCount(3);

        const runShell = async (count: number) => {
            await message.fill('run it in the background');
            await message.press('Enter');
            await expect(strip.getByRole('listitem')).toHaveCount(count);
        };
        await runShell(3);
        await runShell(4);
        // Every row shows unfolded; the header counts them and keeps Stop all.
        await expect(fold).toContainText('4 running');
        await page.screenshot({ path: testInfo.outputPath('codex-stop-all.png') });

        // The header folds the whole list and still says what runs.
        await fold.click();
        await expect(fold).toHaveAttribute('aria-expanded', 'false');
        await expect(strip.getByRole('listitem')).toHaveCount(0);
        await expect(fold).toContainText('4 running');
        await page.screenshot({ path: testInfo.outputPath('codex-background-folded.png') });
        await fold.click();
        await expect(strip.getByRole('listitem')).toHaveCount(4);

        // A stopped task leaves the list.
        await strip.getByRole('button', { name: /^Stop Inspect the fixtures/u }).click();
        await expect(strip.getByRole('listitem')).toHaveCount(3);

        await stopAll.click();
        await expect(chat.getByRole('button', { name: /^Stop / })).toHaveCount(0);
        await expect(strip).toHaveCount(0);
        await page.screenshot({ path: testInfo.outputPath('codex-stop-all-stopped.png') });
    } finally {
        await closeAppQuietly(running.app);
        await rm(directory, { recursive: true, force: true });
    }
});

// eslint-disable-next-line no-empty-pattern -- Playwright requires a destructured fixture argument.
test('a Codex Chat steers Enter into a running turn, queues follow-ups on Cmd+Enter as one turn, and steers the queue on an empty Enter', async ({}, testInfo) => {
    const { directory, agentMode, userData, root } = await fixture(
        'caxri-agent-chat-queue-',
        'codex',
    );
    const running = await launchCaxri({ agentMode, userDataDir: userData, testRootPath: root });
    try {
        const { page } = running;
        await createProjectSession(page, 'shell');
        await openAgentChat(page, 'Codex Chat');
        const chat = page.locator(VISIBLE_SESSION);
        const message = chat.getByRole('textbox', { name: 'Message' });

        await message.fill('slow please');
        await message.press('Enter');
        await expect(chat.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
        await message.fill('hello after this');
        // While a turn runs, Send steers; holding the queue modifier turns it into Queue before Enter is pressed.
        await expect(chat.getByRole('button', { name: 'Steer message' })).toBeVisible();
        await page.keyboard.down('ControlOrMeta');
        await expect(chat.getByRole('button', { name: 'Queue message' })).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath('codex-queue-held.png') });
        await page.keyboard.up('ControlOrMeta');
        await message.press('ControlOrMeta+Enter');
        // The message leaves the composer at once, before Server Core answers.
        await expectComposerValue(message, '');
        const queue = chat.getByRole('region', { name: 'Queued messages' });
        await expect(queue.getByText('hello after this')).toBeVisible();
        await message.fill('hello second');
        await message.press('ControlOrMeta+Enter');
        await expect(queue.getByText('hello second')).toBeVisible();
        await message.fill('hello third');
        await message.press('ControlOrMeta+Enter');
        await expect(queue.getByText('hello third')).toBeVisible();
        await message.fill('hello edit');
        await message.press('ControlOrMeta+Enter');
        await expect(queue.getByText('hello edit')).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath('codex-queue.png') });

        // A steer the provider refuses gives the message back to the composer instead of losing it, and says why.
        allowE2EErrors([{ source: 'renderer', event: 'toast', code: 'ERROR_TOAST', count: 1 }]);
        await message.fill('hello refuse');
        await message.press('Enter');
        await expectComposerValue(message, 'hello refuse');
        await expect(chat.locator('[data-agent-chat-pending]')).toHaveCount(0);
        await message.fill('hello steer');
        await message.press('Enter');
        const steeredMark = chat.getByRole('img', { name: /^Steered:/ });
        await expect(steeredMark).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath('codex-steered.png') });

        await chat.getByRole('button', { name: 'Stop', exact: true }).click();
        await expect(chat.getByText('Queue paused')).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath('codex-queue-paused.png') });
        // Editing takes the message out of the queue and back into the empty composer.
        await queue.getByRole('button', { name: 'Edit queued message' }).last().click();
        await expectComposerValue(message, 'hello edit');
        await expect(queue.getByText('hello edit')).toHaveCount(0);
        // Into an empty composer, Delete moves a text message back instead of discarding it, and says so.
        await message.fill('');
        await queue
            .getByRole('button', { name: 'Move queued message back to the composer' })
            .last()
            .click();
        await expectComposerValue(message, 'hello third');
        await expect(queue.getByText('hello third')).toHaveCount(0);
        // With a draft in the composer, Delete discards the message, and Undo in the toast puts it back where it was,
        // not at the end.
        await queue.getByRole('button', { name: 'Delete queued message' }).first().click();
        await expect(queue.getByText('hello after this')).toHaveCount(0);
        await page.screenshot({
            path: testInfo.outputPath('codex-queue-undo.png'),
            animations: 'disabled',
        });
        await page
            .locator('[data-sonner-toast]')
            .getByRole('button', { name: 'Undo', exact: true })
            .click();
        await expect(queue.getByRole('listitem')).toHaveCount(2);
        await expect(queue.getByRole('listitem')).toContainText([
            'hello after this',
            'hello second',
        ]);
        await chat.getByRole('button', { name: 'Resume' }).click();
        // The two messages left in the queue go out together, as one message and one turn.
        await expect(
            chat.getByText('Hello from fake Codex. You said: hello after this'),
        ).toBeVisible();
        await expect(queue).toHaveCount(0);
        await expect(
            chat.locator('[data-agent-chat-user-message]').filter({ hasText: 'hello after this' }),
        ).toContainText('hello second');
        // A queued message reads as an ordinary one once delivered; only a steered message keeps a mark.
        await expect(chat.getByText('Queued', { exact: true })).toHaveCount(0);
        await page.screenshot({ path: testInfo.outputPath('codex-queue-drained.png') });

        // With nothing typed, Enter steers the queued message into the running turn, as the placeholder says.
        await message.fill('slow please');
        await message.press('Enter');
        await expect(chat.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
        await message.fill('hello fourth');
        await message.press('ControlOrMeta+Enter');
        await expect(queue.getByText('hello fourth')).toBeVisible();
        await expect(message).toHaveAttribute(
            'aria-placeholder',
            'Enter to steer the first queued message',
        );
        // The row's actions show without hovering it, as the Codex app's queue rows do.
        await page.mouse.move(0, 0);
        const fourthRow = queue.getByRole('listitem').filter({ hasText: 'hello fourth' });
        await expect(fourthRow.getByRole('button', { name: 'Steer now' })).toBeVisible();
        await expect(fourthRow.getByRole('button', { name: 'Edit queued message' })).toBeVisible();
        await expect(
            fourthRow.getByRole('button', { name: 'Move queued message back to the composer' }),
        ).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath('codex-queue-empty-enter.png') });
        await message.press('Enter');
        await expect(queue).toHaveCount(0);
        await expect(steeredMark).toHaveCount(2);
        await expect(
            chat.locator('[data-agent-chat-user-message]').filter({ hasText: 'hello fourth' }),
        ).toBeVisible();
    } finally {
        await closeAppQuietly(running.app);
        await rm(directory, { recursive: true, force: true });
    }
});

// eslint-disable-next-line no-empty-pattern -- Playwright requires a destructured fixture argument.
test('a Claude Chat reopens a finished subagent and stops a background shell', async ({}, testInfo) => {
    const { directory, agentMode, userData, root } = await fixture(
        'caxri-claude-chat-tasks-',
        'claude',
    );
    const running = await launchCaxri({ agentMode, userDataDir: userData, testRootPath: root });
    try {
        const { page } = running;
        await createProjectSession(page, 'shell');
        await openAgentChat(page, 'Claude Chat');
        const chat = page.locator(VISIBLE_SESSION);
        const message = chat.getByRole('textbox', { name: 'Message' });

        await message.fill('use a subagent');
        await message.press('Enter');
        await expect(chat.getByText('The subagent finished.')).toBeVisible();
        // A finished subagent leaves the strip; pointing at the folded turn's row reveals its count, which still opens
        // it without expanding the fold. The turn ended on a one-line reply, so its fold starts open; fold it first.
        const fold = chat.getByRole('button', { name: /^Worked(?: for |$)/u }).first();
        await expect(fold).toHaveAttribute('aria-expanded', 'true');
        await fold.click();
        await expect(fold).toHaveAttribute('aria-expanded', 'false');
        await fold.hover();
        await page.screenshot({ path: testInfo.outputPath('claude-turn-subagent-entry.png') });
        await chat.getByRole('button', { name: 'Open subagent Survey the project' }).click();
        await expect(fold).toHaveAttribute('aria-expanded', 'false');
        const subagent = page.getByRole('region', { name: 'Survey the project' });
        await expect(subagent.getByText('Found a README.').first()).toBeVisible();
        // Priced from the subagent's own transcript, not the provider's latest-request token count.
        await expect(subagent.getByText(/66\.9k tokens · \$0\.\d\d · 1 tool use/u)).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath('claude-subagent-tab.png') });
        // The Portal overlays the Chat's right edge, where the next row's Stop button sits.
        await page.getByRole('button', { name: 'Close Side View' }).click();
        await expect(subagent).toHaveCount(0);

        // A background subagent's call returns as soon as it launches, yet its row reads as running until it ends.
        await message.fill('background agent');
        await message.press('Enter');
        const folds = chat.getByRole('button', { name: /^Worked(?: for |$)/u });
        await expect(folds).toHaveCount(2);
        // The turn ended on a one-line reply, so its work stays in view without expanding the fold.
        await expect(folds.last()).toHaveAttribute('aria-expanded', 'true');
        await expect(
            chat.getByRole('button', { name: /^Running agent Watch the build/u }),
        ).toBeVisible();
        await page.screenshot({
            path: testInfo.outputPath('claude-background-subagent-running.png'),
        });
        await chat.getByRole('button', { name: 'Stop Watch the build' }).click();
        await expect(
            chat.getByRole('button', { name: /^Ran agent Watch the build/u }),
        ).toBeVisible();
        await page.screenshot({
            path: testInfo.outputPath('claude-background-subagent-ended.png'),
        });

        await message.fill('run in background');
        await message.press('Enter');
        const strip = await openBackgroundWork(chat);
        await strip.getByRole('button', { name: /^Open / }).click();
        // The Bash call's description names the shell; its tab still shows the command line above the output.
        await expect(
            (await openBackgroundWork(chat)).getByRole('button', {
                name: 'Open Print ticks',
            }),
        ).toBeVisible();
        const shell = page.getByRole('region', { name: 'Print ticks' });
        await expect(shell.getByText(/^\$ while true/u)).toBeVisible();
        await expect(shell.getByText(/tick \d+/u).first()).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath('claude-shell-tab.png') });
        // The Portal covers the strip's trailing Stop when the Secondary Sidebar is hidden; stop from the tab instead.
        await shell.getByRole('button', { name: 'Stop' }).click();
        // Background work is live status: the section leaves once nothing runs.
        await expect(strip).toHaveCount(0);
        await expect(shell.getByRole('button', { name: 'Stop' })).toHaveCount(0);
        await page.screenshot({ path: testInfo.outputPath('claude-shell-stopped.png') });
    } finally {
        await closeAppQuietly(running.app);
        await rm(directory, { recursive: true, force: true });
    }
});

// eslint-disable-next-line no-empty-pattern -- Playwright requires a destructured fixture argument.
test('a Codex turn that spawned many subagents counts them beside its Worked label and lists them to open', async ({}, testInfo) => {
    const { directory, agentMode, userData, root } = await fixture(
        'caxri-agent-chat-many-subagents-',
        'codex',
    );
    const running = await launchCaxri({ agentMode, userDataDir: userData, testRootPath: root });
    try {
        const { page } = running;
        await createProjectSession(page, 'shell');
        await openAgentChat(page, 'Codex Chat');
        const chat = page.locator(VISIBLE_SESSION);
        const message = chat.getByRole('textbox', { name: 'Message' });

        await message.fill('manyagents please');
        await message.press('Enter');
        await expect(chat.getByText('Every reviewer finished.')).toBeVisible();
        const fold = chat.getByRole('button', { name: /^Worked(?: for |$)/u }).last();
        await expect(fold).toBeVisible();
        await expect(
            chat.getByRole('button', { name: /^Ran 7 agents, waited for /u }),
        ).toBeVisible();
        await expect(chat.getByRole('button', { name: /^Started agent/u })).toHaveCount(0);
        // Seven subagents fold into one count beside the toggle, which lists them to choose from.
        await fold.hover();
        const subagents = chat.getByRole('button', { name: 'Subagents in this turn: 7' });
        await subagents.click();
        await expect(page.getByRole('menu').getByRole('menuitem')).toHaveCount(7);
        await page.screenshot({ path: testInfo.outputPath('codex-many-subagents-menu.png') });
        await page.keyboard.press('Escape');
        const toggle = await fold.evaluate((element) => ({
            width: element.getBoundingClientRect().width,
            scrollWidth: element.scrollWidth,
            height: element.getBoundingClientRect().height,
        }));
        expect(toggle.width).toBeGreaterThanOrEqual(toggle.scrollWidth);
        expect(toggle.height).toBeLessThan(32);
        await page.screenshot({ path: testInfo.outputPath('codex-many-subagents.png') });
    } finally {
        await closeAppQuietly(running.app);
        await rm(directory, { recursive: true, force: true });
    }
});
