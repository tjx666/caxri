import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { discoverAgentActions } from '../../../action-discovery';
import { antigravityActionAdapter } from '../skills/actions';

const directories: string[] = [];

async function temporaryDirectory(prefix: string): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), prefix));
    directories.push(directory);
    return directory;
}

async function writeSkill(directory: string, name: string, description: string): Promise<void> {
    const skillDirectory = join(directory, name);
    await mkdir(skillDirectory, { recursive: true });
    await writeFile(
        join(skillDirectory, 'SKILL.md'),
        `---\nname: ${name}\ndescription: ${description}\n---\nBody.\n`,
    );
}

afterEach(async () => {
    const pending = [...directories];
    directories.length = 0;
    await Promise.all(pending.map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('antigravityActionAdapter', () => {
    it('discovers builtin, global, and workspace skills with workspace precedence', async () => {
        const home = await temporaryDirectory('caxri-agy-home-');
        const project = await temporaryDirectory('caxri-agy-project-');

        await writeSkill(
            join(home, '.gemini', 'antigravity-cli', 'builtin', 'skills'),
            'builtin-guide',
            'Built-in guide',
        );
        await writeSkill(
            join(home, '.gemini', 'antigravity-cli', 'skills'),
            'cli-skill',
            'CLI skill',
        );
        await writeSkill(
            join(home, '.gemini', 'config', 'skills'),
            'shared-skill',
            'Global shared skill',
        );
        await writeSkill(join(home, '.agents', 'skills'), 'agents-skill', 'Global agents skill');
        await writeSkill(join(project, '.agents', 'skills'), 'shared-skill', 'Project override');

        const roots = [
            ...antigravityActionAdapter.roots(
                { cwd: project, projectRoot: project },
                { homeDirectory: home, variables: {} },
            ),
            ...((await antigravityActionAdapter.extraRoots?.(
                { cwd: project, projectRoot: project },
                { homeDirectory: home, variables: {} },
            )) ?? []),
        ];
        const result = await discoverAgentActions(antigravityActionAdapter, roots);

        expect(result.actions).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    invocation: '/builtin-guide',
                    kind: 'skill',
                    source: 'global',
                }),
                expect.objectContaining({
                    invocation: '/cli-skill',
                    kind: 'skill',
                    source: 'global',
                }),
                expect.objectContaining({
                    invocation: '/agents-skill',
                    kind: 'skill',
                    source: 'global',
                }),
                expect.objectContaining({
                    invocation: '/shared-skill',
                    kind: 'skill',
                    description: 'Project override',
                    source: 'project',
                }),
            ]),
        );
    });

    it('resolves skills.json entries, inherits, include_only, exclude, and cycles safely', async () => {
        const home = await temporaryDirectory('caxri-agy-home-');
        const project = await temporaryDirectory('caxri-agy-project-');
        const externalSkills = join(home, 'shared-pack');

        await writeSkill(externalSkills, 'alpha', 'Alpha skill');
        await writeSkill(externalSkills, 'beta', 'Beta skill');
        await writeSkill(externalSkills, 'gamma', 'Gamma skill');

        const inheritedConfig = join(home, 'inherited-skills.json');
        const globalConfigDirectory = join(home, '.gemini', 'config');
        await mkdir(globalConfigDirectory, { recursive: true });
        const globalConfig = join(globalConfigDirectory, 'skills.json');

        // Cycle back to globalConfig must terminate without error.
        await writeFile(
            inheritedConfig,
            JSON.stringify({
                inherits: [{ path: globalConfig }],
                entries: [{ path: '~/shared-pack', exclude: ['gamma'] }],
            }),
        );
        await writeFile(
            globalConfig,
            JSON.stringify({
                inherits: [{ path: inheritedConfig, include_only: ['alpha', 'gamma'] }],
            }),
        );

        const workspaceSkills = join(project, 'custom-skills');
        await writeSkill(workspaceSkills, 'local-only', 'Local manifest skill');
        await mkdir(join(project, '.agents'), { recursive: true });
        await writeFile(
            join(project, '.agents', 'skills.json'),
            JSON.stringify({
                entries: [{ path: './custom-skills' }],
            }),
        );

        const roots = [
            ...antigravityActionAdapter.roots(
                { cwd: project, projectRoot: project },
                { homeDirectory: home, variables: {} },
            ),
            ...((await antigravityActionAdapter.extraRoots?.(
                { cwd: project, projectRoot: project },
                { homeDirectory: home, variables: {} },
            )) ?? []),
        ];
        const result = await discoverAgentActions(antigravityActionAdapter, roots);
        const invocations = result.actions.map((action) => action.invocation);

        expect(invocations).toContain('/alpha');
        expect(invocations).not.toContain('/beta');
        expect(invocations).not.toContain('/gamma');
        expect(invocations).toContain('/local-only');
    });

    it('discovers installed plugin skills, _agents/skills, and ~/.gemini/antigravity/skills respecting enable overrides', async () => {
        const home = await temporaryDirectory('caxri-agy-home-');
        const project = await temporaryDirectory('caxri-agy-project-');

        await writeSkill(
            join(home, '.gemini', 'antigravity', 'skills'),
            'legacy-global',
            'Legacy global skill',
        );
        await writeSkill(join(project, '_agents', 'skills'), 'non-dot-local', 'Non-dot workspace');

        const pluginsDirectory = join(home, '.gemini', 'config', 'plugins');
        await writeSkill(join(pluginsDirectory, 'enabled-plugin', 'skills'), 'plug-a', 'Plugin A');
        await writeSkill(
            join(pluginsDirectory, 'enabled-plugin', 'skills'),
            'shared-override',
            'Plugin version',
        );
        await writeSkill(
            join(project, '.agents', 'skills'),
            'shared-override',
            'Workspace version',
        );
        await mkdir(join(pluginsDirectory, 'enabled-plugin', '.antigravity-plugin'), {
            recursive: true,
        });
        await writeFile(
            join(pluginsDirectory, 'enabled-plugin', '.antigravity-plugin', 'plugin.json'),
            JSON.stringify({ skills: ['./extra-skills'] }),
        );
        await writeSkill(
            join(pluginsDirectory, 'enabled-plugin', 'extra-skills'),
            'plug-extra',
            'Plugin extra',
        );

        await writeSkill(
            join(pluginsDirectory, 'disabled-plugin', 'skills'),
            'plug-disabled',
            'Disabled plugin',
        );
        await writeFile(
            join(pluginsDirectory, 'disabled-plugin', 'plugin.json'),
            JSON.stringify({ disabled: true }),
        );

        await writeSkill(
            join(pluginsDirectory, 'reenabled-plugin', 'skills'),
            'plug-reenabled',
            'Re-enabled plugin',
        );
        await writeFile(
            join(pluginsDirectory, 'reenabled-plugin', 'plugin.json'),
            JSON.stringify({ disabled: true }),
        );
        await writeFile(
            join(home, '.gemini', 'config', 'config.json'),
            JSON.stringify({ plugins: { 'reenabled-plugin': { enabled: true } } }),
        );

        const roots = [
            ...antigravityActionAdapter.roots(
                { cwd: project, projectRoot: project },
                { homeDirectory: home, variables: {} },
            ),
            ...((await antigravityActionAdapter.extraRoots?.(
                { cwd: project, projectRoot: project },
                { homeDirectory: home, variables: {} },
            )) ?? []),
        ];
        const result = await discoverAgentActions(antigravityActionAdapter, roots);
        const invocations = result.actions.map((action) => action.invocation);

        expect(invocations).toContain('/legacy-global');
        expect(invocations).toContain('/non-dot-local');
        expect(invocations).toContain('/plug-a');
        expect(invocations).toContain('/plug-extra');
        expect(invocations).toContain('/plug-reenabled');
        expect(invocations).not.toContain('/plug-disabled');
        expect(
            result.actions.find((action) => action.invocation === '/shared-override'),
        ).toMatchObject({
            description: 'Workspace version',
            source: 'project',
        });
    });
});
