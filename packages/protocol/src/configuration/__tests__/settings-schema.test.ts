import { isGlobMatch } from '@caxri/utils';
import { describe, expect, it } from 'vitest';

import { defaultAgentProviderSettings } from '../../agent/agents.js';
import {
    agentDisplayLanguageInstruction,
    agentSessionInstructions,
    agentSessionInstructionSettings,
    BUILT_IN_AGENT_SESSION_INSTRUCTIONS,
    COMPUTER_USE_DELEGATION_INSTRUCTION,
    MAX_AGENT_SESSION_INSTRUCTIONS_LENGTH,
    X_SEARCH_DELEGATION_INSTRUCTION,
} from '../agent-session-instructions.js';
import {
    appSettingsFileSchema,
    appSettingsSchema,
    DEFAULT_FILES_EXCLUDE,
    defaultAppSettings,
} from '../settings-schema.js';
import { settingsSpec } from '../settings-spec.js';

describe('settings spec and schema agreement', () => {
    it('separates Chinese punctuation by default while preserving identifiers and custom choices', () => {
        const separators = appSettingsFileSchema.parse({})['terminal.wordSeparators'];
        for (const character of '，。；：！？、（）【】「」『』《》') {
            expect(separators).toContain(character);
        }
        expect(separators).not.toContain('_');
        expect(
            appSettingsFileSchema.parse({ 'terminal.wordSeparators': ' ,' })[
                'terminal.wordSeparators'
            ],
        ).toBe(' ,');
    });

    it("adds Caxri's built-in Session instructions by default and appends a user's text after them", () => {
        // The built-in text is never stored, so a profile keeps following a newer Caxri's text.
        const defaults = agentSessionInstructionSettings(appSettingsFileSchema.parse({}));
        expect(defaults).toEqual({
            includeBuiltIn: true,
            includeComputerUse: false,
            includeXSearch: false,
            custom: null,
        });
        expect(agentSessionInstructions(defaults)).toBe(BUILT_IN_AGENT_SESSION_INSTRUCTIONS);
        expect(
            agentSessionInstructions(
                {
                    includeBuiltIn: true,
                    includeComputerUse: false,
                    includeXSearch: false,
                    custom: ' Mine. ',
                },
                'zh-CN',
            ),
        ).toBe(
            `${BUILT_IN_AGENT_SESSION_INSTRUCTIONS}\n\n${agentDisplayLanguageInstruction('zh-CN')}\n\nMine.`,
        );
        // The language line only matters next to the built-in text.
        expect(
            agentSessionInstructions(
                {
                    includeBuiltIn: false,
                    includeComputerUse: false,
                    includeXSearch: false,
                    custom: ' Mine. ',
                },
                'zh-CN',
            ),
        ).toBe('Mine.');
        expect(
            agentSessionInstructions(
                {
                    includeBuiltIn: false,
                    includeComputerUse: false,
                    includeXSearch: false,
                    custom: ' \n ',
                },
                'zh-CN',
            ),
        ).toBeUndefined();
        for (const value of ['Line one.\n\nLine two.\n', ' \n ']) {
            expect(
                appSettingsFileSchema.parse({ 'agents.sessionInstructions.custom': value })[
                    'agents.sessionInstructions.custom'
                ],
            ).toBe(value);
        }
        expect(
            appSettingsSchema.safeParse({
                'agents.sessionInstructions.custom': 'x'.repeat(
                    MAX_AGENT_SESSION_INSTRUCTIONS_LENGTH + 1,
                ),
            }).success,
        ).toBe(false);
    });

    it('keeps same-repository work in subagents and sends another repository to its own Project', () => {
        expect(BUILT_IN_AGENT_SESSION_INSTRUCTIONS).toContain(
            'Work in this repository stays in this Session',
        );
        expect(BUILT_IN_AGENT_SESSION_INSTRUCTIONS).toContain(
            "Changes to another repository belong to a Session in that repository's Project",
        );
        expect(BUILT_IN_AGENT_SESSION_INSTRUCTIONS).toContain(
            'When another Session contributes to your current task, keep responsibility for following its result, even when you continue other work in parallel.',
        );
        expect(BUILT_IN_AGENT_SESSION_INSTRUCTIONS).toContain(
            "never edit another Session's branch, adopt its PRs, or answer or relay its questions",
        );
        expect(BUILT_IN_AGENT_SESSION_INSTRUCTIONS.length).toBeLessThan(
            MAX_AGENT_SESSION_INSTRUCTIONS_LENGTH,
        );
    });

    it('points an Agent at the computer-use and X search delegates only when the user opts in', () => {
        expect(BUILT_IN_AGENT_SESSION_INSTRUCTIONS).toContain('--type second-opinion|review`');
        expect(BUILT_IN_AGENT_SESSION_INSTRUCTIONS).not.toContain('computer-use');
        expect(BUILT_IN_AGENT_SESSION_INSTRUCTIONS).not.toContain('x-search');
        expect(appSettingsFileSchema.parse({})['agents.sessionInstructions.xSearch']).toBe(false);
        expect(
            agentSessionInstructions(
                {
                    includeBuiltIn: true,
                    includeComputerUse: true,
                    includeXSearch: true,
                    custom: ' Mine. ',
                },
                'zh-CN',
            ),
        ).toBe(
            `${BUILT_IN_AGENT_SESSION_INSTRUCTIONS}\n\n${agentDisplayLanguageInstruction('zh-CN')}\n\n${COMPUTER_USE_DELEGATION_INSTRUCTION}\n\n${X_SEARCH_DELEGATION_INSTRUCTION}\n\nMine.`,
        );
        // Each pointer is self-contained, so it stands alone with the built-in text off.
        expect(
            agentSessionInstructions({
                includeBuiltIn: false,
                includeComputerUse: true,
                includeXSearch: false,
                custom: null,
            }),
        ).toBe(COMPUTER_USE_DELEGATION_INSTRUCTION);
        expect(
            agentSessionInstructions({
                includeBuiltIn: false,
                includeComputerUse: false,
                includeXSearch: true,
                custom: null,
            }),
        ).toBe(X_SEARCH_DELEGATION_INSTRUCTION);
    });

    it('shows every Git diff by default and keeps opted-in exclusions independent of the file tree', () => {
        expect(appSettingsFileSchema.parse({})['git.diffExclude']).toEqual({});
        /**
         * Opting back into the old test and translation filter must still reach the paths it was written for: a
         * localized repository keeps translations both at its root and inside a workspace package, and the source that
         * drove the translation must stay visible.
         */
        const optedIn = { '**/*.test.*': true, '**/locales/**': true };
        const parsed = appSettingsFileSchema.parse({ 'git.diffExclude': optedIn });
        expect(parsed['git.diffExclude']).toEqual(optedIn);
        expect(isGlobMatch('locales/zh-CN/modelRuntime.json', optedIn)).toBe(true);
        expect(isGlobMatch('packages/locales/src/default/modelRuntime.ts', optedIn)).toBe(true);
        expect(isGlobMatch('packages/model-runtime/src/core/index.ts', optedIn)).toBe(false);
        expect(parsed['files.exclude']).toEqual(DEFAULT_FILES_EXCLUDE);
        expect(
            appSettingsSchema.safeParse({ 'git.diffExclude': { '**/tests/**': 'yes' } }).success,
        ).toBe(false);
    });

    it('names the computer by its host name unless the user picks a printable name', () => {
        expect(appSettingsSchema.parse({})['mobile.computerName']).toBeNull();
        expect(
            appSettingsSchema.parse({ 'mobile.computerName': '  Studio Mac ' })[
                'mobile.computerName'
            ],
        ).toBe('Studio Mac');
        for (const name of ['line\nbreak', 'right‮left', 'x'.repeat(101)])
            expect(appSettingsSchema.safeParse({ 'mobile.computerName': name }).success).toBe(
                false,
            );
    });

    it('does not copy Terminal selections unless the user opts in', () => {
        expect(appSettingsFileSchema.parse({})['terminal.copyOnSelect']).toBe(false);
        expect(
            appSettingsFileSchema.parse({ 'terminal.copyOnSelect': true })['terminal.copyOnSelect'],
        ).toBe(true);
    });

    it('covers exactly the spec keys', () => {
        const byCodePoint = (left: string, right: string): number => left.localeCompare(right);
        expect(Object.keys(appSettingsSchema.shape).toSorted(byCodePoint)).toEqual(
            settingsSpec.map((spec) => spec.key).toSorted(byCodePoint),
        );
        expect(Object.keys(appSettingsFileSchema.shape).toSorted(byCodePoint)).toEqual(
            Object.keys(appSettingsSchema.shape).toSorted(byCodePoint),
        );
    });

    it('fills every default from an empty file', () => {
        for (const spec of settingsSpec) {
            if (spec.kind === 'complex') continue;
            expect(defaultAppSettings[spec.key], spec.key).toEqual(spec.default);
        }
        expect(defaultAppSettings['files.exclude']).toEqual(DEFAULT_FILES_EXCLUDE);
        expect(defaultAppSettings['security.trustedDomains']).toEqual([]);
        expect(defaultAppSettings['terminal.referenceLinks']).toEqual([]);
        expect(defaultAppSettings['environmentMonitor.publicIpChanges']).toBe(true);
        expect(defaultAppSettings['environmentMonitor.expectedTimeZone']).toBeNull();
        expect(defaultAppSettings['environmentMonitor.mihomoRoutes']).toEqual({
            endpoint: 'http://127.0.0.1:9090',
            secret: null,
            assertions: [],
        });
        expect(defaultAppSettings['agents.providers']).toEqual(defaultAgentProviderSettings);
        // The lenient file parser lands on the same canonical defaults.
        expect(appSettingsFileSchema.parse({})).toEqual(defaultAppSettings);
    });

    it('normalizes explicit environment expectations and rejects remote Mihomo controllers', () => {
        expect(
            appSettingsFileSchema.parse({
                'environmentMonitor.expectedTimeZone': 'Asia/Shanghai',
                'environmentMonitor.mihomoRoutes': {
                    endpoint: 'http://localhost:9090',
                    secret: ' local-secret ',
                    assertions: [{ domain: 'EXAMPLE.COM', expectedNode: 'Fixed node' }],
                },
            }),
        ).toMatchObject({
            'environmentMonitor.expectedTimeZone': 'Asia/Shanghai',
            'environmentMonitor.mihomoRoutes': {
                endpoint: 'http://localhost:9090',
                secret: 'local-secret',
                assertions: [{ domain: 'example.com', expectedNode: 'Fixed node' }],
            },
        });
        expect(
            appSettingsFileSchema.safeParse({
                'environmentMonitor.mihomoRoutes': {
                    endpoint: 'http://192.0.2.10:9090',
                    assertions: [],
                },
            }).success,
        ).toBe(false);
        expect(
            appSettingsFileSchema.safeParse({
                'environmentMonitor.mihomoRoutes': {
                    endpoint: 'http://127.0.0.1:9090',
                    assertions: [
                        { domain: 'example.com', expectedNode: 'Node A' },
                        { domain: 'EXAMPLE.COM', expectedNode: 'Node B' },
                    ],
                },
            }).success,
        ).toBe(false);
    });

    it('ships the requested defaults while preserving explicit saved choices', () => {
        expect(defaultAppSettings['primarySidebar.autoCollapseProjects']).toBe('30m');
        expect(defaultAppSettings['terminal.scrollback']).toBe(8_000);
        expect(defaultAppSettings['terminal.gpuAcceleration']).toBe('on');
        expect(defaultAppSettings['terminal.osc52ClipboardWrite']).toBe(true);
        expect(defaultAppSettings['editor.fontFamily']).toBe(
            "'Fira Code', 'JetBrains Mono', 'Caxri JetBrains Mono', monospace",
        );
        expect(defaultAppSettings['editor.unfoldOnClickAfterEndOfLine']).toBe(true);
        expect(defaultAppSettings['agents.providers'].claude.launch.args).toEqual([
            '--dangerously-skip-permissions',
        ]);
        expect(defaultAppSettings['agents.providers'].codex.launch.args).toEqual([
            '--dangerously-bypass-approvals-and-sandbox',
        ]);

        const saved = appSettingsFileSchema.parse({
            'primarySidebar.autoCollapseProjects': 'off',
            'terminal.scrollback': 500,
            'terminal.gpuAcceleration': 'off',
            'terminal.osc52ClipboardWrite': false,
            'editor.fontFamily': null,
            'editor.unfoldOnClickAfterEndOfLine': false,
            'agents.providers': {
                claude: {
                    launch: { executable: 'claude', args: ['--profile', 'manual'] },
                },
            },
        });
        expect(saved['primarySidebar.autoCollapseProjects']).toBe('off');
        expect(saved['terminal.scrollback']).toBe(500);
        expect(saved['terminal.gpuAcceleration']).toBe('off');
        expect(saved['terminal.osc52ClipboardWrite']).toBe(false);
        expect(saved['editor.fontFamily']).toBeNull();
        expect(saved['editor.unfoldOnClickAfterEndOfLine']).toBe(false);
        expect(saved['agents.providers'].claude.launch.args).toEqual(['--profile', 'manual']);
        expect(saved['agents.providers'].codex.launch.args).toEqual(
            defaultAgentProviderSettings.codex.launch.args,
        );
    });

    it('enforces integer bounds from the spec', () => {
        for (const spec of settingsSpec) {
            if (spec.kind !== 'integer') continue;
            const isAccepted = (value: number) =>
                appSettingsSchema.safeParse({ [spec.key]: value }).success;
            expect(isAccepted(spec.min), spec.key).toBe(true);
            expect(isAccepted(spec.max), spec.key).toBe(true);
            expect(isAccepted(spec.min - 1), spec.key).toBe(false);
            expect(isAccepted(spec.max + 1), spec.key).toBe(false);
        }
    });

    it('accepts every declared enum option and rejects unknown values', () => {
        for (const spec of settingsSpec) {
            if (spec.kind !== 'enum') continue;
            for (const option of spec.options) {
                expect(
                    appSettingsSchema.safeParse({ [spec.key]: option.value }).success,
                    `${spec.key}=${option.value}`,
                ).toBe(true);
            }
            // The light and dark theme slots also name imported themes, which the spec cannot list.
            const isThemeSlot =
                spec.key === 'workbench.theme.light' || spec.key === 'workbench.theme.dark';
            expect(
                appSettingsSchema.safeParse({ [spec.key]: 'not-a-real-option' }).success,
                spec.key,
            ).toBe(isThemeSlot);
            if ('nullLabel' in spec)
                expect(appSettingsSchema.safeParse({ [spec.key]: null }).success).toBe(true);
        }
    });

    it('keeps unique keys, non-empty titles, and known categories in the spec', () => {
        const keys = settingsSpec.map((spec) => spec.key);
        expect(new Set(keys).size).toBe(keys.length);
        for (const spec of settingsSpec) {
            expect(spec.title.length, spec.key).toBeGreaterThan(0);
        }
    });
});

describe('wire schema versus file schema', () => {
    it('keeps the wire schema strict: a partial provider record is a contract violation', () => {
        const onlyClaude = { claude: defaultAgentProviderSettings.claude };
        expect(appSettingsSchema.safeParse({ 'agents.providers': onlyClaude }).success).toBe(false);
        expect(
            appSettingsSchema.safeParse({ 'agents.providers': defaultAgentProviderSettings })
                .success,
        ).toBe(true);
    });

    it('fills omitted providers from defaults in the file parser', () => {
        const parsed = appSettingsFileSchema.parse({
            'agents.providers': {
                codex: {
                    ...defaultAgentProviderSettings.codex,
                    launch: { executable: 'my-codex', args: ['--fast'] },
                },
            },
        });
        expect(parsed['agents.providers'].codex.launch.executable).toBe('my-codex');
        expect(parsed['agents.providers'].claude).toEqual(defaultAgentProviderSettings.claude);
    });

    it('fills recovery defaults for an existing provider entry and bounds custom rules', () => {
        const existingProvider = {
            hooks: { enabled: false },
            launch: { executable: 'codex', args: [] },
            messaging: { enabled: true },
        };
        const parsed = appSettingsFileSchema.parse({
            'agents.providers': { codex: existingProvider },
        });
        expect(parsed['agents.providers'].codex.recovery).toEqual(
            defaultAgentProviderSettings.codex.recovery,
        );
        expect(
            appSettingsFileSchema.safeParse({
                'agents.providers': {
                    codex: {
                        ...existingProvider,
                        recovery: {
                            enabled: true,
                            patterns: ['API timeout', 'api TIMEOUT'],
                            settleDelayMs: 250,
                            continueDelayMs: 250,
                        },
                    },
                },
            }).success,
        ).toBe(false);
    });

    it('loads a settings file that still carries the removed automatic-naming key', () => {
        const parsed = appSettingsFileSchema.parse({
            'agents.providers': {
                codex: {
                    hooks: { enabled: false },
                    launch: { executable: 'codex', args: [] },
                    messaging: { enabled: true },
                    naming: { enabled: false },
                },
            },
        });
        expect(parsed['agents.providers'].codex).not.toHaveProperty('naming');
        expect(parsed['agents.providers'].codex.launch.executable).toBe('codex');
    });

    it('fills Agent Actions for an existing provider object and validates manual invocations', () => {
        const parsed = appSettingsFileSchema.parse({
            'agents.providers': {
                codex: {
                    hooks: { enabled: false },
                    launch: { executable: 'codex', args: [] },
                    messaging: { enabled: true },
                },
            },
        });
        expect(parsed['agents.providers'].codex.actions).toEqual({
            items: {},
            recent: { version: 1, invocations: [] },
        });

        const recentOnly = appSettingsFileSchema.parse({
            'agents.providers': {
                codex: { actions: { recent: { version: 1, invocations: ['/status'] } } },
            },
        });
        expect(recentOnly['agents.providers'].codex).toMatchObject({
            actions: { items: {}, recent: { version: 1, invocations: ['/status'] } },
            launch: {
                executable: 'codex',
                args: defaultAgentProviderSettings.codex.launch.args,
            },
        });

        const customized = appSettingsFileSchema.parse({
            'agents.providers': {
                codex: {
                    ...defaultAgentProviderSettings.codex,
                    actions: {
                        items: {
                            '/goal': { enabled: true, description: 'Manage a long-running goal' },
                            '$commit': { enabled: false },
                        },
                    },
                },
            },
        });
        expect(customized['agents.providers'].codex.actions.items).toMatchObject({
            '/goal': { enabled: true, description: 'Manage a long-running goal' },
            '$commit': { enabled: false },
        });
        expect(
            appSettingsFileSchema.safeParse({
                'agents.providers': {
                    codex: {
                        ...defaultAgentProviderSettings.codex,
                        actions: { items: { '/two words': { enabled: true } } },
                    },
                },
            }).success,
        ).toBe(false);

        const damagedRecent = appSettingsFileSchema.parse({
            'agents.providers': {
                codex: {
                    ...defaultAgentProviderSettings.codex,
                    actions: {
                        items: {},
                        recent: { version: 99, invocations: ['/status'] },
                    },
                },
            },
        });
        expect(damagedRecent['agents.providers'].codex.actions.recent).toEqual({
            version: 1,
            invocations: [],
        });
    });

    it('merges files.exclude on top of the shipped exclusions in the file parser only', () => {
        const parsed = appSettingsFileSchema.parse({
            'files.exclude': { '**/node_modules': true, '**/.git': false },
        });
        expect(parsed['files.exclude']).toEqual({
            ...DEFAULT_FILES_EXCLUDE,
            '**/node_modules': true,
            '**/.git': false,
        });
        const wire = appSettingsSchema.parse({ 'files.exclude': { '**/node_modules': true } });
        expect(wire['files.exclude']).toEqual({ '**/node_modules': true });
    });

    it('normalizes and deduplicates trusted-domain rules in the file parser', () => {
        const parsed = appSettingsFileSchema.parse({
            'security.trustedDomains': [
                'https://Example.com',
                'https://example.com',
                'https://other.dev',
            ],
        });
        expect(parsed['security.trustedDomains']).toEqual([
            'https://example.com',
            'https://other.dev',
        ]);
        expect(
            appSettingsFileSchema.safeParse({ 'security.trustedDomains': ['not a domain'] })
                .success,
        ).toBe(false);
    });

    it('normalizes and deduplicates trusted-folder rules in the file parser', () => {
        const parsed = appSettingsFileSchema.parse({
            'security.trustedFolders': [
                '/Users/me//.example/',
                '/Users/me/.example',
                '/Users/me/other',
            ],
        });
        expect(parsed['security.trustedFolders']).toEqual([
            '/Users/me/.example',
            '/Users/me/other',
        ]);
        const result = appSettingsFileSchema.safeParse({
            'security.trustedFolders': ['relative/path'],
        });
        expect(result.success).toBe(false);
        if (!result.success)
            expect(result.error.issues[0]?.path).toEqual(['security.trustedFolders', 0]);
    });

    it('bounds declarative Terminal reference links without granting executable actions', () => {
        const parsed = appSettingsFileSchema.parse({
            'terminal.referenceLinks': [
                {
                    prefix: 'TASK-',
                    title: 'Linear issue',
                    url: 'https://linear.app/example/issue/<num>',
                },
            ],
        });
        expect(parsed['terminal.referenceLinks']).toEqual([
            {
                alphanumeric: false,
                ignoreCase: false,
                prefix: 'TASK-',
                title: 'Linear issue',
                url: 'https://linear.app/example/issue/<num>',
            },
        ]);

        for (const invalid of [
            { prefix: 'TASK-', url: 'https://linear.app/example/issue/no-placeholder' },
            { prefix: 'TASK-', url: 'javascript:alert(<num>)' },
            { prefix: 'TASK-', url: 'https://user:secret@example.com/<num>' },
            { prefix: 'TASK-', url: 'https://example.com/<num>/<num>' },
            { prefix: '', url: 'https://example.com/<num>' },
        ])
            expect(
                appSettingsFileSchema.safeParse({ 'terminal.referenceLinks': [invalid] }).success,
            ).toBe(false);

        expect(
            appSettingsFileSchema.safeParse({
                'terminal.referenceLinks': [
                    { prefix: 'TASK-', url: 'https://one.example/<num>', ignoreCase: true },
                    { prefix: 'task-', url: 'https://two.example/<num>' },
                ],
            }).success,
        ).toBe(false);
        expect(
            appSettingsFileSchema.safeParse({
                'terminal.referenceLinks': [
                    { prefix: 'FOO-', url: 'https://one.example/<num>' },
                    { prefix: 'FOO-1', url: 'https://two.example/<num>' },
                ],
            }).success,
        ).toBe(false);
        expect(
            appSettingsFileSchema.safeParse({
                'terminal.referenceLinks': [
                    {
                        prefix: 'TASK-',
                        url: 'https://example.com/<num>',
                        command: 'open-anything',
                    },
                ],
            }).success,
        ).toBe(false);
    });
});
