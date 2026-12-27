import { join } from 'node:path';

import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';

import {
    fakeAntigravityChatExecutableSource,
    fakeClaudeChatExecutableSource,
    fakeCodexChatExecutableSource,
    fakeGrokChatExecutableSource,
} from '../../apps/server/src/domains/agent-chat/__tests__/fixtures/fake-chat-executables.ts';
import { createFakeAgentMode } from './agent-fixture.ts';
import { chooseTerminalFromCreateMenu, VISIBLE_SESSION } from './helpers.ts';
import { setOpenAgentsIn } from './open-agents-in.ts';

/**
 * The fake Codex provider definition whose `app-server` is the deterministic Server-test fixture; threads persist under
 * `directory`. Exported so a spec can combine it with other fake providers in one mode.
 */
export function fakeCodexChatProvider(
    directory: string,
    nativeUsageHome?: string,
    shouldWriteRollouts?: boolean,
    scriptPath?: string,
    controlDirectory?: string,
) {
    return {
        executableSource: fakeCodexChatExecutableSource({
            stateDirectory: join(directory, 'codex-threads'),
            nativeUsageHome,
            shouldWriteRollouts,
            scriptPath,
            controlDirectory,
        }),
    };
}

/**
 * A fake Codex whose `app-server` is the deterministic Server-test fixture; threads persist under `directory`. With
 * `shouldWriteRollouts`, it also records user messages in a rollout, as the real CLI does, so resumed images read
 * back.
 */
export function fakeCodexChatAgentMode(
    directory: string,
    userData: string,
    options: {
        /**
         * Directory whose files scripted `hold` steps wait on (`FAKE_CODEX_CONTROL_DIR`).
         */
        controlDirectory?: string;
        /**
         * Scripted turns (`fake-codex-script.ts`) that replace the canned replies for matching prompts.
         */
        scriptPath?: string;
        shouldWriteRollouts?: boolean;
    } = {},
) {
    return createFakeAgentMode({
        userDataDir: userData,
        providers: {
            codex: fakeCodexChatProvider(
                directory,
                join(userData, 'e2e-agents', 'codex'),
                options.shouldWriteRollouts,
                options.scriptPath,
                options.controlDirectory,
            ),
        },
    });
}

/**
 * A fake Claude Code driven through the Claude Agent SDK. Its transcripts live under the fake agent home;
 * `controlDirectory` is where the spec drops the fake's control files (`FAKE_CLAUDE_CONTROL_DIR`); `scriptPath` names
 * scripted turns (`fake-claude-script.ts`) that replace the canned replies for matching prompts.
 */
export function fakeClaudeChatAgentMode(
    userData: string,
    controlDirectory?: string,
    scriptPath?: string,
) {
    return createFakeAgentMode({
        userDataDir: userData,
        providers: {
            claude: {
                executableSource: fakeClaudeChatExecutableSource({ controlDirectory, scriptPath }),
            },
        },
    });
}

/**
 * A fake Grok Build whose `agent stdio` is the deterministic ACP fixture; sessions persist under `directory`.
 */
export function fakeGrokChatAgentMode(directory: string, userData: string) {
    return createFakeAgentMode({
        userDataDir: userData,
        providers: {
            grok: {
                executableSource: fakeGrokChatExecutableSource({
                    stateDirectory: join(directory, 'grok-sessions'),
                }),
            },
        },
    });
}

/**
 * A fake Antigravity whose `acp` is the deterministic ACP fixture; conversations persist under `directory`.
 */
export function fakeAntigravityChatAgentMode(directory: string, userData: string) {
    return createFakeAgentMode({
        userDataDir: userData,
        providers: {
            antigravity: {
                executableSource: fakeAntigravityChatExecutableSource({
                    stateDirectory: join(directory, 'antigravity-sessions'),
                    // The isolated home every fake Agent runs under, where Server Core finds the conversations.
                    conversationHome: join(userData, 'e2e-agents', 'home'),
                }),
            },
        },
    });
}

/**
 * Creates an Agent Chat from the visible Session's New Terminal menu, with the menu's Open Agents In preference set to
 * Chat.
 */
export async function openAgentChat(
    page: Page,
    label: 'Antigravity Chat' | 'Claude Chat' | 'Codex Chat' | 'Grok Build Chat',
) {
    const session = page.locator(VISIBLE_SESSION);
    // With one tab beside a Terminal | Chat toggle, + takes its width only once the pointer reaches the tab bar.
    await session.locator('.work-tabs').hover();
    /**
     * The + is named for what a press creates: "New Terminal", or "New Claude Terminal" when it clones the Agent. A
     * press on a named + creates that Agent at once, so hover it: the Agent list opens on hover either way.
     */
    const name = /^New .*(?:Terminal|Chat)$/u;
    await session.getByRole('button', { name }).hover();
    // Base UI names the popup after the trigger that opened it.
    const terminalMenu = page.getByRole('menu', { name });
    await setOpenAgentsIn(terminalMenu, 'Chat');
    await chooseTerminalFromCreateMenu(page, label);
    // A pointer left on + would reopen the hover list, which takes focus from the new Chat's message box.
    await page.mouse.move(0, 300);
    await expect(page.getByRole('menu')).toHaveCount(0);
    /**
     * The Composer refuses Enter until the Chat's first snapshot loads (`agentChatSendBlock` returns `loading`), so a
     * caller that fills and sends at once loses its message on a loaded runner (issue #1846, `parallel-safe`). The
     * empty Chat's invitation renders only once that snapshot reads `ready`.
     */
    await expect(
        session.getByText(/^Send a message to start working with /u).filter({ visible: true }),
    ).toBeVisible();
}
