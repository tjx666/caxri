import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AgentChatModel } from '@caxri/protocol';
import { defaultAgentProviderSettings } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { CaxriDatabase } from '../../../db';
import {
    antigravityChoiceFromName,
    parseAntigravityModelsOutput,
    readAntigravityFileDefaults,
    writeAntigravityFileDefaults,
} from '../antigravity-defaults';
import { AgentChatDefaultsService } from '../chat-defaults';

/**
 * The shapes `agy` 1.5.14 reports: a Chat lists `model` values with plain names and one `thought_level` for all of
 * them, while `agy models` names a Gemini model once per level and a Claude model once.
 */
const models: AgentChatModel[] = [
    {
        id: 'gemini-3.8-flash',
        displayName: 'Gemini 3.8 Flash',
        efforts: ['low', 'medium', 'high'],
        defaultEffort: 'high',
    },
    {
        id: 'claude-sonnet-4-6',
        displayName: 'Claude Sonnet 4.6 (Thinking)',
        efforts: ['low', 'medium', 'high'],
        defaultEffort: 'high',
    },
];
const names = [
    'Gemini 3.8 Flash (Low)',
    'Gemini 3.8 Flash (Medium)',
    'Gemini 3.8 Flash (High)',
    'Claude Sonnet 4.6 (Thinking)',
];

async function temporaryDirectory(): Promise<string> {
    const created = await mkdtemp(join(tmpdir(), 'caxri-agy-defaults-'));
    const directory = await realpath(created);
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    return directory;
}

describe('Antigravity defaults', () => {
    it('reads a model name with or without its thinking level', () => {
        expect(antigravityChoiceFromName('Gemini 3.8 Flash (Medium)', models)).toEqual({
            model: 'gemini-3.8-flash',
            effort: 'medium',
        });
        expect(antigravityChoiceFromName('Claude Sonnet 4.6 (Thinking)', models)).toEqual({
            model: 'claude-sonnet-4-6',
        });
        expect(antigravityChoiceFromName('Retired Model (High)', models)).toEqual({});
        expect(antigravityChoiceFromName(undefined, models)).toEqual({});
    });

    it('writes the name agy lists and keeps every other key', async () => {
        const path = join(await temporaryDirectory(), 'settings.json');
        await writeFile(path, '{"trustedWorkspaces":["/work"],"model":"Gemini 3.8 Flash (High)"}');

        await writeAntigravityFileDefaults(path, models, names, { effort: 'low' });
        expect(await readAntigravityFileDefaults(path, models)).toEqual({
            model: 'gemini-3.8-flash',
            effort: 'low',
        });

        // A model agy lists once is saved under its plain name; its level cannot be saved.
        await writeAntigravityFileDefaults(path, models, names, { model: 'claude-sonnet-4-6' });
        const text = await readFile(path, 'utf8');
        expect(text).toBe(
            `${JSON.stringify({ trustedWorkspaces: ['/work'], model: 'Claude Sonnet 4.6 (Thinking)' }, null, 2)}\n`,
        );

        // A model change without an effort takes the model's own default level.
        await writeAntigravityFileDefaults(path, models, names, { model: 'gemini-3.8-flash' });
        expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({
            model: 'Gemini 3.8 Flash (High)',
        });

        await writeAntigravityFileDefaults(path, models, names, { model: null });
        expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ trustedWorkspaces: ['/work'] });
    });

    it('refuses a model agy does not name and a file that is not JSON', async () => {
        const path = join(await temporaryDirectory(), 'settings.json');
        await expect(
            writeAntigravityFileDefaults(path, models, [], { model: 'gemini-3.8-flash' }),
        ).rejects.toThrow("Antigravity's model list does not name Gemini 3.8 Flash");
        await writeFile(path, '{ broken');
        await expect(
            writeAntigravityFileDefaults(path, models, names, { model: null }),
        ).rejects.toThrow('not valid JSON');
        expect(await readFile(path, 'utf8')).toBe('{ broken');
    });

    it('keeps a model it does not recognize when only the level changes', async () => {
        const path = join(await temporaryDirectory(), 'settings.json');
        await writeFile(path, '{"model":"Future Model (High)"}');
        await expect(
            writeAntigravityFileDefaults(path, models, names, { effort: 'low' }),
        ).rejects.toThrow('Choose an Antigravity model before its level');
        expect(await readFile(path, 'utf8')).toBe('{"model":"Future Model (High)"}');
    });

    it('reads and writes through Settings with the names `agy models` prints', async () => {
        const directory = await temporaryDirectory();
        const stateDirectory = join(directory, '.gemini', 'antigravity-cli');
        await mkdir(stateDirectory, { recursive: true });
        const executable = join(directory, 'agy');
        const rows = names.map((name, index) => `model-${index}\t${name}`).join(String.raw`\n`);
        await writeFile(
            executable,
            `#!/bin/sh\n[ "$1" = models ] && printf 'Fetching models...\\n${rows}\\n'\n`,
        );
        await chmod(executable, 0o755);
        const database = new CaxriDatabase(join(directory, 'state.db'));
        onTestFinished(() => database.close());
        const service = new AgentChatDefaultsService({
            database,
            logger: { write: vi.fn() } as unknown as StructuredLogger,
            agentEnvironment: { homeDirectory: directory, variables: {} },
            launchSettings: (provider) => ({
                ...defaultAgentProviderSettings[provider].launch,
                args: [],
            }),
            resolveExecutable: () => Promise.resolve(executable),
            environment: () => Promise.resolve({}),
        });
        service.observeModels('antigravity', models);

        expect(
            await service.write('antigravity', { model: 'gemini-3.8-flash', effort: 'medium' }),
        ).toMatchObject({
            provider: 'antigravity',
            model: 'gemini-3.8-flash',
            effort: 'medium',
            overrides: [],
            models,
            file: '~/.gemini/antigravity-cli/settings.json',
        });
        const settings = await readFile(join(stateDirectory, 'settings.json'), 'utf8');
        expect(JSON.parse(settings)).toEqual({
            model: 'Gemini 3.8 Flash (Medium)',
        });
        expect(await service.resolve('antigravity')).toEqual({
            model: 'gemini-3.8-flash',
            effort: 'medium',
        });
    });

    it('parses agy models output into grouped models with efforts', () => {
        const parsed = parseAntigravityModelsOutput(
            [
                'Fetching available models...',
                'gemini-4-neon-high\tGemini 4 Neon (High)',
                'gemini-4-neon-low\tGemini 4 Neon (Low)',
                'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)',
                'gemini-pro-orchestrator\tOrchestrator (Carbon)',
            ].join('\n'),
        );
        expect(parsed).toEqual([
            {
                id: 'gemini-4-neon',
                displayName: 'Gemini 4 Neon',
                efforts: ['low', 'high', 'xhigh'],
            },
            {
                id: 'gemini-pro-orchestrator',
                displayName: 'Orchestrator (Carbon)',
                efforts: [],
            },
        ]);
    });

    it('reads and writes XHigh thinking level case-insensitively and strips ANSI from agy models', async () => {
        const neonModels: AgentChatModel[] = [
            {
                id: 'gemini-4-neon',
                displayName: 'Gemini Neon',
                efforts: ['low', 'medium', 'high', 'xhigh'],
                defaultEffort: 'high',
            },
        ];
        const neonNames = ['Gemini Neon (High)', 'Gemini Neon (XHigh)'];
        expect(antigravityChoiceFromName('Gemini Neon (XHigh)', neonModels)).toEqual({
            model: 'gemini-4-neon',
            effort: 'xhigh',
        });

        const path = join(await temporaryDirectory(), 'settings.json');
        await writeAntigravityFileDefaults(path, neonModels, neonNames, {
            model: 'gemini-4-neon',
            effort: 'xhigh',
        });
        expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
            model: 'Gemini Neon (XHigh)',
        });

        expect(
            parseAntigravityModelsOutput(
                '\u{1B}[2KFetching available models...\n\u{1B}[32mgemini-4-neon-xhigh\u{1B}[0m\tGemini Neon (XHigh)\n',
            ),
        ).toEqual([
            {
                id: 'gemini-4-neon',
                displayName: 'Gemini Neon',
                efforts: ['xhigh'],
            },
        ]);
    });

    it('reports --model and --effort launch args as overrides for Antigravity defaults', async () => {
        const directory = await temporaryDirectory();
        const database = new CaxriDatabase(join(directory, 'state.db'));
        onTestFinished(() => database.close());
        const service = new AgentChatDefaultsService({
            database,
            logger: { write: vi.fn() } as unknown as StructuredLogger,
            agentEnvironment: { homeDirectory: directory, variables: {} },
            launchSettings: (provider) => ({
                ...defaultAgentProviderSettings[provider].launch,
                args:
                    provider === 'antigravity'
                        ? ['--model', 'gemini-4-neon', '--effort=xhigh']
                        : [],
            }),
            resolveExecutable: () => Promise.resolve('/bin/agy'),
            environment: () => Promise.resolve({}),
            antigravity: {
                fingerprint: () => Promise.resolve('/bin/agy:1:1'),
                listModels: () => Promise.resolve(models),
            },
        });

        const reading = await service.read('antigravity');
        expect(reading.overrides).toEqual([
            { key: 'model', source: 'launchArgs', value: 'gemini-4-neon' },
            { key: 'effort', source: 'launchArgs', value: 'xhigh' },
        ]);
        expect(await service.resolve('antigravity')).toEqual({
            model: 'gemini-4-neon',
            effort: 'xhigh',
        });
    });

    it('refreshes Antigravity models when cache is empty, binary fingerprint changes, or prior probe failed', async () => {
        const directory = await temporaryDirectory();
        const database = new CaxriDatabase(join(directory, 'state.db'));
        onTestFinished(() => database.close());

        let currentFingerprint = '/bin/agy:100:1';
        let probeCalls = 0;
        let shouldFail = true;
        let probedModels: AgentChatModel[] = [
            { id: 'gemini-4-neon', displayName: 'Gemini 4 Neon', efforts: ['low', 'high'] },
        ];

        const service = new AgentChatDefaultsService({
            database,
            logger: { write: vi.fn() } as unknown as StructuredLogger,
            agentEnvironment: { homeDirectory: directory, variables: {} },
            launchSettings: (provider) => ({
                ...defaultAgentProviderSettings[provider].launch,
                args: [],
            }),
            resolveExecutable: () => Promise.resolve('/bin/agy'),
            environment: () => Promise.resolve({}),
            antigravity: {
                fingerprint: () => Promise.resolve(currentFingerprint),
                listModels: () => {
                    probeCalls += 1;
                    if (shouldFail) return Promise.reject(new Error('old agy'));
                    return Promise.resolve(probedModels);
                },
            },
        });

        // Failed probe leaves cache empty and does not pin the fingerprint.
        expect((await service.read('antigravity')).models).toEqual([]);
        expect(probeCalls).toBe(1);

        // Next read retries and caches the probed models.
        shouldFail = false;
        expect((await service.read('antigravity')).models).toEqual(probedModels);
        expect(probeCalls).toBe(2);

        // Unchanged binary fingerprint serves from cache without re-probing.
        expect((await service.read('antigravity')).models).toEqual(probedModels);
        expect(probeCalls).toBe(2);

        // Upgraded binary (new fingerprint) triggers a fresh probe immediately.
        currentFingerprint = '/bin/agy:200:2';
        probedModels = [
            { id: 'gemini-4-neon', displayName: 'Gemini 4 Neon', efforts: ['low', 'high'] },
            { id: 'gemini-4-carbon', displayName: 'Gemini 4 Carbon', efforts: ['medium'] },
        ];
        expect((await service.read('antigravity')).models).toEqual(probedModels);
        expect(probeCalls).toBe(3);
    });

    it('resolves renamed display names and raw model IDs against model.id without cross-version guessing', async () => {
        const renamedModels: AgentChatModel[] = [
            {
                id: 'gemini-4-neon',
                displayName: 'Gemini Neon',
                efforts: ['low', 'medium', 'high', 'xhigh'],
                defaultEffort: 'high',
            },
            {
                id: 'gemini-4-carbon',
                displayName: 'Gemini Carbon',
                efforts: ['low', 'medium', 'high'],
                defaultEffort: 'high',
            },
            {
                id: 'gemini-pro-orchestrator-neon',
                displayName: 'Orchestrator (Neon)',
                efforts: [],
            },
            {
                id: 'claude-opus-5-5',
                displayName: 'Claude Opus 5.5',
                efforts: ['low', 'medium', 'high'],
            },
        ];

        // Legacy display names whose normalized slug still matches model.id
        expect(antigravityChoiceFromName('Gemini 4 Neon (Medium)', renamedModels)).toEqual({
            model: 'gemini-4-neon',
            effort: 'medium',
        });
        expect(antigravityChoiceFromName('Gemini 4 Neon (XHigh)', renamedModels)).toEqual({
            model: 'gemini-4-neon',
            effort: 'xhigh',
        });
        expect(antigravityChoiceFromName('Gemini 4 Neon', renamedModels)).toEqual({
            model: 'gemini-4-neon',
        });
        expect(antigravityChoiceFromName('Gemini 4 Carbon (Low)', renamedModels)).toEqual({
            model: 'gemini-4-carbon',
            effort: 'low',
        });

        // Raw agy models / ACP identifiers
        expect(antigravityChoiceFromName('gemini-4-neon-medium', renamedModels)).toEqual({
            model: 'gemini-4-neon',
            effort: 'medium',
        });
        expect(antigravityChoiceFromName('gemini-4-neon:medium', renamedModels)).toEqual({
            model: 'gemini-4-neon',
            effort: 'medium',
        });
        expect(antigravityChoiceFromName('gemini-4-neon', renamedModels)).toEqual({
            model: 'gemini-4-neon',
        });
        expect(antigravityChoiceFromName('gemini-pro-orchestrator-neon', renamedModels)).toEqual({
            model: 'gemini-pro-orchestrator-neon',
        });
        expect(antigravityChoiceFromName('Orchestrator (Neon)', renamedModels)).toEqual({
            model: 'gemini-pro-orchestrator-neon',
        });

        // Different version or unsupported effort never mis-matches
        expect(antigravityChoiceFromName('Gemini 3 Neon (Medium)', renamedModels)).toEqual({});
        expect(antigravityChoiceFromName('Gemini 4 Neon (Unsupported)', renamedModels)).toEqual({});
        expect(antigravityChoiceFromName('Gemini 4 Carbon (XHigh)', renamedModels)).toEqual({});

        // Changing only effort migrates the saved legacy display name to the current spelling
        const path = join(await temporaryDirectory(), 'settings.json');
        await writeFile(path, '{"model":"Gemini 4 Neon (Medium)"}');
        await writeAntigravityFileDefaults(
            path,
            renamedModels,
            ['Gemini Neon (Low)', 'Gemini Neon (Medium)', 'Gemini Neon (High)'],
            { effort: 'low' },
        );
        expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
            model: 'Gemini Neon (Low)',
        });
    });

    it('refreshes stale cached Antigravity display names before writing defaults after an upgrade', async () => {
        const directory = await temporaryDirectory();
        const stateDirectory = join(directory, '.gemini', 'antigravity-cli');
        await mkdir(stateDirectory, { recursive: true });
        const settingsPath = join(stateDirectory, 'settings.json');
        await writeFile(settingsPath, JSON.stringify({ model: 'Gemini 4 Neon (Medium)' }));
        const executable = join(directory, 'agy');
        const rows = [
            'gemini-4-neon-low\tGemini Neon (Low)',
            'gemini-4-neon-medium\tGemini Neon (Medium)',
            'gemini-4-neon-high\tGemini Neon (High)',
        ].join(String.raw`\n`);
        await writeFile(
            executable,
            `#!/bin/sh\n[ "$1" = models ] && printf 'Fetching available models...\\n${rows}\\n'\n`,
        );
        await chmod(executable, 0o755);

        const database = new CaxriDatabase(join(directory, 'state.db'));
        onTestFinished(() => database.close());
        // Simulate stale app state persisted before agy dropped "4" from display names.
        database.setAppState('agentChatModels', {
            antigravity: [
                {
                    id: 'gemini-4-neon',
                    displayName: 'Gemini 4 Neon',
                    efforts: ['low', 'medium', 'high'],
                    defaultEffort: 'high',
                },
            ],
        });

        const service = new AgentChatDefaultsService({
            database,
            logger: { write: vi.fn() } as unknown as StructuredLogger,
            agentEnvironment: { homeDirectory: directory, variables: {} },
            launchSettings: (provider) => ({
                ...defaultAgentProviderSettings[provider].launch,
                args: [],
            }),
            resolveExecutable: () => Promise.resolve(executable),
            environment: () => Promise.resolve({}),
        });

        expect(await service.write('antigravity', { effort: 'low' })).toMatchObject({
            provider: 'antigravity',
            model: 'gemini-4-neon',
            effort: 'low',
        });
        const written = await readFile(settingsPath, 'utf8');
        expect(JSON.parse(written)).toEqual({
            model: 'Gemini Neon (Low)',
        });
    });

    it('reconciles server-side display name renames with a single agy models call and handles cold model/effort resets', async () => {
        const directory = await temporaryDirectory();
        const stateDirectory = join(directory, '.gemini', 'antigravity-cli');
        await mkdir(stateDirectory, { recursive: true });
        const settingsPath = join(stateDirectory, 'settings.json');
        await writeFile(settingsPath, JSON.stringify({ model: 'Gemini 4 Neon (Medium)' }));
        const callLog = join(directory, 'calls.log');
        const executable = join(directory, 'agy');
        const rows = [
            'gemini-4-neon-low\tGemini Neon (Low)',
            'gemini-4-neon-medium\tGemini Neon (Medium)',
            'gemini-4-neon-high\tGemini Neon (High)',
        ].join(String.raw`\n`);
        await writeFile(
            executable,
            `#!/bin/sh\necho "$1" >> "${callLog}"\n[ "$1" = models ] && printf 'Fetching available models...\\n${rows}\\n'\n`,
        );
        await chmod(executable, 0o755);

        const database = new CaxriDatabase(join(directory, 'state.db'));
        onTestFinished(() => database.close());
        const service = new AgentChatDefaultsService({
            database,
            logger: { write: vi.fn() } as unknown as StructuredLogger,
            agentEnvironment: { homeDirectory: directory, variables: {} },
            launchSettings: (provider) => ({
                ...defaultAgentProviderSettings[provider].launch,
                args: [],
            }),
            resolveExecutable: () => Promise.resolve(executable),
            environment: () => Promise.resolve({}),
        });

        // In-process ACP models observed before a server-side display name rename (same binary fingerprint).
        service.observeModels('antigravity', [
            {
                id: 'gemini-4-neon',
                displayName: 'Gemini 4 Neon',
                efforts: ['low', 'medium', 'high'],
                defaultEffort: 'medium',
            },
        ]);

        // Writing invokes `agy models` once, reconciles the renamed displayName, and preserves cached defaultEffort.
        const afterEffortChange = await service.write('antigravity', { effort: 'low' });
        expect(afterEffortChange).toMatchObject({
            model: 'gemini-4-neon',
            effort: 'low',
        });
        expect(afterEffortChange.models).toEqual([
            {
                id: 'gemini-4-neon',
                displayName: 'Gemini Neon',
                efforts: ['low', 'medium', 'high'],
                defaultEffort: 'medium',
            },
        ]);
        expect((await readFile(callLog, 'utf8')).trim().split('\n')).toEqual(['models']);

        // Resetting effort (`{ effort: null }`) uses the preserved `defaultEffort` ('medium').
        await service.write('antigravity', { effort: null });
        const afterReset = await readFile(settingsPath, 'utf8');
        expect(JSON.parse(afterReset)).toEqual({ model: 'Gemini Neon (Medium)' });

        // Cold cache with no ACP-reported `defaultEffort`: selecting a levelled model falls back to `High`.
        const coldDatabase = new CaxriDatabase(join(directory, 'cold.db'));
        onTestFinished(() => coldDatabase.close());
        await writeFile(settingsPath, '{}');
        const coldService = new AgentChatDefaultsService({
            database: coldDatabase,
            logger: { write: vi.fn() } as unknown as StructuredLogger,
            agentEnvironment: { homeDirectory: directory, variables: {} },
            launchSettings: (provider) => ({
                ...defaultAgentProviderSettings[provider].launch,
                args: [],
            }),
            resolveExecutable: () => Promise.resolve(executable),
            environment: () => Promise.resolve({}),
        });
        await coldService.write('antigravity', { model: 'gemini-4-neon' });
        const afterColdModel = await readFile(settingsPath, 'utf8');
        expect(JSON.parse(afterColdModel)).toEqual({ model: 'Gemini Neon (High)' });
        await coldService.write('antigravity', { effort: null });
        const afterColdReset = await readFile(settingsPath, 'utf8');
        expect(JSON.parse(afterColdReset)).toEqual({ model: 'Gemini Neon (High)' });
    });
});
