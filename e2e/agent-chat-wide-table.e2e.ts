import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Locator } from '@playwright/test';

import { fakeCodexChatAgentMode, openAgentChat } from './support/agent-chat-fixture.ts';
import { expect, test } from './support/fixtures.ts';
import {
    closeAppQuietly,
    createProjectSession,
    launchCaxri,
    VISIBLE_SESSION,
} from './support/helpers.ts';

function tableMarkdown(headers: readonly string[], rows: ReadonlyArray<readonly string[]>): string {
    const headerRow = `| ${headers.join(' | ')} |`;
    const dividerRow = `| ${headers.map(() => '---').join(' | ')} |`;
    const bodyRows = rows.map((row) => `| ${row.join(' | ')} |`);
    return [headerRow, dividerRow, ...bodyRows].join('\n');
}

const NARROW_TABLE = tableMarkdown(
    ['STANDALONE_NARROW_KEY', 'Value'],
    [
        ['timeout', '30s'],
        ['retries', '2'],
    ],
);

const MEDIUM_TABLE = tableMarkdown(
    [
        'MEDIUM_SVC',
        'Owner Team',
        'Region Code',
        'Runtime Tier',
        'Health Status',
        'Latency P95',
        'Release Channel',
    ],
    [
        [
            'gateway-api-edge',
            'platform-edge-team',
            'us-west-2',
            'standard-compute-v2',
            'healthy-serving',
            '42ms',
            'stable-2026-04',
        ],
        [
            'worker-sync-core',
            'core-pipeline-team',
            'eu-central-1',
            'batch-compute-v3',
            'healthy-serving',
            '88ms',
            'stable-2026-04',
        ],
    ],
);

const EXTRA_WIDE_HEADERS = [
    'WIDE_ID',
    ...Array.from(
        { length: 13 },
        (_, index) => `Column_${String(index + 1).padStart(2, '0')}_Label`,
    ),
];

const EXTRA_WIDE_TABLE = tableMarkdown(EXTRA_WIDE_HEADERS, [
    [
        'row-01',
        ...Array.from(
            { length: 13 },
            (_, index) => `payload_segment_${String(index + 1).padStart(2, '0')}_value`,
        ),
    ],
    [
        'row-02',
        ...Array.from(
            { length: 13 },
            (_, index) => `metric_snapshot_${String(index + 1).padStart(2, '0')}_value`,
        ),
    ],
]);

const QUOTE_TABLE = tableMarkdown(
    [
        'QUOTE_SVC',
        'Owner Team',
        'Region Code',
        'Runtime Tier',
        'Health State',
        'Latency P95',
        'Notes Summary',
        'Revision ID',
        'Cluster Name',
    ],
    [
        [
            'quoted-api-svc',
            'platform-team',
            'us-east-1',
            'tier-one-std',
            'stable-ok',
            '19ms',
            'stays-strictly-inside-quote',
            'rev-104-final',
            'prod-east-cluster-01',
        ],
    ],
)
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');

const LIST_NARROW_TABLE = tableMarkdown(['LIST_NARROW_KEY', 'Setting'], [['cache', 'enabled']])
    .split('\n')
    .map((line) => `  ${line}`)
    .join('\n');

const LIST_WIDE_TABLE = tableMarkdown(
    [
        'LIST_WIDE_SVC',
        'Environment',
        'Cluster Zone',
        'Build Target',
        'Release Tag',
        'Current State',
        'Owner Group',
    ],
    [
        [
            'scheduler-engine',
            'production-core',
            'zone-alpha-1',
            'linux-arm64-gnu',
            'release-2026-04-01',
            'active-serving',
            'platform-runtime',
        ],
    ],
)
    .split('\n')
    .map((line) => `  ${line}`)
    .join('\n');

const FOLD_COMMENTARY_TABLE = tableMarkdown(
    [
        'FOLD_WIDE_SVC',
        'Component Name',
        'Check Suite',
        'Duration Ms',
        'Status Code',
        'Artifact Key',
        'Owner Team',
    ],
    [
        [
            'indexer-worker',
            'query-engine-v2',
            'integration-full-set',
            '12450ms',
            'completed-ok',
            'bundle-check-01',
            'search-platform',
        ],
    ],
);

const SCRIPT = {
    turns: [
        {
            prompt: 'Show sample wide tables',
            durationMs: 12_000,
            steps: [
                {
                    kind: 'command',
                    command: 'echo inspecting-tables',
                    output: 'ready',
                    durationMs: 900,
                },
                {
                    kind: 'message',
                    text: ['Intermediate check output:', '', FOLD_COMMENTARY_TABLE].join('\n'),
                },
                {
                    kind: 'command',
                    command: 'echo summarizing-results',
                    output: 'done',
                    durationMs: 800,
                },
                {
                    kind: 'message',
                    text: [
                        'PROSE_ANCHOR_LINE summarizes the table layout checks across all variants.',
                        '',
                        NARROW_TABLE,
                        '',
                        MEDIUM_TABLE,
                        '',
                        EXTRA_WIDE_TABLE,
                        '',
                        QUOTE_TABLE,
                        '',
                        '- List item intro line:',
                        '',
                        LIST_NARROW_TABLE,
                        '',
                        LIST_WIDE_TABLE,
                        '',
                        'Closing paragraph keeps this turn reply multi-line so the work fold starts closed.',
                    ].join('\n'),
                },
            ],
        },
        {
            prompt: 'Second prompt for message rail',
            steps: [
                {
                    kind: 'message',
                    text: 'Acknowledged second message so the message rail stays visible.',
                },
            ],
        },
    ],
};

async function rectOf(locator: Locator) {
    const bounds = await locator.boundingBox();
    if (!bounds) throw new Error('Expected element bounding box');
    return {
        left: bounds.x,
        right: bounds.x + bounds.width,
        top: bounds.y,
        bottom: bounds.y + bounds.height,
        width: bounds.width,
        height: bounds.height,
        centerX: bounds.x + bounds.width / 2,
    };
}

function tableFrame(chat: Locator, marker: string) {
    return chat
        .locator('table', { hasText: marker })
        .locator('xpath=ancestor::div[contains(@class,"group/table")][1]');
}

function tableScroller(frame: Locator) {
    return frame.locator('[data-horizontal-scroll]');
}

test('Wide Markdown tables break out symmetrically into side gutters while keeping narrow, quoted, and narrow-window tables contained', async () => {
    const created = await mkdtemp(join(tmpdir(), 'caxri-agent-chat-wide-table-'));
    const directory = await realpath(created);
    const userData = join(directory, 'user-data');
    const root = join(directory, 'project');
    const scriptPath = join(directory, 'script.json');
    await Promise.all([
        mkdir(root, { recursive: true }),
        writeFile(scriptPath, JSON.stringify(SCRIPT)),
    ]);
    const agentMode = await fakeCodexChatAgentMode(directory, userData, { scriptPath });
    const running = await launchCaxri({ agentMode, userDataDir: userData, testRootPath: root });
    try {
        const { page } = running;
        await createProjectSession(page, 'shell');
        await openAgentChat(page, 'Codex Chat');
        const setWindowWidth = (width: number) =>
            running.app.evaluate(({ BrowserWindow }, nextWidth) => {
                const window = BrowserWindow.getAllWindows()[0];
                window.setBounds({ ...window.getBounds(), width: nextWidth, height: 1000 });
            }, width);
        await setWindowWidth(1750);

        const chat = page.locator(VISIBLE_SESSION);
        const composer = chat.getByRole('textbox', { name: 'Message' });
        await composer.fill('Show sample wide tables');
        await composer.press('Enter');
        await expect(chat.getByText(/PROSE_ANCHOR_LINE/u)).toBeVisible({ timeout: 30_000 });

        await composer.fill('Second prompt for message rail');
        await composer.press('Enter');
        await expect(chat.getByText(/Acknowledged second message/u)).toBeVisible({
            timeout: 30_000,
        });

        const log = chat.getByRole('log');
        const rail = chat.getByRole('navigation', { name: 'Messages' });
        const ticks = rail.locator('[data-agent-chat-rail-ticks] > div > span');
        await expect(ticks).toHaveCount(2);

        const prose = chat.locator('p', { hasText: 'PROSE_ANCHOR_LINE' });
        await prose.scrollIntoViewIfNeeded();
        const logRect = await rectOf(log);
        const proseRect = await rectOf(prose);
        const ticksRect = await rectOf(ticks.nth(0));
        const viewportMidline = logRect.left + logRect.width / 2;

        // Narrow 2-column table stays flush with prose left and has no sideways overflow or edge fade.
        const narrowFrame = tableFrame(chat, 'STANDALONE_NARROW_KEY');
        await narrowFrame.scrollIntoViewIfNeeded();
        const narrowRect = await rectOf(narrowFrame);
        expect(Math.abs(narrowRect.left - proseRect.left)).toBeLessThanOrEqual(2);
        expect(narrowRect.width).toBeLessThan(proseRect.width);
        const narrowMetrics = await tableScroller(narrowFrame).evaluate((element) => ({
            scrollWidth: element.scrollWidth,
            clientWidth: element.clientWidth,
            hasEndFade: Object.hasOwn(element.dataset, 'scrollFadeEnd'),
        }));
        expect(narrowMetrics.scrollWidth).toBeLessThanOrEqual(narrowMetrics.clientWidth);
        expect(narrowMetrics.hasEndFade).toBe(false);

        // Medium-wide 6-column table breaks out symmetrically past both prose edges without scrolling.
        const mediumFrame = tableFrame(chat, 'MEDIUM_SVC');
        await mediumFrame.scrollIntoViewIfNeeded();
        const mediumRect = await rectOf(mediumFrame);
        expect(mediumRect.left).toBeLessThan(proseRect.left - 20);
        expect(mediumRect.right).toBeGreaterThan(proseRect.right + 20);
        expect(Math.abs(mediumRect.centerX - viewportMidline)).toBeLessThanOrEqual(4);
        const mediumMetrics = await tableScroller(mediumFrame).evaluate((element) => ({
            scrollWidth: element.scrollWidth,
            clientWidth: element.clientWidth,
        }));
        expect(mediumMetrics.scrollWidth).toBeLessThanOrEqual(mediumMetrics.clientWidth);

        // Extra-wide 14-column table clears the message rail, scrolls sideways with ScrollFade cues, and keeps its
        // hover pill inside the viewport.
        const extraWideFrame = tableFrame(chat, 'WIDE_ID');
        await extraWideFrame.scrollIntoViewIfNeeded();
        const extraWideRect = await rectOf(extraWideFrame);
        expect(extraWideRect.left).toBeLessThan(proseRect.left - 20);
        expect(extraWideRect.right).toBeGreaterThan(proseRect.right + 20);
        expect(extraWideRect.right).toBeLessThanOrEqual(ticksRect.left + 1);
        const extraWideScroller = tableScroller(extraWideFrame);
        await expect
            .poll(() =>
                extraWideScroller.evaluate((element) => ({
                    overflows: element.scrollWidth > element.clientWidth,
                    fadeEnd: Object.hasOwn(element.dataset, 'scrollFadeEnd'),
                })),
            )
            .toEqual({ overflows: true, fadeEnd: true });
        await expect(extraWideFrame.locator('[data-scroll-fade="end"]')).toBeVisible();
        await extraWideScroller.evaluate((element) => {
            element.scrollLeft = element.scrollWidth;
        });
        await expect(extraWideFrame.locator('[data-scroll-fade="start"]')).toBeVisible();
        // Scroll the extra-wide table into the vertical center beside the message rail so its top-right pill sits
        // directly left of the rail's hover hit zone, then verify clicking View full screen opens the dialog without
        // opening the rail list.
        await extraWideFrame.evaluate((element) => {
            element.scrollIntoView({ block: 'center' });
        });
        await extraWideFrame.hover();
        const pill = extraWideFrame.getByRole('button', { name: 'View full screen' });
        await expect(pill).toBeVisible();
        const pillRect = await rectOf(pill);
        expect(pillRect.left).toBeGreaterThanOrEqual(logRect.left);
        expect(pillRect.right).toBeLessThanOrEqual(logRect.right);
        await pill.click();
        await expect(page.getByRole('dialog')).toBeVisible();
        await expect(chat.locator('[data-agent-chat-rail-list]')).toHaveAttribute(
            'data-state',
            'closed',
        );
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toHaveCount(0);

        // Blockquote table never opts in to breakout and stays within the prose column.
        const quoteTable = chat.locator('table', { hasText: 'QUOTE_SVC' });
        await quoteTable.scrollIntoViewIfNeeded();
        const quoteHasBreakout = await quoteTable.evaluate(
            (element) => element.closest('[data-markdown-table-breakout]') !== null,
        );
        expect(quoteHasBreakout).toBe(false);
        const quoteFrameRect = await rectOf(tableFrame(chat, 'QUOTE_SVC'));
        expect(quoteFrameRect.left).toBeGreaterThanOrEqual(proseRect.left - 1);
        expect(quoteFrameRect.right).toBeLessThanOrEqual(proseRect.right + 1);

        // List-item narrow table stays indented with its item text; wide list-item table breaks out symmetrically.
        const listNarrowFrame = tableFrame(chat, 'LIST_NARROW_KEY');
        await listNarrowFrame.scrollIntoViewIfNeeded();
        const listNarrowRect = await rectOf(listNarrowFrame);
        expect(listNarrowRect.left).toBeGreaterThan(proseRect.left + 12);

        const listWideFrame = tableFrame(chat, 'LIST_WIDE_SVC');
        await listWideFrame.scrollIntoViewIfNeeded();
        const listWideRect = await rectOf(listWideFrame);
        expect(listWideRect.left).toBeLessThan(proseRect.left - 20);
        expect(listWideRect.right).toBeGreaterThan(proseRect.right + 20);
        expect(Math.abs(listWideRect.centerX - viewportMidline)).toBeLessThanOrEqual(4);

        // Expanding the folded turn reveals its commentary wide table without DisclosureMotion clipping it.
        const turnToggle = chat.getByRole('button', { name: /^Worked for /u }).first();
        await turnToggle.scrollIntoViewIfNeeded();
        if ((await turnToggle.getAttribute('aria-expanded')) !== 'true') {
            await turnToggle.click();
        }
        const foldWideFrame = tableFrame(chat, 'FOLD_WIDE_SVC');
        await expect(foldWideFrame).toBeVisible();
        await foldWideFrame.scrollIntoViewIfNeeded();
        const foldWideRect = await rectOf(foldWideFrame);
        const disclosureRect = await rectOf(
            foldWideFrame.locator('xpath=ancestor::div[@data-disclosure="agent-chat-turn"][1]'),
        );
        expect(foldWideRect.left).toBeLessThan(proseRect.left - 20);
        expect(foldWideRect.right).toBeGreaterThan(proseRect.right + 20);
        expect(disclosureRect.left).toBeLessThanOrEqual(foldWideRect.left + 1);
        expect(disclosureRect.right).toBeGreaterThanOrEqual(foldWideRect.right - 1);

        // Log viewport never overflows horizontally at wide width.
        expect(await log.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
            true,
        );

        // Narrow window clamps every breakout table inside the log and clears the message rail ticks.
        await setWindowWidth(860);
        await expect
            .poll(async () => {
                const narrowLogRect = await rectOf(log);
                const narrowTicksRect = await rectOf(ticks.nth(0));
                const frames = await chat.locator('[data-markdown-table-breakout]').all();
                const rects = await Promise.all(frames.map((frame) => rectOf(frame)));
                for (const rect of rects) {
                    if (rect.left < narrowLogRect.left - 1) return 'left-overflow';
                    if (rect.right > narrowTicksRect.left + 1) return 'rail-overlap';
                }
                const logOk = await log.evaluate(
                    (element) => element.scrollWidth <= element.clientWidth,
                );
                return logOk ? 'ok' : 'log-overflow';
            })
            .toBe('ok');
    } finally {
        await closeAppQuietly(running.app);
        await rm(directory, { recursive: true, force: true });
    }
});
