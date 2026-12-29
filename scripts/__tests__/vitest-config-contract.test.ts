import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { describe, expect, it } from 'vitest';

import {
    agentSkillsTestFiles,
    apiTestFiles,
    clientTestFiles,
    cliTestFiles,
    desktopTestFiles,
    filterVitestProjects,
    macosNativeTestFiles,
    markdownTestFiles,
    mobileTestFiles,
    mobileTransportTestFiles,
    protocolTestFiles,
    resolveVitestPartition,
    resolveVitestTarget,
    serverParallelExcludes,
    serverTestFiles,
    systemTestFiles,
    testProjectNames,
    utilitiesTestFiles,
    workspaceAliases,
} from '../../vitest.config';
import { appBoundaries } from '../architecture-boundaries';
import { NON_MACOS_NATIVE_SOURCE_PREFIXES } from '../ci-path-policy';

const execFileAsync = promisify(execFile);
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

const SAFE_FILE_TESTS = [
    'apps/server/src/domains/files/__tests__/file-tree-excludes.test.ts',
    'apps/server/src/domains/files/__tests__/operation-queue.test.ts',
    'apps/server/src/domains/files/__tests__/documents.test.ts',
    'apps/server/src/domains/files/__tests__/mutation-journal.test.ts',
    'apps/server/src/domains/files/__tests__/mutations.integration.test.ts',
    'apps/server/src/domains/files/__tests__/mutations-move-replace.integration.test.ts',
    'apps/server/src/domains/files/__tests__/search.integration.test.ts',
    'apps/server/src/domains/files/__tests__/git-ignore.integration.test.ts',
];

describe('Vitest project partition', () => {
    it('discovers skill tests colocated under scripts/__tests__', () => {
        expect(desktopTestFiles).toContain('.agents/skills/**/scripts/__tests__/*.test.ts');
    });

    it('never follows workspace dependencies while adding serial native exclusions', () => {
        expect(serverParallelExcludes).toEqual(
            expect.arrayContaining(['**/node_modules/**', '**/.git/**']),
        );
    });

    it('owns Desktop and workspace tests in named projects', () => {
        expect(testProjectNames).toEqual([
            'desktop-parallel',
            'agent-skills',
            'protocol',
            'api',
            'client',
            'server-parallel',
            'server-serial-native',
            'macos-native',
            'system',
            'utils',
            'cli',
            'mobile',
            'mobile-transport',
            'markdown',
            'relay',
        ]);
        expect(agentSkillsTestFiles).toEqual(['packages/agent-skills/{scripts,src}/**/*.test.ts']);
        expect(protocolTestFiles).toEqual(['packages/protocol/src/**/*.test.ts']);
        expect(apiTestFiles).toEqual(['packages/extension-api/src/**/*.test.ts']);
        expect(clientTestFiles).toEqual(['packages/client/src/**/*.test.ts']);
        expect(serverTestFiles).toEqual(['apps/server/{scripts,src}/**/*.test.ts']);
        expect(systemTestFiles).toEqual(['packages/system/src/**/*.test.ts']);
        expect(utilitiesTestFiles).toEqual(['packages/utils/src/**/*.test.ts']);
        expect(cliTestFiles).toEqual(['apps/cli/{scripts,src}/**/*.test.ts']);
        expect(mobileTestFiles).toEqual(['apps/mobile/{plugins,scripts,src}/**/*.test.ts']);
        expect(mobileTransportTestFiles).toEqual(['packages/mobile-transport/src/**/*.test.ts']);
        expect(markdownTestFiles).toEqual(['packages/markdown/src/**/*.test.ts']);
        expect(desktopTestFiles).toContain('apps/desktop/src/**/*.test.ts');
        expect(desktopTestFiles).not.toContain('apps/server/src/**/*.test.ts');
        expect(workspaceAliases.caxri).toBe(
            new URL('../../packages/extension-api/src/index.ts', import.meta.url).pathname,
        );
        expect(workspaceAliases['@caxri/agent-skills/testing']).toBe(
            new URL('../../packages/agent-skills/src/testing.ts', import.meta.url).pathname,
        );
        expect(workspaceAliases['@caxri/system']).toBe(
            new URL('../../packages/system/src/index.ts', import.meta.url).pathname,
        );
    });

    it('keeps native suites serial while allowing isolated file tests to use both workers', () => {
        const partition = resolveVitestPartition({});

        expect(partition.maxWorkers).toBe(2);
        expect(partition.serialNativeTests).toEqual([
            'apps/server/src/domains/__tests__/agent-hooks.integration.test.ts',
            'apps/server/src/domains/__tests__/configuration-concurrent-reads.test.ts',
            'apps/server/src/domains/__tests__/configuration-fanout.test.ts',
            'apps/server/src/domains/__tests__/configuration.test.ts',
            'apps/server/src/domains/agents/hooks/__tests__/manager-observability.integration.test.ts',
            'apps/server/src/domains/agents/hooks/__tests__/manager.integration.test.ts',
            'apps/server/src/domains/git/__tests__/git.integration.test.ts',
        ]);
        expect(partition.serialNativeTests).not.toEqual(expect.arrayContaining(SAFE_FILE_TESTS));
        expect(macosNativeTestFiles).toContain(
            'apps/server/src/domains/terminal/__tests__/terminal-process.integration.test.ts',
        );
        expect(macosNativeTestFiles).toContain(
            'apps/server/src/domains/files/__tests__/files.integration.test.ts',
        );
    });

    it('partitions projects cleanly between portable Linux and macOS-native targets', () => {
        const projects = testProjectNames.map((name) => ({ test: { name } }));
        expect(resolveVitestTarget({})).toBe('all');
        expect(resolveVitestTarget({ CAXRI_VITEST_TARGET: 'portable' })).toBe('portable');
        expect(resolveVitestTarget({ CAXRI_VITEST_TARGET: 'macos' })).toBe('macos');
        expect(() => resolveVitestTarget({ CAXRI_VITEST_TARGET: 'linux' })).toThrow(
            'CAXRI_VITEST_TARGET must be all, macos, or portable',
        );

        const portable = filterVitestProjects(projects, 'portable').map(({ test }) => test.name);
        const macos = filterVitestProjects(projects, 'macos').map(({ test }) => test.name);
        expect(macos).toEqual(['macos-native']);
        expect(portable).not.toContain('macos-native');
        expect(portable.length + macos.length).toBe(testProjectNames.length);
        expect(new Set([...portable, ...macos])).toEqual(new Set(testProjectNames));
    });

    it('keeps every darwin-only and runtime node-pty test in macosNativeTestFiles', async () => {
        const { stdout } = await execFileAsync(
            'git',
            ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '*.test.ts'],
            {
                cwd: repoRoot,
            },
        );
        const excluded = new Set([
            'scripts/__tests__/vitest-config-contract.test.ts',
            'scripts/__tests__/workspace-contract.test.ts',
        ]);
        const macosSet = new Set(macosNativeTestFiles);
        const testFiles = stdout
            .split('\0')
            .filter(
                (file) =>
                    file.endsWith('.test.ts') &&
                    !excluded.has(file) &&
                    existsSync(join(repoRoot, file)),
            );
        const unguarded: string[] = [];
        const checks = await Promise.all(
            testFiles.map(async (file) => ({
                file,
                source: await readFile(join(repoRoot, file), 'utf8'),
            })),
        );
        for (const { file, source } of checks) {
            const hasDarwinGuard =
                /process\.platform\s*===\s*'darwin'(?!\s*\|\|\s*process\.platform\s*===\s*'linux')/u.test(
                    source,
                ) || /process\.platform\s*!==\s*'darwin'/u.test(source);
            const hasProcGuard = source.includes("existsSync('/proc/self')");
            const hasRuntimeNodePtyImport = source
                .split('\n')
                .some(
                    (line) =>
                        (/^\s*import\s+(?!type\b)/u.test(line) && /['"]node-pty['"]/u.test(line)) ||
                        /\brequire\(['"]node-pty['"]\)/u.test(line),
                );
            if (
                (hasDarwinGuard || hasProcGuard || hasRuntimeNodePtyImport) &&
                !macosSet.has(file)
            ) {
                unguarded.push(file);
            }
        }
        expect(unguarded).toEqual([]);
    });

    it('keeps the legacy control profile intact and permits bounded worker comparisons', () => {
        expect(
            resolveVitestPartition({ CAXRI_VITEST_PARTITION: 'legacy' }).serialNativeTests,
        ).toEqual(expect.arrayContaining(['apps/server/src/domains/files/__tests__/*.test.ts']));
        expect(resolveVitestPartition({ CAXRI_VITEST_MAX_WORKERS: '1' }).maxWorkers).toBe(1);
        expect(resolveVitestPartition({ CAXRI_VITEST_MAX_WORKERS: '4' }).maxWorkers).toBe(4);
    });

    it('keeps NON_MACOS_NATIVE_SOURCE_PREFIXES architecturally disjoint from macosNativeTestFiles', async () => {
        const serverBoundary = appBoundaries.find((boundary) => boundary.id === 'server');
        expect(serverBoundary?.allowedPackages).not.toContain('markdown');
        expect(serverBoundary?.testAllowedPackages ?? []).not.toContain('markdown');

        const resolveRelativeModule = (importer: string, specifier: string): string | undefined => {
            if (!specifier.startsWith('.')) return undefined;
            const cleanSpecifier = specifier.split('?', 1)[0];
            const base = posix.normalize(posix.join(dirname(importer), cleanSpecifier));
            for (const candidate of [
                base,
                `${base}.ts`,
                `${base}.tsx`,
                `${base}/index.ts`,
                `${base}/index.tsx`,
            ]) {
                if (existsSync(join(repoRoot, candidate)) && /\.(?:ts|tsx)$/u.test(candidate)) {
                    return candidate;
                }
            }
            return undefined;
        };

        const seen = new Set<string>();
        const modules: Array<{ file: string; specifiers: string[] }> = [];
        const visitLayer = async (layer: readonly string[]): Promise<void> => {
            const unseen = layer.filter((file) => !seen.has(file));
            if (unseen.length === 0) return;
            for (const file of unseen) seen.add(file);
            const loaded = await Promise.all(
                unseen.map(async (file) => {
                    const source = await readFile(join(repoRoot, file), 'utf8');
                    const specifiers = source
                        .matchAll(/(?:from|import)\s*\(?['"]([^'"]+)['"]/gu)
                        .map((match) => match[1])
                        .toArray();
                    return { file, specifiers };
                }),
            );
            modules.push(...loaded);
            const nextLayer = loaded.flatMap(({ file, specifiers }) =>
                specifiers
                    .map((specifier) => resolveRelativeModule(file, specifier))
                    .filter((resolved): resolved is string => resolved !== undefined),
            );
            await visitLayer(nextLayer);
        };
        await visitLayer(macosNativeTestFiles);

        const forbiddenSpecifierPrefixes = [
            ...NON_MACOS_NATIVE_SOURCE_PREFIXES,
            '@caxri/markdown',
            '@caxri/mobile',
            '@caxri/cli',
            '@caxri/relay',
            '@desktop-shared/',
            '@/',
        ];
        for (const { file, specifiers } of modules) {
            expect(
                NON_MACOS_NATIVE_SOURCE_PREFIXES.some((prefix) => file.startsWith(prefix)),
                file,
            ).toBe(false);
            for (const specifier of specifiers) {
                for (const prefix of forbiddenSpecifierPrefixes) {
                    expect(
                        specifier.startsWith(prefix) || specifier.includes(`/${prefix}`),
                        `${file} must not import ${specifier} (matches ${prefix})`,
                    ).toBe(false);
                }
            }
        }
    });

    it('fails closed for unsupported partition and worker values', () => {
        expect(() => resolveVitestPartition({ CAXRI_VITEST_PARTITION: 'parallel' })).toThrow(
            'CAXRI_VITEST_PARTITION must be legacy or optimized',
        );
        expect(() => resolveVitestPartition({ CAXRI_VITEST_MAX_WORKERS: '5' })).toThrow(
            'CAXRI_VITEST_MAX_WORKERS must be 1, 2, 3, or 4',
        );
    });
});
