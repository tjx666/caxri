/**
 * Drives this worktree's running dev instance through the Caxri-specific steps a manual verification keeps repeating,
 * so an agent does not hand-roll a Playwright script for each one. Each invocation runs one step against the window
 * `worktree-browser.ts` would reach (same recorded port, same `__caxriWorktree` check) and can capture a screenshot
 * after it. Generic clicks, snapshots, and key presses stay with `worktree-browser.ts`.
 *
 * Usage: `bun run .agents/skills/debug/scripts/drive-app.ts <step> [argument] [--screenshot <absolute path>]`
 *
 * Steps:
 *
 * - `language <en|zh-CN|system>`: sets `workbench.language`, so English-label E2E helpers match.
 * - `open-chat <claude|codex|grok|antigravity>`: adds the fixture's test-root Project (`Cmd+O`) and opens that Agent in
 *   Chat.
 * - `send <text>`: inserts the text into the visible Agent Chat message box, newlines included, and presses Enter once.
 * - `paste-image [count]`: pastes that many synthetic PNGs (default 1) into the visible Agent Chat message box, as a
 *   screenshot paste would, without touching the system clipboard.
 * - `search <query>`: opens Session search and types the query.
 * - `command <id>`: runs a command from the command palette by its exact id (such as `usage.open`), as a user picking
 *   that row would, and fails when the palette shows no such row (an unknown id, or one hidden in the current state).
 * - `idle [seconds]`: waits until the window's text stops changing, such as after an Agent reply. Ticking figures, such
 *   as a background task's elapsed time, do not count as change.
 * - `refetch <method>`: refetches every mounted query that reads that Caxri method (such as `terminal.agentUsage`) and
 *   fails when none does. A fake-provider dev window reports itself hidden, so its polled queries (the status bar's
 *   usage chip) never tick on their own.
 * - `ready [seconds]`: waits until a dev instance just started with `switch-worktree dev` answers over CDP as this
 *   worktree's window and its Workbench reports the Runtime ready, instead of a fixed sleep.
 * - `theme <built-in id|absolute JSON path>`: replaces the active theme with a built-in palette (such as
 *   `solarized-light`) or a theme file, the way an imported theme lands, without the native import dialog, and sets
 *   `workbench.theme.followSystem` to `false`.
 * - `select-session <id prefix|title>`: clicks that Session in the sidebar, as a user opening it would.
 * - `new-session [shell|claude|codex|grok|antigravity]`: creates a Session in the selected Project (a Shell Terminal by
 *   default, an Agent in Chat), opens it from the sidebar, and prints its id.
 * - `enter-worktree <absolute path>`: moves the selected Session into that existing linked worktree of its Project, as
 *   the status bar's Workbench Root picker does.
 * - `hold-press <modifiers+key> [--times <n>]`: holds the modifiers, presses the key n times (default 1), and releases
 *   them, such as `Control+Alt+Tab --times 2` for the Session MRU switcher. `--screenshot` captures while they are
 *   still held, so a surface that closes on release is still on screen.
 * - `trust-folder <absolute path>`: adds the folder (and, when it differs, its canonical path, such as `/private/tmp/x`
 *   for `/tmp/x`) to `security.trustedFolders`, so opening a file there skips Main's native external-file confirmation.
 *   `settings.trustFolder` is Main-only and refuses a Renderer call.
 * - `stub-folder-dialog <absolute path>`: makes Main's native folder picker return that path. Needs the dev instance
 *   started with `V8_INSPECTOR_PORT=<port>` exported; pass the same port as `--inspector-port` or in that variable.
 * - `stub-message-box <button index>`: makes every Main confirmation (`dialog.showMessageBox`) answer with that button,
 *   such as `1` for a prompt's Not Now. Needs the inspector port as `stub-folder-dialog` does.
 * - `screenshot <absolute path>`.
 */
import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import process from 'node:process';

import type { AgentProvider } from '@caxri/protocol';
import { agentProviderCatalog, builtinThemeIds, builtinThemes, commandIds } from '@caxri/protocol';
import type { Browser, Page } from '@playwright/test';
import { chromium } from '@playwright/test';

import { CommandError } from '../../switch-worktree/scripts/process';
import type { CdpTarget } from './cdp-client';
import { selectRendererTarget } from './cdp-client';
import { IDLE_POLL_MS, waitForIdle } from './drive-app/idle';
import { holdPress, splitHeldChord } from './drive-app/keys';
import { stubFolderDialog, stubMessageBox } from './drive-app/main-dialogs';
import {
    applyForcedTheme,
    request,
    settingsSourceWithLanguage,
    settingsSourceWithTrustedFolders,
    updateSettings,
} from './drive-app/settings';
import { enterWorktree } from './drive-app/worktree';
import { browserEnvironment, resolveTarget } from './worktree-browser';

const STEPS = [
    'language',
    'open-chat',
    'send',
    'paste-image',
    'search',
    'command',
    'idle',
    'ready',
    'refetch',
    'select-session',
    'new-session',
    'enter-worktree',
    'hold-press',
    'stub-folder-dialog',
    'stub-message-box',
    'trust-folder',
    'theme',
    'screenshot',
] as const;
type Step = (typeof STEPS)[number];

export interface DriveCommand {
    step: Step;
    argument?: string;
    screenshot?: string;
    inspectorPort?: number;
    /**
     * How many times `hold-press` presses its key while the modifiers stay down.
     */
    times?: number;
}

const FLAGS = new Set(['--screenshot', '--inspector-port', '--times']);

/**
 * What `new-session` creates: a Shell Terminal, or that Agent in Chat.
 */
const NEW_SESSION_KINDS = ['shell', ...Object.keys(agentProviderCatalog)];

const DEFAULT_IDLE_SECONDS = 120;
const DEFAULT_READY_SECONDS = 120;
/**
 * How long one `Cmd+O` gets to show the add-Project dialog, and how many presses `open-chat` makes.
 */
const OPEN_DIALOG_ATTEMPT_MS = 5_000;
const OPEN_DIALOG_ATTEMPTS = 3;
const OPEN_CHAT_TIMEOUT_MS = 30_000;

export function parseDriveCommand(
    argv: string[],
    environment: NodeJS.ProcessEnv = process.env,
): DriveCommand {
    const positional: string[] = [];
    const flags: Record<string, string | undefined> = {
        '--inspector-port': environment.V8_INSPECTOR_PORT,
    };
    for (let index = 0; index < argv.length; index++) {
        const value = argv[index];
        if (FLAGS.has(value)) flags[value] = argv[++index];
        else positional.push(value);
    }
    const {
        '--screenshot': screenshot,
        '--inspector-port': inspectorPort,
        '--times': times,
    } = flags;
    const [step, argument, ...rest]: Array<string | undefined> = positional;
    if (!STEPS.includes(step as Step)) {
        throw new CommandError(`Pass a step: ${STEPS.join(', ')}`, 2);
    }
    if (rest.length > 0) {
        throw new CommandError('Quote a multi-word argument as one shell word', 2);
    }
    const isArgumentRequired = !['idle', 'ready', 'paste-image', 'new-session'].includes(step);
    if (isArgumentRequired && !argument) throw new CommandError(`\`${step}\` needs an argument`, 2);
    if (step === 'open-chat' && !Object.hasOwn(agentProviderCatalog, argument)) {
        throw new CommandError(
            `\`open-chat\` takes ${Object.keys(agentProviderCatalog).join(', ')}, not ${argument}`,
            2,
        );
    }
    if (step === 'command' && !(commandIds as readonly string[]).includes(argument)) {
        throw new CommandError(
            `\`command\` takes a command id such as usage.open, not ${argument}`,
            2,
        );
    }
    if (step === 'refetch' && !/^[a-z][A-Za-z]*(?:\.[a-z][A-Za-z]*)+$/u.test(argument)) {
        throw new CommandError(
            `\`refetch\` takes a Caxri method such as terminal.agentUsage, not ${argument}`,
            2,
        );
    }
    if (argument && (step === 'idle' || step === 'ready') && !(Number(argument) > 0)) {
        throw new CommandError(`\`${step}\` takes a number of seconds, not ${argument}`, 2);
    }
    if (
        step === 'theme' &&
        !isAbsolute(argument) &&
        !(builtinThemeIds as readonly string[]).includes(argument)
    ) {
        throw new CommandError(
            `\`theme\` takes ${builtinThemeIds.join(', ')}, or an absolute theme JSON path, not ${argument}`,
            2,
        );
    }
    if ((step === 'trust-folder' || step === 'enter-worktree') && !isAbsolute(argument)) {
        throw new CommandError(`\`${step}\` takes an absolute folder path, not ${argument}`, 2);
    }
    if (argument && step === 'paste-image' && !Number.isSafeInteger(Number(argument))) {
        throw new CommandError(`\`paste-image\` takes a count, not ${argument}`, 2);
    }
    if (argument && step === 'new-session' && !NEW_SESSION_KINDS.includes(argument)) {
        throw new CommandError(
            `\`new-session\` takes ${NEW_SESSION_KINDS.join(', ')}, not ${argument}`,
            2,
        );
    }
    if (step === 'hold-press' && splitHeldChord(argument).modifiers.length === 0) {
        throw new CommandError(
            `\`hold-press\` takes modifiers and a key such as Control+Alt+Tab, not ${argument}`,
            2,
        );
    }
    if (times !== undefined && step !== 'hold-press') {
        throw new CommandError('Only `hold-press` takes --times', 2);
    }
    if (times !== undefined && !(Number.isSafeInteger(Number(times)) && Number(times) > 0)) {
        throw new CommandError(`--times takes a positive count, not ${times}`, 2);
    }
    for (const path of [screenshot, step === 'screenshot' ? argument : undefined]) {
        // The page saves relative to the launcher's directory, which may be another checkout.
        if (path !== undefined && !isAbsolute(path)) {
            throw new CommandError(`Screenshot path must be absolute: ${path}`, 2);
        }
    }
    if (
        step === 'stub-message-box' &&
        !(Number.isSafeInteger(Number(argument)) && Number(argument) >= 0)
    ) {
        throw new CommandError(`\`stub-message-box\` takes a button index, not ${argument}`, 2);
    }
    const port = inspectorPort ? Number(inspectorPort) : undefined;
    if (isMainStep(step) && !Number.isSafeInteger(port)) {
        throw new CommandError(
            'Start the dev instance with V8_INSPECTOR_PORT exported and pass --inspector-port',
            2,
        );
    }
    return {
        step: step as Step,
        argument,
        screenshot,
        inspectorPort: port,
        ...(times !== undefined && { times: Number(times) }),
    };
}

/**
 * Steps that run in Main through its inspector rather than in the window, which may not even be open yet.
 */
function isMainStep(step: string | undefined): boolean {
    return step === 'stub-folder-dialog' || step === 'stub-message-box';
}

/**
 * The add-Project dialog's row for an Agent opened in Chat (`Codex Chat`, `Codex 对话`). It matches either interface
 * language, because a fresh fixture profile follows the macOS language and an English-only name never appears there.
 * The markers are `terminal.new.chatMarker` in the en and zh-cn Renderer locales, which this script's TypeScript
 * project cannot import. The Chat marker is screen-reader-only text that precedes the visible suffix, so a fixture that
 * marks the fake Agent signed out appends `terminal.new.signedOutMarker`.
 */
export function chatChoiceName(provider: AgentProvider): RegExp {
    const name = RegExp.escape(agentProviderCatalog[provider].displayName);
    return new RegExp(String.raw`^${name}\s*(?:Chat|对话)(?:\s*(?:Signed out|未登录))?$`);
}

/**
 * Pastes gradient PNGs the way `e2e/agent-chat-input.e2e.ts` does: a `paste` event carrying files, so the system
 * clipboard the user may be holding stays untouched. Each image gets its own hue and name so several stay apart.
 */
async function pasteImages(page: Page, count: number): Promise<void> {
    const message = page.locator('.cm-content').filter({ visible: true }).last();
    await message.evaluate(async (element, total) => {
        const draw = async (index: number): Promise<File> => {
            const canvas = new OffscreenCanvas(320, 200);
            const context = canvas.getContext('2d');
            if (!context) throw new Error('2D canvas unavailable');
            const gradient = context.createLinearGradient(0, 0, 320, 200);
            gradient.addColorStop(0, `hsl(${(index * 70 + 210) % 360} 80% 55%)`);
            gradient.addColorStop(1, `hsl(${(index * 70 + 20) % 360} 90% 55%)`);
            context.fillStyle = gradient;
            context.fillRect(0, 0, 320, 200);
            const blob = await canvas.convertToBlob({ type: 'image/png' });
            return new File([blob], `pasted-${index + 1}.png`, { type: 'image/png' });
        };
        const files = await Promise.all(Array.from({ length: total }, (_, index) => draw(index)));
        const clipboardData = new DataTransfer();
        for (const file of files) clipboardData.items.add(file);
        element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData }));
    }, count);
}

/**
 * The status bar publishes the Runtime state on every Workbench (`e2e/support/runtime-ready.ts`). A window that answers
 * over CDP can still be drawing its boot spinner: on a first `dev` launch Vite pre-bundles dependencies for about a
 * minute, and a `Cmd+O` pressed then reaches no Workbench keybinding.
 */
async function waitForWorkbench(page: Page, timeoutMs: number): Promise<void> {
    await page
        .locator('.statusbar[data-runtime-status="ready"]')
        .waitFor({ state: 'attached', timeout: timeoutMs });
}

/**
 * Runs the add-Project dialog in one go. The test-root selection behind `Cmd+O` expires while the dialog waits, and an
 * expired one fails `project.create` with `PATH_DENIED` and creates nothing, so a slow hand-driven choice silently
 * leaves the app without a Session.
 */
async function openChat(page: Page, provider: AgentProvider): Promise<void> {
    await waitForWorkbench(page, OPEN_CHAT_TIMEOUT_MS);
    const before = await request<{ selectedSessionId?: string }>(page, 'app.bootstrap');
    // A CDP connection does not focus the window, and the shortcut only reaches a focused document.
    await page.bringToFront();
    const dialog = page.getByRole('dialog');
    // Named because the dialog also carries the "Always use this Agent" switch.
    const inChat = dialog.getByRole('switch', { name: 'Always Open Agents in Chat' });
    // Right after launch the window can drop the first `Cmd+O` (the shortcut registers after the first paint), so a
    // dialog that does not show presses it again rather than failing the whole step.
    for (let attempt = 1; ; attempt += 1) {
        // eslint-disable-next-line no-await-in-loop -- each press waits to see whether the previous one landed.
        await page.keyboard.press('Meta+o');
        try {
            // eslint-disable-next-line no-await-in-loop
            await inChat.waitFor({ timeout: OPEN_DIALOG_ATTEMPT_MS });
            break;
        } catch (error) {
            if (attempt >= OPEN_DIALOG_ATTEMPTS) throw error;
        }
    }
    if ((await inChat.getAttribute('aria-checked')) !== 'true') await inChat.click();
    // The provider row gains its Chat badge once the setting lands; choosing earlier opens a Terminal.
    const choice = dialog.getByRole('button', { name: chatChoiceName(provider) });
    await choice.waitFor();
    // Choosing closes the dialog synchronously, so Enter avoids a pointer click observing its target detach.
    await choice.focus();
    await choice.press('Enter');
    const deadline = Date.now() + OPEN_CHAT_TIMEOUT_MS;
    for (;;) {
        // eslint-disable-next-line no-await-in-loop
        const state = await request<{ selectedSessionId?: string }>(page, 'app.bootstrap');
        if (state.selectedSessionId && state.selectedSessionId !== before.selectedSessionId) break;
        if (Date.now() > deadline) {
            throw new Error(
                'No Session was created; check the structured logs for a failed project.create',
            );
        }
        // eslint-disable-next-line no-await-in-loop
        await page.waitForTimeout(IDLE_POLL_MS);
    }
    await page
        .locator('.cm-content')
        .filter({ visible: true })
        .last()
        .waitFor({ timeout: OPEN_CHAT_TIMEOUT_MS });
}

/**
 * Creates the Session through `session.create`, the request the sidebar's New Session menu sends, then opens it from
 * its sidebar row so the window selects it the way a click does.
 */
async function newSession(page: Page, kind: string): Promise<void> {
    await waitForWorkbench(page, OPEN_CHAT_TIMEOUT_MS);
    const state = await request<{ selectedProjectId?: string; projects: Array<{ id: string }> }>(
        page,
        'app.bootstrap',
    );
    const projectId = state.selectedProjectId ?? state.projects[0]?.id;
    if (!projectId) throw new CommandError('No Project yet; run `open-chat` or add one first');
    const isShell = kind === 'shell';
    const created = await request<{ session: { id: string } }>(page, 'session.create', {
        projectId,
        defaultAgent: isShell ? 'shell' : kind,
        ...(!isShell && { surface: 'chat' }),
    });
    const { id } = created.session;
    await page
        .locator(`[data-session-id=${JSON.stringify(id)}]`)
        .first()
        .click();
    const deadline = Date.now() + OPEN_CHAT_TIMEOUT_MS;
    for (;;) {
        // eslint-disable-next-line no-await-in-loop
        const current = await request<{ selectedSessionId?: string }>(page, 'app.bootstrap');
        if (current.selectedSessionId === id) break;
        if (Date.now() > deadline) throw new Error(`Session ${id} was created but never opened`);
        // eslint-disable-next-line no-await-in-loop
        await page.waitForTimeout(IDLE_POLL_MS);
    }
    process.stdout.write(`${id}\n`);
}

/**
 * Refetches the mounted queries keyed by `method` (`caxriQueryKey` puts the method first) through the Renderer's own
 * query client, which Vite serves as a module in a dev window.
 */
async function refetchQueries(page: Page, method: string): Promise<void> {
    const count = await page.evaluate(
        async ({ name, module }) => {
            interface MethodQueries {
                queryKey: [string];
                type: 'active';
            }
            const { queryClient } = (await import(/* @vite-ignore */ module)) as {
                queryClient: {
                    getQueryCache(): { findAll(filters: MethodQueries): unknown[] };
                    refetchQueries(filters: MethodQueries): Promise<void>;
                };
            };
            const filters: MethodQueries = { queryKey: [name], type: 'active' };
            const matched = queryClient.getQueryCache().findAll(filters).length;
            await queryClient.refetchQueries(filters);
            return matched;
            // The Renderer's module path, passed in so this Node-side project does not try to resolve it.
        },
        { name: method, module: '/src/queries/client.ts' },
    );
    if (count === 0) throw new CommandError(`No mounted query reads ${method}`, 1);
}

async function runStep(page: Page, command: DriveCommand): Promise<void> {
    const argument = command.argument ?? '';
    switch (command.step) {
        case 'language':
            return updateSettings(page, (settings) =>
                settingsSourceWithLanguage(settings, argument),
            );
        case 'trust-folder': {
            /**
             * Both spellings: a link is matched against the rules as written (`/tmp/x/a.png`), while a folder reached
             * through a symlinked ancestor is canonical elsewhere (`/private/tmp/x`).
             */
            const folders = [argument, await realpath(argument)];
            return updateSettings(page, (settings) =>
                settingsSourceWithTrustedFolders(settings, folders),
            );
        }
        case 'open-chat':
            return openChat(page, argument as AgentProvider);
        case 'send': {
            // The message box is CodeMirror, which exposes no textbox role to fill.
            await page.locator('.cm-content').filter({ visible: true }).last().click();
            // `type` presses Enter for each newline, which would send every line as its own message.
            await page.keyboard.insertText(argument);
            await page.keyboard.press('Enter');
            return;
        }
        case 'paste-image':
            return pasteImages(page, argument ? Number(argument) : 1);
        case 'search': {
            await page.keyboard.press('Meta+Shift+S');
            // Matched by role alone so the step works in either interface language.
            await page.getByRole('dialog').getByRole('combobox').first().fill(argument);
            return;
        }
        case 'command': {
            await page.keyboard.press('Meta+Shift+P');
            const palette = page.getByRole('dialog');
            await palette.getByRole('combobox').first().fill(argument);
            // Rows carry `command:<id>` as their cmdk value; typed text alone can rank a fuzzy match first.
            const row = palette.locator(
                `[cmdk-item][data-value=${JSON.stringify(`command:${argument}`)}]`,
            );
            try {
                await row.waitFor({ timeout: 5000 });
            } catch {
                throw new CommandError(`The command palette shows no ${argument} row here`, 1);
            }
            await row.click();
            return;
        }
        case 'idle':
            return waitForIdle(page, argument ? Number(argument) : DEFAULT_IDLE_SECONDS);
        case 'ready':
            // `main` already waited for the Workbench within the same deadline.
            return;
        case 'refetch':
            return refetchQueries(page, argument);
        case 'theme': {
            const source = isAbsolute(argument)
                ? await readFile(argument, 'utf8')
                : JSON.stringify(builtinThemes.find((theme) => theme.id === argument));
            await applyForcedTheme(page, source);
            return;
        }
        case 'select-session': {
            const rows = page.locator('[data-session-id]');
            // A window that just became ready may not have drawn the sidebar's Sessions yet.
            await rows.first().waitFor();
            const byId = rows.and(page.locator(`[data-session-id^=${JSON.stringify(argument)}]`));
            const row = (await byId.count()) > 0 ? byId : rows.filter({ hasText: argument });
            await row.first().click();
            return;
        }
        case 'new-session':
            return newSession(page, argument || 'shell');
        case 'enter-worktree':
            return enterWorktree(page, argument);
        case 'hold-press':
            return holdPress(page, argument, command.times ?? 1, command.screenshot);
        case 'screenshot':
            await page.screenshot({ path: argument });
            return;
        case 'stub-folder-dialog':
            return stubFolderDialog(command.inspectorPort!, argument);
        case 'stub-message-box':
            return stubMessageBox(command.inspectorPort!, Number(argument));
    }
}

async function connect(root: string, cdpPort: number): Promise<{ browser: Browser; page: Page }> {
    const targets = (await (
        await fetch(`http://127.0.0.1:${cdpPort}/json/list`)
    ).json()) as CdpTarget[];
    const rendererUrl = selectRendererTarget(targets).url;
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
    try {
        const page = browser
            .contexts()
            .flatMap((context) => context.pages())
            .find((candidate) => candidate.url() === rendererUrl);
        if (!page) throw new Error(`No page for ${rendererUrl}`);
        const reached = await page.evaluate(
            () => (globalThis as { __caxriWorktree?: string }).__caxriWorktree,
        );
        if (reached !== root) {
            throw new CommandError(
                `CDP port ${cdpPort} answered for ${reached ?? 'an unknown window'}, not ${root}`,
            );
        }
        return { browser, page };
    } catch (error) {
        await browser.close();
        throw error;
    }
}

/**
 * `ready` retries everything up to the window answering: the launcher records the dev process and its port before
 * Electron opens a window, and the window loads the Renderer after that.
 */
async function connectWhenReady(
    cwd: string,
    seconds: number,
): Promise<{ browser: Browser; page: Page }> {
    const deadline = Date.now() + seconds * 1000;
    for (;;) {
        try {
            // eslint-disable-next-line no-await-in-loop -- each attempt waits to see whether the window is up yet.
            const { root, target } = await resolveTarget(cwd);
            // eslint-disable-next-line no-await-in-loop
            return await connect(root, target.cdpPort);
        } catch (error) {
            if (Date.now() > deadline) throw error;
        }
        // eslint-disable-next-line no-await-in-loop
        await new Promise((resolve) => setTimeout(resolve, IDLE_POLL_MS));
    }
}

async function main(): Promise<void> {
    const command = parseDriveCommand(process.argv.slice(2));
    if (command.step === 'stub-folder-dialog') {
        await stubFolderDialog(command.inspectorPort!, command.argument!);
        return;
    }
    if (command.step === 'stub-message-box') {
        await stubMessageBox(command.inspectorPort!, Number(command.argument));
        return;
    }
    // Playwright's CDP connection would also follow a proxy for a loopback address.
    const environment = browserEnvironment(process.env);
    for (const name of Object.keys(process.env))
        if (!(name in environment)) delete process.env[name];
    let connection: { browser: Browser; page: Page };
    if (command.step === 'ready') {
        const seconds = command.argument ? Number(command.argument) : DEFAULT_READY_SECONDS;
        const deadline = Date.now() + seconds * 1000;
        connection = await connectWhenReady(process.cwd(), seconds);
        try {
            await waitForWorkbench(connection.page, Math.max(deadline - Date.now(), 1));
        } catch (error) {
            await connection.browser.close();
            throw error;
        }
    } else {
        const { root, target } = await resolveTarget(process.cwd());
        connection = await connect(root, target.cdpPort);
    }
    const { browser, page } = connection;
    try {
        await runStep(page, command);
        // `hold-press` already captured while its modifiers were down.
        if (command.screenshot && command.step !== 'hold-press')
            await page.screenshot({ path: command.screenshot });
    } finally {
        // Closing a CDP-connected browser detaches without quitting the app.
        await browser.close();
    }
}

if (import.meta.main) {
    try {
        await main();
    } catch (error) {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
        process.exitCode = error instanceof CommandError ? error.exitCode : 1;
    }
}
