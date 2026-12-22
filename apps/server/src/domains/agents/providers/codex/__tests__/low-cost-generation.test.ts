import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { resolveCodexLowCostModelRouting } from '../low-cost-generation';

const PROVIDER_CONFIG = `
model = "configured-model"

[model_providers.relay]
name = "Relay"
base_url = "https://relay.example.com/v1"
wire_api = "responses"

[model_providers.relay.auth]
command = "/usr/local/bin/key-helper"
args = ["read", "key"]
timeout_ms = 30000
`;

const RELAY_DEFINITION =
    'model_providers.relay={ name = "Relay", base_url = "https://relay.example.com/v1", wire_api = "responses", auth = { command = "/usr/local/bin/key-helper", args = ["read", "key"], timeout_ms = 30000 } }';

describe('resolveCodexLowCostModelRouting', () => {
    let codexHome: string;

    beforeEach(async () => {
        codexHome = await mkdtemp(join(tmpdir(), 'caxri-codex-routing-'));
    });

    afterEach(async () => {
        await rm(codexHome, { recursive: true, force: true });
    });

    it('keeps the default low-cost route when nothing selects a provider', async () => {
        await writeFile(join(codexHome, 'config.toml'), PROVIDER_CONFIG);

        await expect(
            resolveCodexLowCostModelRouting(
                ['--dangerously-bypass-approvals-and-sandbox'],
                codexHome,
            ),
        ).resolves.toEqual({ arguments: [] });
    });

    it('carries a launch-selected custom provider and its definition past --ignore-user-config', async () => {
        await writeFile(join(codexHome, 'config.toml'), PROVIDER_CONFIG);

        await expect(
            resolveCodexLowCostModelRouting(
                ['--dangerously-bypass-approvals-and-sandbox', '-c', 'model_provider=relay'],
                codexHome,
            ),
        ).resolves.toEqual({
            arguments: ['-c', RELAY_DEFINITION, '-c', 'model_provider="relay"'],
            model: 'configured-model',
        });
    });

    it('reads combined, quoted, and --config= forms and prefers the launch model', async () => {
        await writeFile(join(codexHome, 'config.toml'), PROVIDER_CONFIG);

        await expect(
            resolveCodexLowCostModelRouting(
                ['-c model_provider="relay"', '--model=launch-model'],
                codexHome,
            ),
        ).resolves.toMatchObject({ model: 'launch-model' });
        await expect(
            resolveCodexLowCostModelRouting(['--config=model_provider=relay'], codexHome),
        ).resolves.toEqual({
            arguments: ['-c', RELAY_DEFINITION, '-c', 'model_provider="relay"'],
            model: 'configured-model',
        });
    });

    it('follows a provider selected in config.toml or the launch profile', async () => {
        await writeFile(
            join(codexHome, 'config.toml'),
            `model_provider = "relay"\n${PROVIDER_CONFIG}`,
        );
        await writeFile(
            join(codexHome, 'work.config.toml'),
            'model_provider = "ollama"\nmodel = "local-model"\n',
        );

        await expect(resolveCodexLowCostModelRouting([], codexHome)).resolves.toMatchObject({
            arguments: ['-c', RELAY_DEFINITION, '-c', 'model_provider="relay"'],
        });
        await expect(resolveCodexLowCostModelRouting(['-p', 'work'], codexHome)).resolves.toEqual({
            arguments: ['-c', 'model_provider="ollama"'],
            model: 'local-model',
        });
    });

    it('treats an explicit openai selection, a missing config, and the prompt after -- as the default route', async () => {
        await expect(
            resolveCodexLowCostModelRouting(['-c', 'model_provider=openai'], codexHome),
        ).resolves.toEqual({ arguments: [] });
        await expect(
            resolveCodexLowCostModelRouting(['--', '-c', 'model_provider=relay'], codexHome),
        ).resolves.toEqual({ arguments: [] });
    });
});
