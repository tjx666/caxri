import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import Database from 'better-sqlite3';

import { expect, test } from './support/fixtures.ts';
import { launchCaxri, waitForRuntimeReady } from './support/helpers.ts';

const projectRoot = resolve(import.meta.dirname, '..');
/**
 * Reads `BASELINE_SCHEMA_VERSION` through the app manifest's `CaxriSchemaBaseline`, which `migration-manifest.test.ts`
 * pins to it: the manifest module imports SQL through `?raw`, which Playwright cannot load, and a hand-written copy
 * went stale on a baseline bump, so the seeded database was rebuilt empty.
 */
async function baselineSchemaVersion(): Promise<number> {
    const manifest = JSON.parse(await readFile(join(projectRoot, 'package.json'), 'utf8')) as {
        build: { mac: { extendInfo: { CaxriSchemaBaseline: number } } };
    };
    return manifest.build.mac.extendInfo.CaxriSchemaBaseline;
}

async function seedProjects(databasePath: string, roots: string[]): Promise<void> {
    const database = new Database(databasePath);
    const baseline = await readFile(
        join(projectRoot, 'apps/server/src/domains/db/migrations/0000_baseline.sql'),
        'utf8',
    );
    database.exec(baseline.replaceAll('--> statement-breakpoint', ''));
    /**
     * Keep the drag fixture recent so the default idle-collapse policy cannot hide its Session after 500ms.
     */
    const fixtureCreatedAt = Date.now();
    const insert = database.prepare(
        `INSERT INTO projects
         (id, root_path, title, order_index, created_at, last_visited_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
    );
    roots.forEach((root, orderIndex) => {
        const title = root.split('/').at(-1)!;
        insert.run(
            `project-${orderIndex}`,
            root,
            title,
            orderIndex,
            fixtureCreatedAt,
            fixtureCreatedAt,
        );
    });
    database
        .prepare(
            `INSERT INTO sessions
             (id, project_id, created_at, last_visited_at, session_activity_at, session_activity_reason, title)
             VALUES (?, ?, ?, ?, ?, 'created', ?)`,
        )
        .run(
            'session-0',
            'project-0',
            fixtureCreatedAt,
            fixtureCreatedAt,
            fixtureCreatedAt,
            'Alpha Session',
        );
    database.pragma(`user_version = ${await baselineSchemaVersion()}`);
    database.close();
}

test('Project drag ordering shows feedback and persists across reload', async () => {
    const testDirectory = await mkdtemp(join(tmpdir(), 'caxri-project-order-e2e-'));
    const userData = join(testDirectory, 'user-data');
    const roots = ['alpha', 'beta', 'gamma'].map((name) => join(testDirectory, name));
    await Promise.all([mkdir(userData), ...roots.map((root) => mkdir(root))]);
    await seedProjects(join(userData, 'caxri.db'), roots);

    const running = await launchCaxri({ userDataDir: userData, testRootPath: roots[0] });
    const projectTitles = () => running.page.locator('.project-select strong').allTextContents();
    try {
        await expect.poll(projectTitles).toEqual(['alpha', 'beta', 'gamma']);
        // Session rows hydrate after Project headings; the drag target must exist before dispatching events.
        await expect(
            running.page.locator(
                '.project-group[data-project-id="project-0"] [data-session-id="session-0"]',
            ),
        ).toBeVisible();

        await running.page.evaluate(() => {
            const source = document.querySelector<HTMLElement>(
                '.project-heading[data-project-id="project-2"]',
            );
            const target = document.querySelector<HTMLElement>(
                '.project-group[data-project-id="project-0"]',
            );
            const targetHeading = target?.querySelector<HTMLElement>('.project-heading');
            if (!source || !target || !targetHeading)
                throw new Error('Project drag fixtures not found');
            const transfer = new DataTransfer();
            // Assigning onto `globalThis` is the deliberate bridge that lets the later
            // `page.evaluate` calls in this test recover the same DataTransfer instance.
            Object.defineProperty(globalThis, 'projectDragTransfer', {
                configurable: true,
                value: transfer,
                writable: true,
            });
            source.dispatchEvent(
                new DragEvent('dragstart', {
                    bubbles: true,
                    cancelable: true,
                    dataTransfer: transfer,
                }),
            );
            const session = target.querySelector<HTMLElement>('[data-session-id="session-0"]');
            if (!session) throw new Error('Project Session drag fixture not found');
            const bounds = session.getBoundingClientRect();
            session.dispatchEvent(
                new DragEvent('dragover', {
                    bubbles: true,
                    cancelable: true,
                    clientY: bounds.top + bounds.height / 2,
                    dataTransfer: transfer,
                }),
            );
        });

        await expect(running.page.locator('.project-drop-marker')).toHaveCount(0);

        await running.page.evaluate(() => {
            const targetHeading = document.querySelector<HTMLElement>(
                '.project-heading[data-project-id="project-0"]',
            );
            const transfer = (globalThis as unknown as { projectDragTransfer?: DataTransfer })
                .projectDragTransfer;
            if (!targetHeading || !transfer) throw new Error('Project drag target not found');
            const bounds = targetHeading.getBoundingClientRect();
            targetHeading.dispatchEvent(
                new DragEvent('dragover', {
                    bubbles: true,
                    cancelable: true,
                    clientY: bounds.top + 1,
                    dataTransfer: transfer,
                }),
            );
        });

        await expect(
            running.page.locator(
                '.project-group[data-project-id="project-0"] .project-drop-marker',
            ),
        ).toHaveAttribute('data-drop-edge', 'before');
        await expect(running.page.locator('.project-group[data-project-id="project-2"]')).toHaveCSS(
            'opacity',
            '0.4',
        );

        await running.page.evaluate(() => {
            const session = document.querySelector<HTMLElement>('[data-session-id="session-0"]');
            const transfer = (globalThis as unknown as { projectDragTransfer?: DataTransfer })
                .projectDragTransfer;
            if (!session || !transfer) throw new Error('Project Session drag fixture not found');
            const bounds = session.getBoundingClientRect();
            session.dispatchEvent(
                new DragEvent('dragover', {
                    bubbles: true,
                    cancelable: true,
                    clientY: bounds.top + bounds.height / 2,
                    dataTransfer: transfer,
                }),
            );
        });

        await expect(running.page.locator('.project-drop-marker')).toHaveCount(0);

        await running.page.evaluate(() => {
            const targetHeading = document.querySelector<HTMLElement>(
                '.project-heading[data-project-id="project-0"]',
            );
            const transfer = (globalThis as unknown as { projectDragTransfer?: DataTransfer })
                .projectDragTransfer;
            if (!targetHeading || !transfer) throw new Error('Project drop fixtures not found');
            const bounds = targetHeading.getBoundingClientRect();
            targetHeading.dispatchEvent(
                new DragEvent('dragover', {
                    bubbles: true,
                    cancelable: true,
                    clientY: bounds.top + 1,
                    dataTransfer: transfer,
                }),
            );
            targetHeading.dispatchEvent(
                new DragEvent('drop', {
                    bubbles: true,
                    cancelable: true,
                    clientY: bounds.top + 1,
                    dataTransfer: transfer,
                }),
            );
        });

        await expect.poll(projectTitles).toEqual(['gamma', 'alpha', 'beta']);
        await running.page.reload();
        await waitForRuntimeReady(running.page);
        await expect.poll(projectTitles).toEqual(['gamma', 'alpha', 'beta']);

        const gamma = running.page
            .locator('.project-group[data-project-id="project-2"]')
            .locator('.project-select');
        await gamma.focus();
        await gamma.press('Alt+ArrowDown');
        await expect.poll(projectTitles).toEqual(['alpha', 'gamma', 'beta']);
        await expect(running.page.locator('.project-order-announcement')).toContainText(
            'Moved gamma to position 2 of 3',
        );
    } finally {
        try {
            await running.app.close();
        } catch {
            // Ignore close failures; the assertions above already produced the test result.
        }
        await rm(testDirectory, { recursive: true, force: true });
    }
});

test('sidebar resize near the seam and Project heading trailing edge do not start a Project drag', async () => {
    const testDirectory = await mkdtemp(join(tmpdir(), 'caxri-project-order-resize-e2e-'));
    const userData = join(testDirectory, 'user-data');
    const roots = ['alpha', 'beta', 'gamma'].map((name) => join(testDirectory, name));
    await Promise.all([mkdir(userData), ...roots.map((root) => mkdir(root))]);
    await seedProjects(join(userData, 'caxri.db'), roots);

    const running = await launchCaxri({ userDataDir: userData, testRootPath: roots[0] });
    const projectTitles = () => running.page.locator('.project-select strong').allTextContents();
    try {
        await expect.poll(projectTitles).toEqual(['alpha', 'beta', 'gamma']);
        const sidebar = running.page.locator('.session-primary-sidebar');
        const divider = running.page.getByRole('separator', { name: 'Resize Primary Side Bar' });
        const betaHeading = running.page.locator('.project-heading[data-project-id="project-1"]');
        const gammaHeading = running.page.locator('.project-heading[data-project-id="project-2"]');
        await expect(betaHeading).toBeVisible();
        await expect(gammaHeading).toBeVisible();
        await expect(betaHeading).not.toHaveCSS('cursor', 'grab');

        const dividerBox = await divider.boundingBox();
        const sidebarBox = await sidebar.boundingBox();
        const betaBox = await betaHeading.boundingBox();
        const gammaBox = await gammaHeading.boundingBox();
        if (!dividerBox || !sidebarBox || !betaBox || !gammaBox)
            throw new Error('Sidebar resize fixtures are not measurable');
        expect(dividerBox.width).toBeCloseTo(12, 0);

        // Press inside the former 5px dead zone left of the 6px seam and drag right to resize.
        const seamX = sidebarBox.x + sidebarBox.width;
        const resizeStartY = betaBox.y + betaBox.height / 2;
        await running.page.mouse.move(seamX - 5, resizeStartY);
        await running.page.mouse.down();
        await running.page.mouse.move(seamX + 60, resizeStartY, { steps: 6 });
        await running.page.mouse.up();
        await expect
            .poll(async () => (await sidebar.boundingBox())?.width ?? 0)
            .toBeGreaterThan(sidebarBox.width + 40);
        await expect(running.page.locator('.project-group[data-project-id="project-1"]')).toHaveCSS(
            'opacity',
            '1',
        );
        await expect(running.page.locator('.project-drop-marker')).toHaveCount(0);
        expect(await projectTitles()).toEqual(['alpha', 'beta', 'gamma']);

        // Press in the trailing hover-action band of Gamma and drag toward the Workbench and Alpha.
        const updatedSidebarBox = await sidebar.boundingBox();
        const updatedGammaBox = await gammaHeading.boundingBox();
        const alphaBox = await running.page
            .locator('.project-heading[data-project-id="project-0"]')
            .boundingBox();
        if (!updatedSidebarBox || !updatedGammaBox || !alphaBox)
            throw new Error('Updated sidebar geometry is not measurable');
        const guardX = updatedGammaBox.x + updatedGammaBox.width - 10;
        // Aim at the top 4px sliver above the hover action buttons so the press hits the heading itself.
        const guardY = updatedGammaBox.y + 2;
        await running.page.mouse.move(guardX, guardY);
        await running.page.mouse.down();
        await running.page.mouse.move(updatedSidebarBox.x + updatedSidebarBox.width + 120, guardY, {
            steps: 6,
        });
        await running.page.mouse.move(alphaBox.x + 40, alphaBox.y + 4, { steps: 6 });
        await expect(running.page.locator('.project-group[data-project-id="project-2"]')).toHaveCSS(
            'opacity',
            '1',
        );
        await expect(running.page.locator('.project-drop-marker')).toHaveCount(0);
        await running.page.mouse.up();
        expect(await projectTitles()).toEqual(['alpha', 'beta', 'gamma']);
    } finally {
        try {
            await running.app.close();
        } catch {
            // Ignore close failures; the assertions above already produced the test result.
        }
        await rm(testDirectory, { recursive: true, force: true });
    }
});

test('rapid keyboard Project moves preserve every intended step', async () => {
    const testDirectory = await mkdtemp(join(tmpdir(), 'caxri-project-order-keys-e2e-'));
    const userData = join(testDirectory, 'user-data');
    const roots = ['alpha', 'beta', 'gamma'].map((name) => join(testDirectory, name));
    await Promise.all([mkdir(userData), ...roots.map((root) => mkdir(root))]);
    await seedProjects(join(userData, 'caxri.db'), roots);

    const running = await launchCaxri({ userDataDir: userData, testRootPath: roots[0] });
    const projectTitles = () => running.page.locator('.project-select strong').allTextContents();
    try {
        await expect.poll(projectTitles).toEqual(['alpha', 'beta', 'gamma']);
        await running.page
            .locator('.project-group[data-project-id="project-0"] .project-select')
            .evaluate((element) => {
                const options = { altKey: true, bubbles: true, key: 'ArrowDown' };
                element.dispatchEvent(new KeyboardEvent('keydown', options));
                element.dispatchEvent(new KeyboardEvent('keydown', options));
            });

        await expect.poll(projectTitles).toEqual(['beta', 'gamma', 'alpha']);
        await expect(running.page.locator('.project-order-announcement')).toContainText(
            'Moved alpha to position 3 of 3',
        );
    } finally {
        try {
            await running.app.close();
        } catch {
            // Ignore close failures; the assertions above already produced the test result.
        }
        await rm(testDirectory, { recursive: true, force: true });
    }
});
