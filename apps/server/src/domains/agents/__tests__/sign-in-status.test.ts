import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import {
    ANTIGRAVITY_LOGIN_STATUS_ARGUMENTS,
    createAgentSignInProbe,
    parseAntigravityLoginStatus,
    parseClaudeAuthStatus,
    parseCodexLoginStatus,
} from '../sign-in-status';

describe('sign-in status parsing', () => {
    it('reads Claude Code from the loggedIn field whatever the exit code', () => {
        expect(
            parseClaudeAuthStatus({
                exitCode: 0,
                stdout: '{"loggedIn":true,"authMethod":"claude.ai"}',
            }),
        ).toBe('signedIn');
        expect(
            parseClaudeAuthStatus({
                exitCode: 1,
                stdout: '{"loggedIn":false,"authMethod":"none"}',
            }),
        ).toBe('signedOut');
        expect(parseClaudeAuthStatus({ exitCode: 1, stdout: 'error: unknown command' })).toBe(
            'unknown',
        );
        expect(parseClaudeAuthStatus({ exitCode: undefined, stdout: '' })).toBe('unknown');
    });

    it('reads Codex from its exit code and only trusts a failure that says it is not logged in', () => {
        expect(parseCodexLoginStatus({ exitCode: 0, stdout: 'Logged in using ChatGPT\n' })).toBe(
            'signedIn',
        );
        expect(parseCodexLoginStatus({ exitCode: 1, stdout: 'Not logged in\n' })).toBe('signedOut');
        expect(parseCodexLoginStatus({ exitCode: 1, stdout: 'error: unexpected argument' })).toBe(
            'unknown',
        );
        expect(parseCodexLoginStatus({ exitCode: undefined, stdout: '' })).toBe('unknown');
    });
});

describe('parseAntigravityLoginStatus', () => {
    it('reads signed-in Google OAuth and GEMINI_API_KEY sessions from exit code 0', () => {
        expect(
            parseAntigravityLoginStatus({
                exitCode: 0,
                stdout: 'Signed in as user@example.com (Google OAuth).\n',
            }),
        ).toBe('signedIn');
        expect(
            parseAntigravityLoginStatus({
                exitCode: 0,
                stdout: 'Signed in via Gemini API key (GEMINI_API_KEY).\n',
            }),
        ).toBe('signedIn');
    });

    it('reads signed-out status only when exit code is 1 and output says not signed in', () => {
        expect(
            parseAntigravityLoginStatus({
                exitCode: 1,
                stderr: "Error: not signed in; run 'agy login' to sign in\n",
                stdout: '',
            }),
        ).toBe('signedOut');
        expect(
            parseAntigravityLoginStatus({
                exitCode: 1,
                stdout: 'Error: not signed in\n',
            }),
        ).toBe('signedOut');
        expect(
            parseAntigravityLoginStatus({
                exitCode: 1,
                stderr: 'Error: unknown subcommand "login"\n',
                stdout: '',
            }),
        ).toBe('unknown');
        expect(parseAntigravityLoginStatus({ exitCode: undefined, stdout: '' })).toBe('unknown');
    });
});

describe('createAgentSignInProbe', () => {
    it('runs each provider status command once per cache window and skips providers without one', async () => {
        let time = 0;
        const run = vi.fn((_executable: string, arguments_: readonly string[]) =>
            Promise.resolve(
                arguments_[0] === 'auth'
                    ? { exitCode: 1, stdout: '{"loggedIn":false}' }
                    : { exitCode: 0, stdout: 'Logged in' },
            ),
        );
        const probe = createAgentSignInProbe({ isFakeAgents: () => false, now: () => time, run });

        await expect(probe.read('claude', '/bin/claude')).resolves.toBe('signedOut');
        await expect(probe.read('claude', '/bin/claude')).resolves.toBe('signedOut');
        await expect(probe.read('codex', '/bin/codex')).resolves.toBe('signedIn');
        await expect(probe.read('antigravity', '/bin/agy')).resolves.toBe('signedIn');
        await expect(probe.read('grok', '/bin/grok')).resolves.toBe('unknown');
        expect(run.mock.calls).toEqual([
            ['/bin/claude', ['auth', 'status', '--json'], 8_000, undefined],
            ['/bin/codex', ['login', 'status'], 8_000, undefined],
            [
                '/bin/agy',
                ANTIGRAVITY_LOGIN_STATUS_ARGUMENTS,
                8_000,
                { AGY_CLI_DISABLE_AUTO_UPDATE: 'true', NO_BROWSER: 'true' },
            ],
        ]);

        time = 120_000;
        await probe.read('claude', '/bin/claude');
        expect(run).toHaveBeenCalledTimes(4);
    });

    it('answers a repeat read from the last answer at once while a stale one refreshes behind it', async () => {
        let time = 0;
        const answers = ['{"loggedIn":false}', '{"loggedIn":true}'];
        const releases: Array<() => void> = [];
        const run = vi.fn(
            () =>
                new Promise<{ exitCode: number; stdout: string }>((resolve) => {
                    const stdout = answers.shift() ?? '{}';
                    releases.push(() => resolve({ exitCode: 0, stdout }));
                }),
        );
        const probe = createAgentSignInProbe({ isFakeAgents: () => false, now: () => time, run });

        const first = probe.read('claude', '/bin/claude');
        releases[0]();
        await expect(first).resolves.toBe('signedOut');

        time = 200_000;
        // The refresh never settles during this read, yet the read does not wait for it.
        await expect(probe.read('claude', '/bin/claude')).resolves.toBe('signedOut');
        await expect(probe.read('claude', '/bin/claude')).resolves.toBe('signedOut');
        expect(run).toHaveBeenCalledTimes(2);

        releases[1]();
        await vi.waitFor(async () => {
            await expect(probe.read('claude', '/bin/claude')).resolves.toBe('signedIn');
        });
        expect(run).toHaveBeenCalledTimes(2);
    });

    it('answers unknown for a first read that outlasts the budget and keeps the command running', async () => {
        let release: () => void = () => {};
        const run = vi.fn(
            () =>
                new Promise<{ exitCode: number; stdout: string }>((resolve) => {
                    release = () => resolve({ exitCode: 0, stdout: '{"loggedIn":false}' });
                }),
        );
        const probe = createAgentSignInProbe({
            firstReadBudgetMs: 10,
            isFakeAgents: () => false,
            run,
        });

        await expect(probe.read('claude', '/bin/claude')).resolves.toBe('unknown');
        release();
        await vi.waitFor(async () => {
            await expect(probe.read('claude', '/bin/claude')).resolves.toBe('signedOut');
        });
        expect(run).toHaveBeenCalledTimes(1);
    });

    it('bypasses the cache for an explicit refresh and shares a command already in flight', async () => {
        const run = vi
            .fn()
            .mockResolvedValueOnce({ exitCode: 1, stdout: '{"loggedIn":false}' })
            .mockResolvedValueOnce({ exitCode: 0, stdout: '{"loggedIn":true}' });
        const probe = createAgentSignInProbe({ isFakeAgents: () => false, run });

        await expect(probe.read('claude', '/bin/claude')).resolves.toBe('signedOut');
        await expect(probe.read('claude', '/bin/claude', { refresh: true })).resolves.toBe(
            'signedIn',
        );
        expect(run).toHaveBeenCalledTimes(2);
    });

    it('does not let an explicit refresh join a background revalidation that predates a sign-in', async () => {
        let time = 0;
        const answers = ['{"loggedIn":false}', '{"loggedIn":false}', '{"loggedIn":true}'];
        const releases: Array<() => void> = [];
        const run = vi.fn(
            () =>
                new Promise<{ exitCode: number; stdout: string }>((resolve) => {
                    const stdout = answers.shift() ?? '{}';
                    releases.push(() => resolve({ exitCode: 0, stdout }));
                }),
        );
        const probe = createAgentSignInProbe({ isFakeAgents: () => false, now: () => time, run });

        const first = probe.read('claude', '/bin/claude');
        releases[0]();
        await expect(first).resolves.toBe('signedOut');

        // A stale read starts a background revalidation that is still signed out when it ran.
        time = 200_000;
        await expect(probe.read('claude', '/bin/claude')).resolves.toBe('signedOut');
        expect(run).toHaveBeenCalledTimes(2);

        // The user signs in, then asks for a refresh while that revalidation is still running.
        const refreshed = probe.read('claude', '/bin/claude', { refresh: true });
        expect(run).toHaveBeenCalledTimes(3);
        releases[1]();
        releases[2]();
        await expect(refreshed).resolves.toBe('signedIn');
    });

    it('reads a fake Agent status from its marker file instead of running it', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'caxri-sign-in-'));
        try {
            const run = vi.fn();
            const probe = createAgentSignInProbe({ isFakeAgents: () => true, run });
            const executable = join(directory, 'claude');
            await expect(probe.read('claude', executable)).resolves.toBe('unknown');
            await writeFile(`${executable}.sign-in`, 'signedOut\n');
            await expect(probe.read('claude', executable)).resolves.toBe('signedOut');
            expect(run).not.toHaveBeenCalled();
        } finally {
            await rm(directory, { force: true, recursive: true });
        }
    });
});
