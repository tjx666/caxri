import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { afterAll, afterEach, describe, expect, it } from 'vitest';

import {
    beginCaseLifecycle,
    completeCaseLifecycle,
    markCaseLifecycleReady,
} from '../case-lifecycle';
import type { InitializeReportInput } from '../report';
import { finalizeReport, initializeReport } from '../report';
import type { TerminalEvidenceSource } from '../report-required-evidence';
import { writeProposal } from './evidence-fixture';

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
const TEST_ROOT = join(PROJECT_ROOT, '.records', '__test__', `acceptance-terminal-${process.pid}`);
const temporaryDirectories: string[] = [];

afterEach(async () => {
    const directories = [...temporaryDirectories];
    temporaryDirectories.length = 0;
    await Promise.all(
        directories.map((directory) => rm(directory, { force: true, recursive: true })),
    );
});

afterAll(async () => {
    await rm(TEST_ROOT, { force: true, recursive: true });
});

async function createRoundDirectory(): Promise<string> {
    await mkdir(TEST_ROOT, { recursive: true });
    const parent = await mkdtemp(join(TEST_ROOT, 'case-'));
    temporaryDirectories.push(parent);
    return join(parent, 'round-1');
}

async function writeTerminalBundle(
    directory: string,
    relativePath: string,
    sourceKind: TerminalEvidenceSource,
): Promise<void> {
    const bundleDirectory = join(directory, relativePath);
    await mkdir(bundleDirectory, { recursive: true });
    await Promise.all([
        writeFile(join(bundleDirectory, 'stdout.txt'), '{"ok":true}\n'),
        writeFile(
            join(bundleDirectory, 'transcript.txt'),
            '$ caxri settings get --json\n{"ok":true}\n',
        ),
        writeFile(
            join(bundleDirectory, 'terminal.json'),
            JSON.stringify({
                artifacts: {
                    cast: null,
                    output: null,
                    stderr: null,
                    stdout: { path: 'stdout.txt', sha256: 'abc', size: 12 },
                },
                source: { kind: sourceKind },
                version: 1,
            }),
        ),
    ]);
}

async function writeCompletedIsolatedLifecycle(directory: string, caseId: string): Promise<string> {
    const launchId = await beginCaseLifecycle(directory, {
        caseId,
        profileIdentity: `${caseId}-profile`,
        stateIsolation: { mode: 'isolated' },
    });
    await markCaseLifecycleReady(directory, { caseId, launchId });
    await completeCaseLifecycle(directory, {
        caseId,
        cleanupCompleted: true,
        cleanupRequested: true,
        launchId,
    });
    return `assets/${caseId}-state-isolation.json`;
}

const requirement = '验证 Caxri CLI 命令输出预期结果。';

async function initCliRound(
    directory: string,
    requiredEvidence: InitializeReportInput['plan'][number]['requiredEvidence'],
): Promise<void> {
    await initializeReport({
        branch: 'feat/cli-terminal-evidence',
        commit: 'deadbeef',
        directory,
        entry: '隔离 CLI 验证',
        plan: [
            {
                category: 'CLI 输出',
                expected: '退出码为 0 并返回 JSON 结果',
                id: 'cli-settings-get',
                method: '运行 caxri settings get --json 并采集终端证据包',
                requiredEvidence,
                surface: 'cli',
                title: 'CLI 返回预期设置 JSON',
                verifier: 'program',
            },
        ],
        requirement,
        title: 'CLI 终端证据验收',
    });
    await writeProposal(directory);
}

describe('terminal evidence bundles in acceptance finalization', () => {
    it('accepts a captured terminal bundle for provenance execution and satisfies text requirements', async () => {
        const directory = await createRoundDirectory();
        await initCliRound(directory, [{ provenance: 'execution', type: 'terminal' }, 'text']);
        const lifecycleEvidence = await writeCompletedIsolatedLifecycle(
            directory,
            'cli-settings-get',
        );
        await writeTerminalBundle(directory, 'assets/cli-settings-get-cmd', 'captured');

        const resultPath = join(directory, 'result.json');
        const report = JSON.parse(await readFile(resultPath, 'utf8')) as {
            cases: Array<Record<string, unknown>>;
        };
        report.cases[0] = {
            category: 'CLI 输出',
            evidence: [
                {
                    description: '捕获的 CLI 命令执行包，记录完整命令、退出码 0 与标准输出 JSON。',
                    path: 'assets/cli-settings-get-cmd',
                },
                {
                    description: '隔离运行生命周期回执，证明命令在独立 profile 中执行并完成清理。',
                    path: lifecycleEvidence,
                },
            ],
            id: 'cli-settings-get',
            name: 'CLI 返回预期设置 JSON',
            observation: 'CLI 命令退出码为 0，标准输出返回预期 JSON。',
            status: 'pass',
            surface: 'cli',
        };
        await writeFile(resultPath, `${JSON.stringify(report, null, 2)}\n`);

        await expect(finalizeReport({ directory, requirement })).resolves.toMatchObject({
            summary: { passed: 1, verdict: 'pass' },
        });
    });

    it('rejects an authored terminal bundle when provenance execution is required', async () => {
        const directory = await createRoundDirectory();
        await initCliRound(directory, [{ provenance: 'execution', type: 'terminal' }]);
        const lifecycleEvidence = await writeCompletedIsolatedLifecycle(
            directory,
            'cli-settings-get',
        );
        await writeTerminalBundle(directory, 'assets/cli-settings-get-authored', 'authored');

        const resultPath = join(directory, 'result.json');
        const report = JSON.parse(await readFile(resultPath, 'utf8')) as {
            cases: Array<Record<string, unknown>>;
        };
        report.cases[0] = {
            category: 'CLI 输出',
            evidence: [
                {
                    description: '手工构造的命令示例包，不具备真实执行来源。',
                    path: 'assets/cli-settings-get-authored',
                },
                {
                    description: '隔离运行生命周期回执，记录独立 profile 清理状态。',
                    path: lifecycleEvidence,
                },
            ],
            id: 'cli-settings-get',
            name: 'CLI 返回预期设置 JSON',
            observation: '已引用命令输出包。',
            status: 'pass',
            surface: 'cli',
        };
        await writeFile(resultPath, `${JSON.stringify(report, null, 2)}\n`);

        await expect(finalizeReport({ directory, requirement })).rejects.toThrow(
            'provenance "execution" requires a "captured" or "imported" bundle',
        );
    });

    it('rejects a directory under assets without a valid terminal.json or with escaping artifacts', async () => {
        const directory = await createRoundDirectory();
        await initCliRound(directory, ['terminal']);
        const lifecycleEvidence = await writeCompletedIsolatedLifecycle(
            directory,
            'cli-settings-get',
        );
        await mkdir(join(directory, 'assets/empty-dir'), { recursive: true });

        const resultPath = join(directory, 'result.json');
        const report = JSON.parse(await readFile(resultPath, 'utf8')) as {
            cases: Array<Record<string, unknown>>;
        };
        report.cases[0] = {
            category: 'CLI 输出',
            evidence: [
                {
                    description: '缺少 terminal.json 的空目录。',
                    path: 'assets/empty-dir',
                },
                {
                    description: '隔离运行生命周期回执，记录独立 profile 清理状态。',
                    path: lifecycleEvidence,
                },
            ],
            id: 'cli-settings-get',
            name: 'CLI 返回预期设置 JSON',
            observation: '空目录不应通过终检。',
            status: 'pass',
            surface: 'cli',
        };
        await writeFile(resultPath, `${JSON.stringify(report, null, 2)}\n`);

        await expect(finalizeReport({ directory, requirement })).rejects.toThrow(
            'missing terminal.json',
        );

        const outsideSecret = join(directory, 'outside.txt');
        await writeFile(outsideSecret, 'secret');
        const escapedBundle = join(directory, 'assets/escaped-bundle');
        await mkdir(escapedBundle, { recursive: true });
        await symlink(outsideSecret, join(escapedBundle, 'stdout.txt'));
        await writeFile(
            join(escapedBundle, 'terminal.json'),
            JSON.stringify({
                artifacts: { stdout: { path: 'stdout.txt' } },
                source: { kind: 'imported' },
                version: 1,
            }),
        );
        report.cases[0] = {
            ...report.cases[0],
            evidence: [
                {
                    description: '包含越界软链的终端证据包。',
                    path: 'assets/escaped-bundle',
                },
                {
                    description: '隔离运行生命周期回执，记录独立 profile 清理状态。',
                    path: lifecycleEvidence,
                },
            ],
        };
        await writeFile(resultPath, `${JSON.stringify(report, null, 2)}\n`);

        await expect(finalizeReport({ directory, requirement })).rejects.toThrow(
            'escapes its directory',
        );
    });
});
