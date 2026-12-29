import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { execFileAsync } from '@caxri/system';

import { expect, test } from './support/fixtures.ts';
import { createProjectSession, launchCaxri } from './support/helpers.ts';

/**
 * Known offline token counts for the fixture text below (verified in `count-tokens.test.ts` and against `o200k_base` /
 * `claude_v4_8` directly).
 *
 * Full text: `19` OpenAI (`o200k_base`), `29` Claude (`v4.8/v5`). First line (`Hello Caxri status bar token counter.`):
 * `9` OpenAI, `14` Claude.
 */
const INITIAL_TEXT = 'Hello Caxri status bar token counter.\nLiteral marker: <|endoftext|>\n';

test('Status Bar counts file tokens offline, tracks edits and selection, and toggles encodings', async () => {
    const testDirectory = await mkdtemp(join(tmpdir(), 'caxri-statusbar-tokens-e2e-'));
    const root = join(testDirectory, 'project');
    await execFileAsync('mkdir', ['-p', root]);
    await execFileAsync('git', ['init', '-b', 'main'], { cwd: root });
    await execFileAsync('git', ['config', 'user.email', 'caxri@example.com'], { cwd: root });
    await execFileAsync('git', ['config', 'user.name', 'Caxri E2E'], { cwd: root });
    await writeFile(join(root, 'notes.md'), INITIAL_TEXT, 'utf8');
    await execFileAsync('git', ['add', 'notes.md'], { cwd: root });
    await execFileAsync('git', ['commit', '-m', 'Add sample notes'], { cwd: root });

    const running = await launchCaxri({
        userDataDir: join(testDirectory, 'user-data'),
        testRootPath: root,
    });
    try {
        await createProjectSession(running.page);
        await running.page.getByRole('treeitem', { name: 'notes.md', exact: true }).click();

        const tokensChip = running.page.locator('.statusbar-tokens');
        // No Agent terminal is active (shell fallback), so OpenAI `o200k_base` is the default.
        await expect(tokensChip).toHaveText('19 tokens');
        await expect(tokensChip).toHaveAttribute(
            'aria-label',
            /OpenAI \(o200k_base\): 19\. Click to display Claude \(v4\.8\/v5\)/,
        );

        // Hover card shows both exact tokenizer counts (tooltip open delay is 1500ms on macOS).
        await tokensChip.hover();
        const tooltip = running.page.locator('.tooltip-popup');
        await expect(tooltip).toBeVisible({ timeout: 5_000 });
        await expect(tooltip).toContainText('OpenAI (o200k_base)');
        await expect(tooltip).toContainText('19');
        await expect(tooltip).toContainText('Claude (v4.8/v5)');
        await expect(tooltip).toContainText('29');
        await expect(tooltip).toContainText('Lines');
        await running.page.mouse.move(0, 0);
        await expect(tooltip).toHaveCount(0);

        // Clicking toggles between OpenAI (`o200k_base`) and Claude (`v4.8/v5`), showing the override suffix.
        await tokensChip.click();
        await expect(tokensChip).toHaveText('29 tokens · Claude');
        await tokensChip.click();
        await expect(tokensChip).toHaveText('19 tokens');

        // Selecting line 1 reports `selected / total tokens`.
        const editor = running.page.locator('.monaco-editor').first();
        await editor.click({ position: { x: 80, y: 12 } });
        await running.page.keyboard.press('Home');
        await running.page.keyboard.press('Shift+End');
        await expect(tokensChip).toHaveText('9 / 19 tokens');

        // Editing updates the total count live after debounce.
        await running.page.keyboard.press('End');
        await expect(tokensChip).toHaveText('19 tokens');
        await running.page.keyboard.type(' extra words');
        await expect(tokensChip).toHaveText('22 tokens');

        // Switching to the Terminal tab hides the file token chip.
        await running.page.locator('.work-tab[data-terminal-id]').getByRole('tab').click();
        await expect(tokensChip).toHaveCount(0);
    } finally {
        await running.app.close();
        await rm(testDirectory, { recursive: true, force: true });
    }
});
