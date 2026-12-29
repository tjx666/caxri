#!/usr/bin/env bun

import { access } from 'node:fs/promises';
import { isAbsolute, normalize, resolve, sep } from 'node:path';
import process from 'node:process';

import type { CIChecksScope } from './ci-execution-plan';
import { printNodeCrashReports } from './crash-report-summary';
import { runChildProcess } from './exec';

const projectRoot = resolve(import.meta.dirname, '..');

const RELATED_SOURCE_EXTENSIONS = /\.(?:cjs|cts|js|jsx|mjs|mts|ts|tsx)$/u;
const SHARD_PATTERN = /^([1-9]\d*)\/([1-9]\d*)$/u;

// eslint-disable-next-line unicorn/no-exports-in-scripts -- shared with quality-check's contract-test-candidates
export const MOBILE_RUNTIME_BROWSER_TEST =
    'apps/mobile/scripts/__tests__/mobile-runtime.browser.test.ts';

const MOBILE_RUNTIME_BROWSER_SOURCE_PREFIXES = [
    'apps/mobile/src/features/connection/',
    'apps/mobile/src/features/read-cache/',
    'apps/mobile/src/features/terminal/',
];

/**
 * `mobile-runtime.browser.test.ts` bundles these Mobile features from inline string literals through Vite at runtime,
 * so neither `check --test` nor `vitest related` sees the dependency in the static module graph.
 */
// eslint-disable-next-line unicorn/no-exports-in-scripts -- shared with quality-check's contract-test-candidates
export function isMobileRuntimeBrowserSourcePath(path: string): boolean {
    const normalized = path.replaceAll('\\', '/');
    if (!RELATED_SOURCE_EXTENSIONS.test(normalized)) return false;
    if (normalized.includes('/__tests__/') || /\.(?:e2e|test)\.[cm]?[jt]sx?$/u.test(normalized)) {
        return false;
    }
    return MOBILE_RUNTIME_BROWSER_SOURCE_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

/**
 * `vitest related` follows the whole import graph, so a change deep in a shared package still reaches every suite that
 * transitively imports it: the direct-import heuristic `check --test` uses would miss those. Runtime-bundled suites
 * whose entry points live inside string literals are appended explicitly so PR `affected` shards run them too.
 */
// eslint-disable-next-line unicorn/no-exports-in-scripts -- imported by its test and quality-check's `check --related`
export function affectedTestArguments(paths: readonly string[]): string[] | undefined {
    const sources = paths.filter((path) => RELATED_SOURCE_EXTENSIONS.test(path));
    if (sources.length === 0) return undefined;
    const targets =
        sources.some(isMobileRuntimeBrowserSourcePath) &&
        !sources.includes(MOBILE_RUNTIME_BROWSER_TEST)
            ? [...sources, MOBILE_RUNTIME_BROWSER_TEST]
            : sources;
    return ['vitest', 'related', '--run', '--passWithNoTests', '--silent=passed-only', ...targets];
}

// eslint-disable-next-line unicorn/no-exports-in-scripts -- imported by scripts/__tests__/run-ci-unit-tests.test.ts
export function parseShard(value: string | undefined): string {
    const match = SHARD_PATTERN.exec(value ?? '');
    if (!match || Number(match[1]) > Number(match[2]))
        throw new Error(
            `CAXRI_VITEST_SHARD must be <index>/<count>, received ${value ?? 'nothing'}`,
        );
    return value as string;
}

/**
 * Hosted Vitest runs beside the lint and type gates instead of after them, split across shards of one exact tree. The
 * `full` scope keeps the complete suite (`bun run test`); `affected` keeps `vitest related` over the changed sources.
 * Every shard of a scope must pass for the CI gate to accept it.
 */
// eslint-disable-next-line unicorn/no-exports-in-scripts -- imported by scripts/__tests__/run-ci-unit-tests.test.ts
export function unitTestCommand(
    scope: Extract<CIChecksScope, 'affected' | 'full'>,
    shard: string,
    currentFiles: readonly string[],
    environment: NodeJS.ProcessEnv,
): { arguments: string[]; command: string } | undefined {
    if (scope === 'full') {
        const partition = environment.CAXRI_VITEST_PARTITION ?? 'optimized';
        const workers = environment.CAXRI_VITEST_MAX_WORKERS ?? '2';
        const target = environment.CAXRI_VITEST_TARGET;
        const targetPrefix = target ? `target=${target} ` : '';
        return {
            arguments: [
                'run',
                'scripts/ci-metrics.ts',
                '--label',
                `Vitest full suite ${targetPrefix}partition=${partition} workers=${workers} shard=${shard}`,
                '--',
                'bun',
                'run',
                'test',
                `--shard=${shard}`,
            ],
            command: 'bun',
        };
    }
    const affected = affectedTestArguments(currentFiles);
    if (!affected) return undefined;
    return { arguments: [...affected, `--shard=${shard}`], command: 'bunx' };
}

function validatePath(path: string): string {
    const normalized = normalize(path);
    if (
        !path ||
        normalized === '..' ||
        isAbsolute(path) ||
        normalized.startsWith(`..${sep}`) ||
        path.includes('\0')
    ) {
        throw new Error(`Invalid changed path: ${JSON.stringify(path)}`);
    }
    return normalized;
}

async function main(): Promise<void> {
    const scope = process.env.CI_CHECKS_SCOPE;
    if (scope !== 'affected' && scope !== 'full')
        throw new Error(`Unsupported unit test scope: ${scope ?? 'missing'}`);
    const shard = parseShard(process.env.CAXRI_VITEST_SHARD);
    const value: unknown = JSON.parse(process.env.CI_CHANGED_FILES ?? '[]');
    if (!Array.isArray(value) || value.some((path) => typeof path !== 'string'))
        throw new Error('CI_CHANGED_FILES must be a JSON array of repository paths');
    const currentFiles = (
        await Promise.all(
            (value as string[]).map(validatePath).map(async (path) => {
                try {
                    await access(resolve(projectRoot, path));
                    return path;
                } catch {
                    return;
                }
            }),
        )
    ).filter((path): path is string => path !== undefined);
    const command = unitTestCommand(scope, shard, currentFiles, process.env);
    if (!command) {
        console.log('No changed source file selects a related Vitest suite.');
        return;
    }
    const startedAt = Date.now();
    process.exitCode = await runChildProcess(command.command, command.arguments, {
        cwd: projectRoot,
        stdio: 'inherit',
    });
    if (process.exitCode !== 0) await printNodeCrashReports(startedAt);
}

if (import.meta.main) await main();
