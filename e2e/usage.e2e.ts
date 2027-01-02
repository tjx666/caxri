import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { BootstrapState } from '@caxri/protocol';
import Database from 'better-sqlite3';

import { writeCodexUsageRollout } from './support/codex-usage-rollout.ts';
import type { Locator, Page } from './support/fixtures.ts';
import { expect, test } from './support/fixtures.ts';
import {
    createProjectSession,
    launchCaxri,
    pageRequest,
    VISIBLE_SESSION,
} from './support/helpers.ts';

const CODEX_THREAD_ID = '01a1169a-d6bd-7b81-9ad9-6a6b432c3892';
const CODEX_SESSION_THREAD_ID = '01a1169a-d6bd-7b81-9ad9-6a6b432c3893';

/**
 * A content-free Codex rollout as if run in a plain terminal outside any Project.
 */
const writeOutsideCodexRollout = (userDataDirectory: string): Promise<void> =>
    writeCodexUsageRollout(userDataDirectory, {
        cwd: '/tmp/elsewhere',
        inputTokens: 1_200,
        outputTokens: 300,
        threadId: CODEX_THREAD_ID,
    });

async function runOpenUsage(page: Page): Promise<void> {
    await page.keyboard.press('Meta+Shift+P');
    const palette = page.getByRole('dialog');
    await palette.getByPlaceholder('Search projects, sessions, and commands…').fill('open usage');
    await palette.getByText('Open Usage', { exact: true }).click();
}

test('Open Usage asks for a Project first, then opens the Usage tab and switches its scope', async () => {
    const testDirectory = await mkdtemp(join(tmpdir(), 'caxri-usage-e2e-'));
    const root = join(testDirectory, 'project');
    const userDataDirectory = join(testDirectory, 'user-data');
    await mkdir(root, { recursive: true });
    await writeOutsideCodexRollout(userDataDirectory);
    const running = await launchCaxri({ userDataDir: userDataDirectory, testRootPath: root });
    try {
        await runOpenUsage(running.page);
        await expect(running.page.getByText('Add a Project to open Usage')).toBeVisible();

        await createProjectSession(running.page, 'shell');
        await runOpenUsage(running.page);
        const usage = running.page.locator(`${VISIBLE_SESSION} [data-usage-page]`);
        await expect(usage.getByRole('heading', { name: 'Usage' })).toBeVisible();
        // A fresh profile has no Agent conversations, so the report settles on the empty state.
        await expect(usage.getByText('No Agent usage yet')).toBeVisible();
        await usage.getByRole('button', { name: '7D' }).click();
        await expect(usage.getByText('No Agent usage yet')).toBeVisible();

        // This Mac adds the conversation run outside Caxri, grouped outside every Project. The empty Caxri report offers
        // the same scope switch as a button, so that is the path exercised here.
        await usage.getByRole('button', { name: 'Show This Mac', exact: true }).click();
        await expect(usage.getByRole('button', { name: 'This Mac', exact: true })).toHaveAttribute(
            'aria-pressed',
            'true',
        );
        await expect(usage.getByText('Outside Caxri', { exact: true }).first()).toBeVisible();
        await expect(usage.getByText('Across 0 Sessions + 1 outside')).toBeVisible();
        await usage.getByRole('button', { name: 'Caxri', exact: true }).click();
        await expect(usage.getByText('No Agent usage yet')).toBeVisible();
    } finally {
        await running.app.close();
        await rm(testDirectory, { recursive: true, force: true });
    }
});

/**
 * The Usage page's date format, `Oct 7, 2026`.
 */
function usageDate(date: Date): string {
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

test('Usage narrows the report to today or to a custom span picked in its calendar', async () => {
    const testDirectory = await mkdtemp(join(tmpdir(), 'caxri-usage-e2e-'));
    const root = join(testDirectory, 'project');
    await mkdir(root, { recursive: true });
    const running = await launchCaxri({
        userDataDir: join(testDirectory, 'user-data'),
        testRootPath: root,
    });
    try {
        await createProjectSession(running.page, 'shell');
        await runOpenUsage(running.page);
        const usage = running.page.locator(`${VISIBLE_SESSION} [data-usage-page]`);
        const today = new Date();
        const firstOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);

        await usage.getByRole('button', { name: 'Today', exact: true }).click();
        await expect(usage.getByText(`${usageDate(today)} · Costs are API`)).toBeVisible();

        await usage.getByRole('button', { name: 'Custom', exact: true }).click();
        const calendar = running.page.getByRole('group', { name: 'Custom date range' });
        // Picked end first: the second click still completes the span in date order.
        await calendar.getByRole('button', { name: String(today.getDate()), exact: true }).click();
        await calendar.getByRole('button', { name: '1', exact: true }).click();
        await calendar.getByRole('button', { name: 'Apply' }).click();
        await expect(calendar).toHaveCount(0);
        const span =
            today.getDate() === 1
                ? usageDate(today)
                : `${usageDate(firstOfMonth)} to ${usageDate(today)}`;
        await expect(usage.getByText(`${span} · Costs are API`)).toBeVisible();
        await expect(usage.getByRole('button', { name: 'Custom', exact: true })).toHaveAttribute(
            'aria-pressed',
            'true',
        );
    } finally {
        await running.app.close();
        await rm(testDirectory, { recursive: true, force: true });
    }
});

async function expectNoScrollFade(scroller: Locator): Promise<void> {
    await expect(scroller).not.toHaveAttribute('data-scroll-fade-start');
    await expect(scroller).not.toHaveAttribute('data-scroll-fade-end');
}

/**
 * A classic scrollbar takes layout space below the content; a macOS overlay scrollbar, hidden at rest, takes none.
 */
async function expectVisibleRail(scroller: Locator): Promise<void> {
    await expect
        .poll(() =>
            scroller.evaluate(
                (element) => (element as HTMLElement).offsetHeight - element.clientHeight,
            ),
        )
        .toBeGreaterThan(0);
}

/**
 * Issue #1958: macOS overlay scrollbars stay hidden at rest, so a narrow pane cut off the right of the Models table and
 * the older weeks of the Activity chart with no sign that more was there. Each sideways scroller now fades the edge
 * that hides content, and only that edge, and keeps a scrollbar rail visible at rest.
 */
test('Usage fades the hidden edge of its tables and Activity chart in a narrow pane', async () => {
    const testDirectory = await mkdtemp(join(tmpdir(), 'caxri-usage-e2e-'));
    const root = join(testDirectory, 'project');
    const userDataDirectory = join(testDirectory, 'user-data');
    await mkdir(root, { recursive: true });
    await writeOutsideCodexRollout(userDataDirectory);
    const running = await launchCaxri({ userDataDir: userDataDirectory, testRootPath: root });
    try {
        await createProjectSession(running.page, 'shell');
        await runOpenUsage(running.page);
        const usage = running.page.locator(`${VISIBLE_SESSION} [data-usage-page]`);
        await usage.getByRole('button', { name: 'Show This Mac', exact: true }).click();
        await expect(usage.getByText('Outside Caxri', { exact: true }).first()).toBeVisible();

        const models = usage
            .getByRole('region', { name: 'Models', exact: true })
            .locator('[data-horizontal-scroll]');
        const activity = usage.locator('[data-horizontal-scroll][role="img"]');
        await expect(models.locator('table')).toBeVisible();

        // Wide: nothing overflows, so neither edge is cued.
        await expectNoScrollFade(models);
        await expectNoScrollFade(activity);

        // The issue's ~425px editor group, narrower than the window's minimum width allows the whole pane to be.
        await usage.evaluate((element) => {
            (element as HTMLElement).style.width = '425px';
        });
        // The table starts at its first column, so its right edge hides the figures.
        await expect(models).toHaveAttribute('data-scroll-fade-end', 'true');
        await expect(models).not.toHaveAttribute('data-scroll-fade-start');
        // The chart stays pinned to the newest weeks, so its left edge hides the older ones.
        await expect(activity).toHaveAttribute('data-scroll-fade-start', 'true');
        await expect(activity).not.toHaveAttribute('data-scroll-fade-end');
        // The rail is a classic scrollbar that takes layout space, so it shows at rest even where macOS would use a
        // hidden overlay scrollbar.
        await expectVisibleRail(models);
        await expectVisibleRail(activity);

        // Scrolled to its end, the table's cue moves to the edge that now hides content.
        await models.evaluate((element) => {
            element.scrollLeft = element.scrollWidth;
        });
        await expect(models).toHaveAttribute('data-scroll-fade-start', 'true');
        await expect(models).not.toHaveAttribute('data-scroll-fade-end');

        await usage.evaluate((element) => {
            (element as HTMLElement).style.width = '';
        });
        await expect(models).not.toHaveAttribute('data-scroll-fade-start');
        await expect(activity).not.toHaveAttribute('data-scroll-fade-start');
    } finally {
        await running.app.close();
        await rm(testDirectory, { recursive: true, force: true });
    }
});

/**
 * A content-free Codex rollout carrying one loop, a skill read, a >16 KiB tool output, and a compaction break.
 */
async function writeRichCodexSessionRollout(
    userDataDirectory: string,
    options: { cwd: string; threadId: string },
): Promise<void> {
    const created = new Date(
        Number.parseInt(options.threadId.replaceAll('-', '').slice(0, 12), 16),
    );
    const pad = (value: number) => String(value).padStart(2, '0');
    const dayDirectory = join(
        userDataDirectory,
        'e2e-agents',
        'codex',
        'sessions',
        String(created.getFullYear()),
        pad(created.getMonth() + 1),
        pad(created.getDate()),
    );
    await mkdir(dayDirectory, { recursive: true });
    const clock = `${created.getFullYear()}-${pad(created.getMonth() + 1)}-${pad(created.getDate())}T${pad(created.getHours())}-${pad(created.getMinutes())}-${pad(created.getSeconds())}`;
    const baseMs = Date.now() - 30_000;
    const at = (offsetMs: number) => new Date(baseMs + offsetMs).toISOString();
    const records = [
        {
            timestamp: at(0),
            type: 'session_meta',
            payload: { id: options.threadId, cwd: options.cwd },
        },
        { timestamp: at(100), type: 'turn_context', payload: { model: 'gpt-5' } },
        { timestamp: at(200), type: 'event_msg', payload: { type: 'task_started' } },
        {
            timestamp: at(500),
            type: 'response_item',
            payload: {
                type: 'function_call',
                call_id: 'call-skill-read',
                namespace: 'functions',
                name: 'read_file',
                arguments: JSON.stringify({ path: '/repo/.agents/skills/unit-testing/SKILL.md' }),
            },
        },
        {
            timestamp: at(1_000),
            type: 'response_item',
            payload: {
                type: 'function_call_output',
                call_id: 'call-skill-read',
                output: 'a'.repeat(18_000),
            },
        },
        {
            timestamp: at(2_000),
            type: 'event_msg',
            payload: {
                type: 'token_count',
                info: {
                    total_token_usage: {
                        input_tokens: 12_000,
                        cached_input_tokens: 8_000,
                        output_tokens: 400,
                    },
                    last_token_usage: {
                        input_tokens: 12_000,
                        cached_input_tokens: 8_000,
                        output_tokens: 400,
                    },
                },
            },
        },
        { timestamp: at(3_000), type: 'compacted', payload: {} },
        {
            timestamp: at(4_000),
            type: 'event_msg',
            payload: {
                type: 'token_count',
                info: {
                    total_token_usage: {
                        input_tokens: 32_000,
                        cached_input_tokens: 9_000,
                        output_tokens: 500,
                    },
                    last_token_usage: {
                        input_tokens: 20_000,
                        cached_input_tokens: 1_000,
                        output_tokens: 500,
                    },
                },
            },
        },
        { timestamp: at(5_000), type: 'event_msg', payload: { type: 'task_complete' } },
    ];
    await writeFile(
        join(dayDirectory, `rollout-${clock}-${options.threadId}.jsonl`),
        `${records.map((record) => JSON.stringify(record)).join('\n')}\n`,
    );
}

test('Opening a Session row launches the dedicated single-Session Usage page without global filters', async () => {
    const testDirectory = await mkdtemp(join(tmpdir(), 'caxri-session-usage-e2e-'));
    const root = join(testDirectory, 'project');
    const userDataDirectory = join(testDirectory, 'user-data');
    await mkdir(root, { recursive: true });
    await writeRichCodexSessionRollout(userDataDirectory, {
        cwd: root,
        threadId: CODEX_SESSION_THREAD_ID,
    });

    const launchOptions = { userDataDir: userDataDirectory, testRootPath: root };
    let running = await launchCaxri(launchOptions);
    try {
        const sessionId = await createProjectSession(running.page, 'shell');
        const bootstrap = await pageRequest<BootstrapState>(running.page, 'app.bootstrap');
        const session = bootstrap.sessions.find((entry) => entry.id === sessionId)!;
        const terminal = bootstrap.terminals.find((entry) => entry.sessionId === sessionId)!;
        await running.app.close();

        const database = new Database(join(userDataDirectory, 'caxri.db'));
        try {
            database
                .prepare(
                    'INSERT INTO agent_session_usage (provider, agent_session_id, session_id, project_id, terminal_id, cwd, bound_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
                )
                .run(
                    'codex',
                    CODEX_SESSION_THREAD_ID,
                    sessionId,
                    session.projectId,
                    terminal.id,
                    root,
                    Date.now() - 30_000,
                );
        } finally {
            database.close();
        }

        running = await launchCaxri(launchOptions);
        await runOpenUsage(running.page);
        const usage = running.page.locator(`${VISIBLE_SESSION} [data-usage-page]`);
        const openSessionButton = usage.getByRole('button', {
            name: /^Open Session Usage for /u,
        });
        await expect(openSessionButton).toBeVisible();
        await openSessionButton.click();

        const sessionUsage = running.page.locator(`${VISIBLE_SESSION} [data-session-usage-page]`);
        await expect(sessionUsage.getByText('Single-Session analysis')).toBeVisible();
        await expect(sessionUsage.getByRole('button', { name: 'Caxri', exact: true })).toHaveCount(
            0,
        );
        await expect(
            sessionUsage.getByRole('button', { name: 'This Mac', exact: true }),
        ).toHaveCount(0);
        await expect(sessionUsage.getByRole('button', { name: '7D', exact: true })).toHaveCount(0);

        await expect(
            sessionUsage.getByRole('heading', { name: 'Where the money went' }),
        ).toBeVisible();
        await expect(sessionUsage.getByRole('heading', { name: 'Models & speed' })).toBeVisible();
        await expect(
            sessionUsage.getByRole('heading', { name: 'Context cache & breaks' }),
        ).toBeVisible();
        await expect(sessionUsage.getByText('Compaction').first()).toBeVisible();
        await expect(
            sessionUsage.getByRole('heading', { name: 'Execution & loops' }),
        ).toBeVisible();
        await expect(sessionUsage.getByRole('heading', { name: 'Tools & skills' })).toBeVisible();
        await expect(sessionUsage.getByText('unit-testing').first()).toBeVisible();
        await expect(sessionUsage.getByText('>16 KiB: 1')).toBeVisible();

        await sessionUsage.getByRole('button', { name: 'All Usage', exact: true }).click();
        await expect(usage.getByRole('heading', { name: 'Usage' })).toBeVisible();
    } finally {
        await running.app.close();
        await rm(testDirectory, { recursive: true, force: true });
    }
});

test('Accounts & Usage Rail view switches between Accounts and embedded Usage without requiring a Project', async () => {
    const testDirectory = await mkdtemp(join(tmpdir(), 'caxri-accounts-rail-e2e-'));
    const root = join(testDirectory, 'project');
    const userDataDirectory = join(testDirectory, 'user-data');
    await mkdir(root, { recursive: true });
    await writeOutsideCodexRollout(userDataDirectory);
    const running = await launchCaxri({ userDataDir: userDataDirectory, testRootPath: root });
    try {
        // Accessible from the left Navigation Rail even before any Project or Session exists.
        await running.page.locator('[data-navigation-rail-item="accounts"]').click();
        const accountsView = running.page.locator('[data-navigation-view="accounts"]');
        await expect(accountsView.getByRole('heading', { name: 'Accounts & Usage' })).toBeVisible();
        // Blocked discovery moves every CLI with no observed limits to the compact "Not installed" card.
        const notInstalled = accountsView.locator('[data-accounts-not-installed]');
        await expect(notInstalled).toBeVisible();
        await expect(notInstalled.getByText('Claude', { exact: true })).toBeVisible();

        // Embedded Usage sub-view omits the duplicate "Usage" h1 and still renders outside-Caxri rollouts.
        await accountsView.getByRole('button', { name: 'Usage', exact: true }).click();
        const embeddedUsage = accountsView.locator('[data-usage-page]');
        await expect(
            embeddedUsage.getByRole('heading', { name: 'Usage', exact: true }),
        ).toHaveCount(0);
        await embeddedUsage.getByRole('button', { name: 'Show This Mac', exact: true }).click();
        await expect(
            embeddedUsage.getByText('Outside Caxri', { exact: true }).first(),
        ).toBeVisible();

        // Switching back to Accounts keeps the view mounted and Cmd+W returns cleanly to Chat.
        await accountsView.getByRole('button', { name: 'Accounts', exact: true }).click();
        await expect(accountsView.locator('[data-accounts-overview]')).toBeVisible();
        await running.page.keyboard.press('Meta+w');
        await expect(accountsView).toHaveCount(0);

        // Ctrl+Alt+3 reopens Accounts & Usage directly.
        await running.page.keyboard.press('Control+Alt+3');
        await expect(accountsView).toBeVisible();
    } finally {
        await running.app.close();
        await rm(testDirectory, { recursive: true, force: true });
    }
});
