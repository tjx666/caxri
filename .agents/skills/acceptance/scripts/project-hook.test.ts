import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, test, vi } from 'vitest';

import {
    evaluateCaxriAcceptanceCommand,
    isManagedEnterWorktreeTarget,
    isOwnedAcceptanceRuntime,
    resolveCommandCwd,
    resolveOwningCheckoutRoot,
    runPreToolUse,
} from './pre-tool-use';

interface EvaluationOverrides {
    acceptanceRuntimeExists?: boolean;
    cwd?: string;
    managedWorktreeParent?: string;
    projectRoot?: string;
}

interface HookConfig {
    hooks: {
        PreToolUse: Array<{
            hooks: Array<{ command: string }>;
            matcher: string;
        }>;
    };
}

interface ClaudeSettings extends HookConfig {
    permissions: { allow: string[] };
}

interface AntigravityHooksConfig {
    'caxri-command-guardrails': {
        PreToolUse: Array<{
            hooks: Array<{ command: string; timeout?: number; type?: string }>;
            matcher: string;
        }>;
        SessionStart: Array<{ command: string; timeout?: number; type?: string }>;
    };
}

const projectRoot = '/tmp/caxri';

const evaluate = (command: string, overrides: EvaluationOverrides = {}) =>
    evaluateCaxriAcceptanceCommand({
        acceptanceRuntimeExists: true,
        command,
        cwd: projectRoot,
        managedWorktreeParent: '/tmp/caxri-worktrees',
        projectRoot,
        ...overrides,
    });

describe('Caxri Acceptance project hook', () => {
    test('loads the same provider-neutral hook through Antigravity, Claude, and Codex', () => {
        const antigravityConfig = JSON.parse(
            readFileSync(new URL('../../../../.agents/hooks.json', import.meta.url), 'utf8'),
        ) as AntigravityHooksConfig;
        const codexConfig = JSON.parse(
            readFileSync(new URL('../../../../.codex/hooks.json', import.meta.url), 'utf8'),
        ) as HookConfig;
        const claudeConfig = JSON.parse(
            readFileSync(new URL('../../../../.claude/settings.json', import.meta.url), 'utf8'),
        ) as ClaudeSettings;
        const antigravityHook = antigravityConfig['caxri-command-guardrails'].PreToolUse[0];
        const antigravitySessionStart =
            antigravityConfig['caxri-command-guardrails'].SessionStart[0];
        const codexHook = codexConfig.hooks.PreToolUse[0];
        const claudeHook = claudeConfig.hooks.PreToolUse[0];

        expect(antigravityHook.matcher).toBe('run_command');
        expect(codexHook.matcher).toBe('^Bash$');
        expect(claudeHook.matcher).toBe('^(Bash|EnterWorktree|Agent)$');
        expect(claudeHook.hooks[0].command).toContain('${CLAUDE_PROJECT_DIR}');
        expect(codexHook.hooks[0].command).toContain('git rev-parse --show-toplevel');
        expect(antigravityHook.hooks[0].command).toContain('git rev-parse --show-toplevel');
        expect(antigravitySessionStart.command).toContain(
            'switch-worktree.ts" orphans --antigravity-hook',
        );
        for (const hook of [antigravityHook, codexHook, claudeHook]) {
            expect(hook.hooks[0].command).toContain(
                '/.agents/skills/acceptance/scripts/pre-tool-use.ts',
            );
        }
    });

    test('allows only narrow read-only quality and worktree inspection commands in Claude', () => {
        const config = JSON.parse(
            readFileSync(new URL('../../../../.claude/settings.json', import.meta.url), 'utf8'),
        ) as ClaudeSettings;

        expect(config.permissions.allow).toEqual(
            expect.arrayContaining([
                'Bash(bun run --silent check *)',
                'Bash(bun run doctor:changed)',
                'Bash(bun run lint:type-aware)',
                'Bash(bun run lint:markdown)',
                'Bash(bun run docs-check)',
                'Bash(bun run em-dash-check)',
                'Bash(bun run source-size-ratchet)',
                'Bash(bun run scripts/surface-matrix.ts)',
                'Bash(bun run .agents/skills/switch-worktree/scripts/switch-worktree.ts list)',
                'Bash(bun run .agents/skills/switch-worktree/scripts/switch-worktree.ts list --json)',
                'Bash(bun run .agents/skills/switch-worktree/scripts/switch-worktree.ts doctor)',
                'Bash(bun run .agents/skills/switch-worktree/scripts/switch-worktree.ts orphans)',
            ]),
        );
        for (const entry of config.permissions.allow) {
            expect(entry).not.toContain('switch-worktree.ts *)');
            expect(entry).not.toMatch(
                /switch-worktree\.ts\s+(?:create|dev|prune-profiles|remove|reuse|stop)\b/u,
            );
        }
    });

    test('documents canonical authentication and hook trust verification', () => {
        const projectGuide = readFileSync(
            new URL('../../../../.agents/acceptance/PROJECT.md', import.meta.url),
            'utf8',
        );

        expect(projectGuide).toContain('lh acceptance preflight --json');
        expect(projectGuide).toContain('lh whoami --json');
        expect(projectGuide).not.toContain('lh acceptance run list --json');
        expect(projectGuide).toContain('/hooks');
        expect(projectGuide).toContain('caxri-acceptance-hook-self-test');
    });

    test('blocks pin-tab against the owned Electron Acceptance runtime', () => {
        expect(
            evaluate('agent-browser --session acceptance-case --pin-tab --cdp 9326 get url'),
        ).toMatchObject({ ruleId: 'caxri-acceptance-pin-tab' });
        expect(
            evaluate('agent-browser --session acceptance-case --pin-tab --cdp 9326 get url', {
                acceptanceRuntimeExists: false,
            }),
        ).toBeNull();
    });

    test('blocks every raw screenshot while an owned Acceptance runtime is active', () => {
        expect(
            evaluate(
                'agent-browser --cdp 9326 screenshot .records/acceptance/run/round-1/assets/result.png',
            ),
        ).toMatchObject({ ruleId: 'caxri-acceptance-raw-screenshot' });
        expect(evaluate('agent-browser --cdp 9326 screenshot "$ARTIFACT_PATH"')).toMatchObject({
            ruleId: 'caxri-acceptance-raw-screenshot',
        });
        expect(
            evaluate('agent-browser --cdp 9326 screenshot /tmp/debug.png | grep saved'),
        ).toMatchObject({ ruleId: 'caxri-acceptance-raw-screenshot' });
        expect(
            evaluate('echo ready && agent-browser --cdp 9326 screenshot /tmp/debug.png'),
        ).toMatchObject({ ruleId: 'caxri-acceptance-raw-screenshot' });
        for (const command of [
            'echo "$(agent-browser --cdp 9326 screenshot /tmp/debug.png)"',
            'echo `agent-browser --cdp 9326 screenshot /tmp/debug.png`',
            'command agent-browser --cdp 9326 screenshot /tmp/debug.png',
            'exec agent-browser --cdp 9326 screenshot /tmp/debug.png',
            "bash -c 'agent-browser --cdp 9326 screenshot /tmp/debug.png'",
            'agent-browser --cdp 9326 >/tmp/agent-browser.log screenshot /tmp/debug.png',
            'agent-browser --cdp 9326 screenshot>/tmp/debug.png',
            'agent-browser --cdp 9326 \\\n screenshot /tmp/debug.png',
            'agent-browser --restore acceptance --cdp 9326 screenshot /tmp/debug.png',
            'agent-browser --restore --cdp 9326 screenshot /tmp/debug.png',
            'agent-browser --session acceptance --restore --cdp 9326 screenshot /tmp/debug.png',
            'agent-browser --restore --restore-check-text ready --cdp 9326 screenshot /tmp/debug.png',
            '/usr/bin/env agent-browser --cdp 9326 screenshot /tmp/debug.png',
            'env -S agent-browser --cdp 9326 screenshot /tmp/debug.png',
            "env -S 'agent-browser --cdp 9326 screenshot /tmp/debug.png'",
            'if true; then agent-browser --cdp 9326 screenshot /tmp/debug.png; fi',
            'if agent-browser --cdp 9326 screenshot /tmp/debug.png; then true; fi',
            '{ agent-browser --cdp 9326 screenshot /tmp/debug.png; }',
            'time agent-browser --cdp 9326 screenshot /tmp/debug.png',
            "eval 'agent-browser --cdp 9326 screenshot /tmp/debug.png'",
            'printf ready | xargs agent-browser --cdp 9326 screenshot /tmp/debug.png',
            'coproc agent-browser --cdp 9326 screenshot /tmp/debug.png',
            'coproc capture { agent-browser --cdp 9326 screenshot /tmp/debug.png; }',
            'command -p agent-browser --cdp 9326 screenshot /tmp/debug.png',
            'nohup agent-browser --cdp 9326 screenshot /tmp/debug.png',
            'nice agent-browser --cdp 9326 screenshot /tmp/debug.png',
            'nice -n 5 agent-browser --cdp 9326 screenshot /tmp/debug.png',
            'timeout 1 agent-browser --cdp 9326 screenshot /tmp/debug.png',
            'timeout -s TERM 1 agent-browser --cdp 9326 screenshot /tmp/debug.png',
            'setsid agent-browser --cdp 9326 screenshot /tmp/debug.png',
            'setsid -f agent-browser --cdp 9326 screenshot /tmp/debug.png',
            'sudo agent-browser --cdp 9326 screenshot /tmp/debug.png',
            'sudo -u root agent-browser --cdp 9326 screenshot /tmp/debug.png',
            'parallel agent-browser --cdp 9326 screenshot /tmp/debug.png',
            String.raw`find . -exec agent-browser --cdp 9326 screenshot /tmp/debug.png \;`,
            String.raw`find . -execdir agent-browser --cdp 9326 screenshot /tmp/debug.png \;`,
        ]) {
            expect(evaluate(command), command).toMatchObject({
                ruleId: 'caxri-acceptance-raw-screenshot',
            });
        }
        expect(
            evaluate('agent-browser --cdp 9223 screenshot /tmp/debug.png', {
                acceptanceRuntimeExists: false,
            }),
        ).toBeNull();
        expect(
            evaluate(
                'bun run .agents/skills/acceptance/scripts/capture-renderer.ts screenshot --output .records/acceptance/run/round-1/assets/result.png',
            ),
        ).toBeNull();
    });

    test('allows screenshot text outside the agent-browser subcommand', () => {
        expect(evaluate('agent-browser --cdp 9326 get text screenshot')).toBeNull();
        expect(evaluate('agent-browser --cdp 9326 click "screenshot"')).toBeNull();
        expect(evaluate('agent-browser --cdp 9326 open https://example.com/screenshot')).toBeNull();
        expect(evaluate('agent-browser get text body | grep screenshot')).toBeNull();
        expect(evaluate('echo "agent-browser screenshot"')).toBeNull();
        expect(evaluate('agent-browser --session screenshot --cdp 9326 get url')).toBeNull();
        expect(evaluate('env -S echo agent-browser screenshot')).toBeNull();
        expect(evaluate("eval 'echo agent-browser screenshot'")).toBeNull();
        expect(evaluate('printf agent-browser | xargs echo screenshot')).toBeNull();
        expect(evaluate('time echo agent-browser screenshot')).toBeNull();
        expect(evaluate('command -v agent-browser screenshot')).toBeNull();
        expect(evaluate('nohup --help agent-browser screenshot')).toBeNull();
        expect(evaluate('setsid --help agent-browser screenshot')).toBeNull();
        expect(evaluate('sudo --version agent-browser screenshot')).toBeNull();
        expect(evaluate(String.raw`find . -exec echo agent-browser screenshot \;`)).toBeNull();
        expect(
            evaluate("agent-browser --cdp 9326 eval --stdin <<'EOF'\nscreenshot\nEOF"),
        ).toBeNull();
        expect(
            evaluate(
                "agent-browser --cdp 9326 eval --stdin <<'EOF'\nagent-browser screenshot\nEOF",
            ),
        ).toBeNull();
    });

    test('does not treat malformed or stale runtime receipts as active ownership', async () => {
        const directory = await mkdtemp(path.join(tmpdir(), 'caxri-project-hook-'));
        try {
            const runtimePath = path.join(directory, 'runtime.json');
            await writeFile(runtimePath, '{invalid json');
            await expect(isOwnedAcceptanceRuntime(runtimePath)).resolves.toBe(false);

            await writeFile(
                runtimePath,
                JSON.stringify({
                    cdpUrl: 'http://127.0.0.1:9326',
                    electronIdentity: null,
                    electronPid: null,
                    launcherIdentity: 'stale launcher',
                    launcherPid: 2_147_483_647,
                    ownedProcesses: [],
                    ownedUserData: true,
                    port: 9326,
                    projectRoot,
                    startedAt: '2026-08-28T00:00:00.000Z',
                    testRootPath: path.join(directory, 'project'),
                    userDataDir: path.join(directory, 'profile'),
                }),
            );
            await expect(isOwnedAcceptanceRuntime(runtimePath)).resolves.toBe(false);
        } finally {
            await rm(directory, { recursive: true });
        }
    });

    test('allows only the planned git worktree add into the managed directory', () => {
        for (const command of [
            'cd /tmp/caxri && git -C /tmp/caxri worktree add ../x main',
            'git worktree add -b docs/x ../caxri-worktrees/x/nested origin/main',
            'git worktree add -b docs/x /tmp/caxri-worktrees/ok origin/main && git worktree add ../x',
            'git -c core.hooksPath=/dev/null worktree add ../x',
            'bash -lc "git worktree add ../x"',
            'echo $(git worktree add ../x)',
        ]) {
            expect(evaluate(command, { acceptanceRuntimeExists: false })).toMatchObject({
                ruleId: 'caxri-raw-worktree-add',
            });
        }
        expect(
            evaluate('git worktree add -b docs/x /tmp/caxri-worktrees/x origin/main', {
                acceptanceRuntimeExists: false,
                managedWorktreeParent: '/tmp/other-worktrees',
            }),
        ).toMatchObject({ ruleId: 'caxri-raw-worktree-add' });
        for (const command of [
            'git worktree add -b docs/x ../caxri-worktrees/x origin/main',
            "git worktree add --lock --reason 'agent task' -b docs/x /tmp/caxri-worktrees/x origin/main",
            'git -C /tmp worktree add caxri-worktrees/x docs/x',
            'bun run .agents/skills/switch-worktree/scripts/switch-worktree.ts plan fix/x',
            'git worktree list --porcelain',
            'git worktree prune',
            "grep -rn 'git worktree add' .agents",
            'git log --grep "worktree add"',
        ]) {
            expect(evaluate(command, { acceptanceRuntimeExists: false })).toBeNull();
        }
        expect(
            evaluate('git worktree add ../x', {
                acceptanceRuntimeExists: false,
                cwd: '/tmp/other',
            }),
        ).toBeNull();
    });

    test('exposes a harmless command that proves the project hook is active', () => {
        expect(evaluate('caxri-acceptance-hook-self-test')).toMatchObject({
            ruleId: 'caxri-acceptance-hook-self-test',
        });
    });

    test('does not probe unrelated commands and denies guarded commands when ownership is unknown', async () => {
        const unavailableProbe = vi.fn(() =>
            Promise.reject(new Error('process probe unavailable')),
        );
        await expect(
            runPreToolUse(
                {
                    cwd: path.resolve(import.meta.dirname, '../../../..'),
                    hook_event_name: 'PreToolUse',
                    tool_input: { command: 'git status --short' },
                },
                unavailableProbe,
            ),
        ).resolves.toBe('');
        expect(unavailableProbe).not.toHaveBeenCalled();

        await expect(
            runPreToolUse(
                {
                    cwd: path.resolve(import.meta.dirname, '../../../..'),
                    hook_event_name: 'PreToolUse',
                    tool_input: { command: 'agent-browser get text body | grep screenshot' },
                },
                unavailableProbe,
            ),
        ).resolves.toBe('');
        expect(unavailableProbe).not.toHaveBeenCalled();

        const denied = await runPreToolUse(
            {
                cwd: path.resolve(import.meta.dirname, '../../../..'),
                hook_event_name: 'PreToolUse',
                tool_input: { command: 'agent-browser --cdp 9326 --pin-tab get url' },
            },
            unavailableProbe,
        );
        expect(unavailableProbe).toHaveBeenCalledOnce();
        expect(JSON.parse(denied)).toMatchObject({
            hookSpecificOutput: {
                permissionDecision: 'deny',
            },
        });
        expect(denied).toContain('caxri-acceptance-pin-tab');
    });

    test('fails the hook process when its input cannot be evaluated', () => {
        const hookPath = path.resolve(import.meta.dirname, 'pre-tool-use.ts');
        const result = spawnSync('bun', ['run', hookPath], {
            encoding: 'utf8',
            input: '{invalid json',
        });

        expect(result.status).toBe(1);
        expect(result.stderr).toContain('Caxri PreToolUse hook failed');
    });

    test('runs in a checkout without installed dependencies', async () => {
        const temporaryDirectory = await mkdtemp(path.join(tmpdir(), 'caxri-hook-no-deps-'));
        const checkout = await realpath(temporaryDirectory);
        try {
            // Copy only the hook's own sources, so any workspace import fails to resolve.
            const scriptDirectory = path.join(checkout, '.agents/skills/acceptance/scripts');
            await mkdir(scriptDirectory, { recursive: true });
            await Promise.all(
                ['pre-tool-use.ts', 'shell-command.ts'].map((file) =>
                    copyFile(
                        path.join(import.meta.dirname, file),
                        path.join(scriptDirectory, file),
                    ),
                ),
            );
            const hookPath = path.join(scriptDirectory, 'pre-tool-use.ts');
            const runHook = (command: string) =>
                spawnSync('bun', ['run', hookPath], {
                    cwd: checkout,
                    encoding: 'utf8',
                    input: JSON.stringify({
                        cwd: checkout,
                        hook_event_name: 'PreToolUse',
                        tool_input: { command },
                    }),
                });

            const ordinary = runHook('git status --short');
            expect(ordinary.status).toBe(0);
            expect(ordinary.stdout).toBe('');
            const guarded = runHook('agent-browser --cdp 9326 --pin-tab get url');
            expect(guarded.status).toBe(0);
            expect(guarded.stdout).toBe('');
            const selfTest = runHook('caxri-acceptance-hook-self-test');
            expect(selfTest.status).toBe(0);
            expect(selfTest.stdout).toContain('caxri-acceptance-hook-self-test');

            // A receipt whose ownership cannot be loaded still denies the guarded command.
            await mkdir(path.join(checkout, '.records/acceptance'), { recursive: true });
            await writeFile(path.join(checkout, '.records/acceptance/runtime.json'), '{}');
            const unknownOwnership = runHook('agent-browser --cdp 9326 --pin-tab get url');
            expect(unknownOwnership.status).toBe(0);
            expect(unknownOwnership.stdout).toContain('caxri-acceptance-pin-tab');
        } finally {
            await rm(checkout, { recursive: true });
        }
    });

    test('does not apply the Caxri project policy outside the repository', () => {
        expect(
            evaluate('agent-browser --pin-tab --cdp 9326 get url', {
                cwd: '/tmp/lobehub-cloud',
            }),
        ).toBeNull();
    });

    test('resolves symmetric primary and managed-worktree ownership for runtime receipts', async () => {
        expect(
            evaluate('caxri-acceptance-hook-self-test', {
                cwd: '/Users/me/code/caxri',
                projectRoot: '/Users/me/code/caxri-worktrees/fix-123',
            }),
        ).toMatchObject({ ruleId: 'caxri-acceptance-hook-self-test' });
        expect(
            resolveOwningCheckoutRoot(
                '/Users/me/code/caxri-worktrees/fix-123/apps/desktop',
                '/Users/me/code/caxri',
            ),
        ).toBe('/Users/me/code/caxri-worktrees/fix-123');

        const repoRoot = path.resolve(import.meta.dirname, '../../../..');
        const primaryRoot = path.basename(path.dirname(repoRoot)).endsWith('-worktrees')
            ? path.join(
                  path.dirname(path.dirname(repoRoot)),
                  path.basename(path.dirname(repoRoot)).slice(0, -'-worktrees'.length),
              )
            : repoRoot;
        const sampleWorktree = path.join(
            path.dirname(primaryRoot),
            `${path.basename(primaryRoot)}-worktrees`,
            'feat-sample-checkout',
        );
        const runtimeProbe = vi.fn<(runtimePath?: string) => Promise<boolean>>(() =>
            Promise.resolve(true),
        );
        const denied = await runPreToolUse(
            {
                cwd: path.join(sampleWorktree, 'apps'),
                hook_event_name: 'PreToolUse',
                tool_input: { command: 'agent-browser --cdp 9326 --pin-tab get url' },
            },
            runtimeProbe,
        );
        expect(runtimeProbe).toHaveBeenCalledWith(
            path.join(sampleWorktree, '.records/acceptance/runtime.json'),
        );
        expect(denied).toContain('caxri-acceptance-pin-tab');
    });

    test('resolves a relative tool workdir from the session cwd', () => {
        expect(
            resolveCommandCwd({
                cwd: path.join(projectRoot, 'apps'),
                tool_input: { workdir: '../packages' },
            }),
        ).toBe(path.join(projectRoot, 'packages'));
    });

    test('speaks strict protojson for Antigravity run_command PreToolUse payloads', async () => {
        const repoRoot = path.resolve(import.meta.dirname, '../../../..');
        await expect(
            runPreToolUse({
                cwd: repoRoot,
                hookEventName: 'PreToolUse',
                toolCall: {
                    args: { CommandLine: 'git status --short' },
                    id: 'toolu_allow',
                    name: 'run_command',
                },
            }),
        ).resolves.toBe('{}');

        const denied = await runPreToolUse({
            cwd: repoRoot,
            hookEventName: 'PreToolUse',
            toolCall: {
                args: { CommandLine: 'caxri-acceptance-hook-self-test' },
                id: 'toolu_deny',
                name: 'run_command',
            },
        });
        expect(JSON.parse(denied)).toEqual({
            decision: 'deny',
            reason: 'The Caxri project PreToolUse hook is active. Rule: caxri-acceptance-hook-self-test.',
        });
    });

    test('blocks unmanaged Claude EnterWorktree and Agent worktree isolation while allowing switch-worktree checkouts', async () => {
        const repoRoot = path.resolve(import.meta.dirname, '../../../..');

        const deniedAgent = await runPreToolUse({
            cwd: repoRoot,
            hook_event_name: 'PreToolUse',
            tool_input: { isolation: 'worktree', prompt: 'audit' },
            tool_name: 'Agent',
        });
        expect(JSON.parse(deniedAgent)).toMatchObject({
            hookSpecificOutput: { permissionDecision: 'deny' },
        });
        expect(deniedAgent).toContain('caxri-unmanaged-agent-worktree');

        await expect(
            runPreToolUse({
                cwd: repoRoot,
                hook_event_name: 'PreToolUse',
                tool_input: { prompt: 'audit' },
                tool_name: 'Agent',
            }),
        ).resolves.toBe('');

        const deniedMissingPath = await runPreToolUse({
            cwd: repoRoot,
            hook_event_name: 'PreToolUse',
            tool_input: { name: 'unmanaged' },
            tool_name: 'EnterWorktree',
        });
        expect(deniedMissingPath).toContain('caxri-unmanaged-enter-worktree');

        const sandboxTemporary = await mkdtemp(path.join(tmpdir(), 'caxri-enter-worktree-'));
        const sandbox = await realpath(sandboxTemporary);
        try {
            const primary = path.join(sandbox, 'repo');
            const managedParent = path.join(sandbox, 'repo-worktrees');
            const managedCheckout = path.join(managedParent, 'feat-managed-12345678');
            const claudeUnmanaged = path.join(primary, '.claude', 'worktrees', 'unmanaged');
            await mkdir(primary, { recursive: true });
            await mkdir(managedParent, { recursive: true });
            spawnSync('git', ['init', '-b', 'main'], { cwd: primary, stdio: 'ignore' });
            spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: primary });
            spawnSync('git', ['config', 'user.name', 'Test'], { cwd: primary });
            await writeFile(path.join(primary, 'README.md'), '# fixture\n');
            spawnSync('git', ['add', 'README.md'], { cwd: primary });
            spawnSync('git', ['commit', '-m', 'init'], { cwd: primary, stdio: 'ignore' });

            spawnSync('git', ['worktree', 'add', '-b', 'feat/managed', managedCheckout], {
                cwd: primary,
                stdio: 'ignore',
            });
            spawnSync('git', ['worktree', 'add', '-b', 'feat/unmanaged', claudeUnmanaged], {
                cwd: primary,
                stdio: 'ignore',
            });

            await expect(isManagedEnterWorktreeTarget(primary, claudeUnmanaged)).resolves.toBe(
                false,
            );
            // Even under `<primary>-worktrees`, a checkout without `switch-worktree create`'s identity is rejected.
            await expect(isManagedEnterWorktreeTarget(primary, managedCheckout)).resolves.toBe(
                false,
            );

            const identityOutput = spawnSync(
                'git',
                ['rev-parse', '--path-format=absolute', '--git-path', 'caxri-worktree-id'],
                { cwd: managedCheckout, encoding: 'utf8' },
            ).stdout.trim();
            await writeFile(identityOutput, '550e8400-e29b-41d4-a716-446655440000\n', 'utf8');
            await expect(isManagedEnterWorktreeTarget(primary, managedCheckout)).resolves.toBe(
                true,
            );
            const nestedPath = path.join(managedCheckout, 'subdir');
            await expect(isManagedEnterWorktreeTarget(primary, nestedPath)).resolves.toBe(false);
        } finally {
            await rm(sandbox, { force: true, recursive: true });
        }
    });
});
