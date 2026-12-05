import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';

import { parseArguments } from '../watch-ci-arguments';
import type { CapacityJob, CommitRun } from '../watch-ci-sha';
import {
    DOWNSTREAM_GRACE_MS,
    followCommit,
    followSupersedingRuns,
    formatRunnerNotAcquired,
    isSuccessfulConclusion,
    nextFollowStep,
    parseWorkflowRunChains,
    readRunnerNotAcquired,
    resolveCommitSha,
    runnerNotAcquiredJobs,
} from '../watch-ci-sha';

const chains = new Map([['CI', ['Release macOS']]]);
const run = (overrides: Partial<CommitRun>): CommitRun => ({
    conclusion: '',
    id: '1',
    name: 'CI',
    status: 'in_progress',
    ...overrides,
});

describe('--sha argument parsing', () => {
    it('accepts full and abbreviated SHAs', () => {
        expect(parseArguments(['--sha', 'abc1234'])).toEqual({ quiet: false, sha: 'abc1234' });
        expect(parseArguments(['--sha', 'A'.repeat(40), '--quiet']).sha).toBe('A'.repeat(40));
    });

    it('rejects a missing operand and a non-hexadecimal value', () => {
        expect(() => parseArguments(['--sha'])).toThrow(/requires a value/);
        expect(() => parseArguments(['--sha', 'main'])).toThrow(/hexadecimal/);
        expect(() => parseArguments(['--sha', 'abc12'])).toThrow(/hexadecimal/);
    });

    it('rejects combining --sha with another selector', () => {
        for (const other of [
            ['--pr', '3'],
            ['--run', '9'],
            ['--branch', 'x'],
            ['--workflow', 'CI'],
        ]) {
            expect(() => parseArguments(['--sha', 'abc1234', ...other])).toThrow(
                /cannot be combined/,
            );
        }
    });
});

describe('parseWorkflowRunChains', () => {
    it('maps upstream names to downstream workflow names', () => {
        const documents = [
            { name: 'Release macOS', on: { workflow_run: { workflows: ['CI', 'Other'] } } },
            { name: 'CI', on: { push: {} } },
            { name: 'Nightly', on: { workflow_run: { workflows: ['CI'] } } },
            { on: { workflow_run: { workflows: ['CI'] } } },
            'not a workflow',
        ];
        expect(parseWorkflowRunChains(documents)).toEqual(
            new Map([
                ['CI', ['Release macOS', 'Nightly']],
                ['Other', ['Release macOS']],
            ]),
        );
    });

    it('finds the release workflow chain in the repository workflow files', () => {
        const release: unknown = parse(
            readFileSync(join(import.meta.dirname, '../../.github/workflows/release.yml'), 'utf8'),
        );
        expect(parseWorkflowRunChains([release]).get('CI')).toContain('Release macOS');
    });
});

describe('isSuccessfulConclusion', () => {
    it('counts success and all-skipped runs only', () => {
        expect(isSuccessfulConclusion('success')).toBe(true);
        expect(isSuccessfulConclusion('skipped')).toBe(true);
        for (const bad of ['failure', 'cancelled', 'timed_out', '']) {
            expect(isSuccessfulConclusion(bad)).toBe(false);
        }
    });
});

describe('nextFollowStep', () => {
    const base = { chains, nowMs: 1_000_000, waitedMs: 0 };

    it('waits for the first run, then times out after ten minutes', () => {
        expect(nextFollowStep({ ...base, runs: [] })).toEqual({ kind: 'wait', waitingFor: [] });
        expect(nextFollowStep({ ...base, runs: [], waitedMs: 600_000 })).toEqual({
            kind: 'timeout',
        });
    });

    it('waits while any run is still active', () => {
        expect(nextFollowStep({ ...base, runs: [run({})] })).toEqual({
            kind: 'wait',
            waitingFor: ['CI'],
        });
    });

    it('waits for the downstream inside the grace window after a successful upstream', () => {
        const ci = run({
            completedAtMs: base.nowMs - 1_000,
            conclusion: 'success',
            status: 'completed',
        });
        expect(nextFollowStep({ ...base, runs: [ci] })).toEqual({
            kind: 'wait',
            waitingFor: ['Release macOS'],
        });
    });

    it('stops waiting for an absent downstream once the grace window has passed', () => {
        const ci = run({
            completedAtMs: base.nowMs - DOWNSTREAM_GRACE_MS,
            conclusion: 'success',
            status: 'completed',
        });
        expect(nextFollowStep({ ...base, runs: [ci] })).toEqual({ kind: 'done' });
    });

    it('does not wait for the downstream of a failed upstream', () => {
        const ci = run({ completedAtMs: base.nowMs, conclusion: 'failure', status: 'completed' });
        expect(nextFollowStep({ ...base, runs: [ci] })).toEqual({ kind: 'done' });
    });

    it('waits for the downstream run itself, then finishes when it completes', () => {
        const ci = run({ completedAtMs: base.nowMs, conclusion: 'success', status: 'completed' });
        const release = run({ id: '2', name: 'Release macOS', status: 'queued' });
        expect(nextFollowStep({ ...base, runs: [ci, release] })).toEqual({
            kind: 'wait',
            waitingFor: ['Release macOS'],
        });
        expect(
            nextFollowStep({
                ...base,
                runs: [ci, { ...release, conclusion: 'skipped', status: 'completed' }],
            }),
        ).toEqual({ kind: 'done' });
    });
});

describe('followCommit', () => {
    const wait = async () => {};
    const completed = (id: string, name: string, conclusion: string) => ({
        conclusion,
        id,
        name,
        status: 'completed',
    });

    it('watches a downstream run that appears after the upstream completes and reports failures', async () => {
        const listRuns = vi
            .fn()
            .mockResolvedValueOnce([completed('1', 'CI', 'success')])
            .mockResolvedValue([
                completed('1', 'CI', 'success'),
                completed('2', 'Release macOS', 'failure'),
            ]);
        const isRunGood = vi.fn((id: string) => Promise.resolve(id === '1'));
        const failed = await followCommit('sha', isRunGood, { chains, listRuns, wait });
        expect(isRunGood.mock.calls.map(([id]) => id)).toEqual(['1', '2']);
        expect(failed.map((entry) => entry.name)).toEqual(['Release macOS']);
    });

    it('returns no failures when every run succeeded', async () => {
        const listRuns = vi.fn().mockResolvedValue([completed('1', 'Guards', 'success')]);
        expect(
            await followCommit('sha', () => Promise.resolve(true), { chains, listRuns, wait }),
        ).toEqual([]);
    });

    it('keeps following through a long offline window, but fails at once on HTTP 4xx', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const listRuns = vi.fn();
        for (let index = 0; index < 7; index += 1)
            listRuns.mockRejectedValueOnce(new Error('connect: connection refused'));
        listRuns.mockResolvedValue([completed('1', 'Guards', 'success')]);
        expect(
            await followCommit('sha', () => Promise.resolve(true), { chains, listRuns, wait }),
        ).toEqual([]);
        const missing = vi.fn().mockRejectedValue(new Error('gh: Not Found (HTTP 404)'));
        await expect(
            followCommit('sha', () => Promise.resolve(true), { chains, listRuns: missing, wait }),
        ).rejects.toThrow('HTTP 404');
        expect(missing).toHaveBeenCalledTimes(1);
    });
});

describe('resolveCommitSha', () => {
    const wait = async () => {};
    const full = 'a'.repeat(40);

    it('retries dropped connections until the lookup recovers', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const lookup = vi.fn();
        for (let index = 0; index < 6; index += 1) lookup.mockRejectedValueOnce(new Error('EOF'));
        lookup.mockResolvedValue(full);
        expect(await resolveCommitSha('aaaa', { lookup, wait })).toBe(full);
        expect(lookup).toHaveBeenCalledTimes(7);
    });

    it('fails at once on an HTTP 4xx answer or a malformed SHA', async () => {
        const missing = vi
            .fn()
            .mockRejectedValue(new Error('gh: No commit found for SHA: aaaa (HTTP 422)'));
        await expect(resolveCommitSha('aaaa', { lookup: missing, wait })).rejects.toThrow(
            'HTTP 422',
        );
        expect(missing).toHaveBeenCalledTimes(1);
        const malformed = vi.fn().mockResolvedValue('');
        await expect(resolveCommitSha('aaaa', { lookup: malformed, wait })).rejects.toThrow(
            'could not resolve commit aaaa',
        );
    });
});

describe('followSupersedingRuns', () => {
    const cancelled = run({ conclusion: 'cancelled', id: '10', status: 'completed' });
    const noWait = () => Promise.resolve();
    const noFailedJobs = () => Promise.resolve<string[]>([]);
    const origin = (conclusion: string) => ({
        branch: 'main',
        conclusion,
        event: 'push',
        workflowId: '7',
    });

    it('follows the newer push run that cancelled this one when its commit contains this commit', async () => {
        const isRunGood = vi.fn(() => Promise.resolve(true));
        const result = await followSupersedingRuns(cancelled, 'a'.repeat(40), isRunGood, {
            contains: (base, head) =>
                Promise.resolve(base === 'a'.repeat(40) && head === 'b'.repeat(40)),
            listBranchRuns: () =>
                Promise.resolve([
                    { id: '11', sha: 'b'.repeat(40) },
                    { id: '10', sha: 'a'.repeat(40) },
                ]),
            readRun: () => Promise.resolve(origin('cancelled')),
            readFailedJobs: noFailedJobs,
        });
        expect(result).toBe(true);
        expect(isRunGood).toHaveBeenCalledWith('11');
    });

    it('retries a dropped connection on every read while following a superseding run', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const timeout = new Error('net/http: TLS handshake timeout');
        const flaky = <T>(value: T) =>
            vi.fn().mockRejectedValueOnce(timeout).mockResolvedValue(value);
        const readFailedJobs = flaky<string[]>([]);
        const readRun = flaky(origin('cancelled'));
        const listBranchRuns = flaky([{ id: '11', sha: 'b'.repeat(40) }]);
        const contains = flaky(true);
        const result = await followSupersedingRuns(
            cancelled,
            'a'.repeat(40),
            () => Promise.resolve(true),
            { contains, listBranchRuns, readFailedJobs, readRun, wait: noWait },
        );
        expect(result).toBe(true);
        for (const read of [readFailedJobs, readRun, listBranchRuns, contains])
            expect(read).toHaveBeenCalledTimes(2);
    });

    it('chases a superseding run that was itself cancelled, and reports a real failure as failed', async () => {
        const conclusions = new Map([
            ['10', 'cancelled'],
            ['11', 'cancelled'],
            ['12', 'failure'],
        ]);
        const isRunGood = vi.fn((runId: string) => Promise.resolve(runId === 'never'));
        const result = await followSupersedingRuns(cancelled, 'a', isRunGood, {
            contains: () => Promise.resolve(true),
            listBranchRuns: () =>
                Promise.resolve([
                    { id: '12', sha: 'c' },
                    { id: '11', sha: 'b' },
                ]),
            readRun: (runId) => Promise.resolve(origin(conclusions.get(runId) ?? '')),
            readFailedJobs: noFailedJobs,
        });
        expect(result).toBe(false);
        expect(isRunGood.mock.calls).toEqual([['12']]);
    });

    it('fails a cancelled run whose job had already failed, even when a newer run succeeds', async () => {
        const conclusions = new Map([
            ['10', 'cancelled'],
            ['11', 'cancelled'],
        ]);
        const failedJobs = new Map([['11', ['checks']]]);
        const isRunGood = vi.fn(() => Promise.resolve(false));
        const listBranchRuns = vi.fn(() => Promise.resolve([{ id: '11', sha: 'b' }]));
        const dependencies = {
            contains: () => Promise.resolve(true),
            listBranchRuns,
            readFailedJobs: (runId: string) => Promise.resolve(failedJobs.get(runId) ?? []),
            readRun: (runId: string) => Promise.resolve(origin(conclusions.get(runId) ?? '')),
        };
        // The merge commit's own run: its checks job failed before the next merge cancelled it.
        failedJobs.set('10', ['checks']);
        expect(
            await followSupersedingRuns(cancelled, 'a', () => Promise.resolve(true), dependencies),
        ).toBe(false);
        expect(listBranchRuns).not.toHaveBeenCalled();

        // A successor that failed a job before it too was cancelled is a failure, not unverified.
        failedJobs.delete('10');
        expect(await followSupersedingRuns(cancelled, 'a', isRunGood, dependencies)).toBe(false);
        expect(isRunGood).toHaveBeenCalledWith('11');
    });

    it('reports a run cancelled before any job failed as unverified when no newer run contains it', async () => {
        const isRunGood = vi.fn(() => Promise.resolve(true));
        const notSuperseded = await followSupersedingRuns(cancelled, 'a', isRunGood, {
            contains: () => Promise.resolve(false),
            listBranchRuns: () => Promise.resolve([{ id: '11', sha: 'b' }]),
            readRun: () => Promise.resolve(origin('cancelled')),
            readFailedJobs: noFailedJobs,
            wait: noWait,
        });
        const manuallyCancelled = await followSupersedingRuns(cancelled, 'a', isRunGood, {
            listBranchRuns: () => Promise.resolve([{ id: '10', sha: 'a' }]),
            readRun: () => Promise.resolve(origin('cancelled')),
            readFailedJobs: noFailedJobs,
            wait: noWait,
        });
        // A manual cancel or a sibling's rerun proves nothing about the commit either, so neither reads as a failure.
        expect([notSuperseded, manuallyCancelled]).toEqual(['unverified', 'unverified']);
        expect(isRunGood).not.toHaveBeenCalled();
    });

    it('keeps chasing a busy main past five cancelled successors to the run that finished', async () => {
        const conclusions = new Map(
            Array.from({ length: 7 }, (_, index) => [String(10 + index), 'cancelled']),
        );
        conclusions.set('16', 'success');
        const listings = Array.from({ length: 6 }, (_, index) => [
            { id: String(11 + index), sha: `sha-${11 + index}` },
        ]);
        const isRunGood = vi.fn((runId: string) => Promise.resolve(runId === '16'));
        const result = await followSupersedingRuns(cancelled, 'sha-10', isRunGood, {
            contains: () => Promise.resolve(true),
            listBranchRuns: () => Promise.resolve(listings.shift() ?? []),
            readRun: (runId) => Promise.resolve(origin(conclusions.get(runId) ?? '')),
            readFailedJobs: noFailedJobs,
            wait: noWait,
        });
        expect(result).toBe(true);
        expect(isRunGood).toHaveBeenLastCalledWith('16');
    });

    it('follows a cancelled workflow_run downstream to the newer run of the same event', async () => {
        const listBranchRuns = vi.fn(() => Promise.resolve([{ id: '11', sha: 'b' }]));
        const isRunGood = vi.fn(() => Promise.resolve(true));
        const result = await followSupersedingRuns(cancelled, 'a', isRunGood, {
            contains: () => Promise.resolve(true),
            listBranchRuns,
            readRun: () => Promise.resolve({ ...origin('cancelled'), event: 'workflow_run' }),
            readFailedJobs: noFailedJobs,
            wait: noWait,
        });
        expect(result).toBe(true);
        expect(listBranchRuns).toHaveBeenCalledWith('7', 'main', 'workflow_run');
    });

    it('reports a commit as unverified, not failed, when every successor it followed was cancelled', async () => {
        const listings = [[{ id: '11', sha: 'b' }]];
        const isRunGood = vi.fn(() => Promise.resolve(false));
        const result = await followSupersedingRuns(cancelled, 'a', isRunGood, {
            contains: () => Promise.resolve(true),
            listBranchRuns: () => Promise.resolve(listings.shift() ?? [{ id: '11', sha: 'b' }]),
            readRun: () => Promise.resolve(origin('cancelled')),
            readFailedJobs: noFailedJobs,
            wait: noWait,
        });
        expect(result).toBe('unverified');
    });

    it('keeps listing until the superseding run appears, since GitHub can list it after the cancellation', async () => {
        const listings = [
            [{ id: '10', sha: 'a' }],
            [{ id: '10', sha: 'a' }],
            [{ id: '11', sha: 'b' }],
        ];
        const listBranchRuns = vi.fn(() => Promise.resolve(listings.shift() ?? []));
        const isRunGood = vi.fn(() => Promise.resolve(true));
        const result = await followSupersedingRuns(cancelled, 'a', isRunGood, {
            contains: () => Promise.resolve(true),
            listBranchRuns,
            readRun: () => Promise.resolve(origin('cancelled')),
            readFailedJobs: noFailedJobs,
            wait: noWait,
        });
        expect(result).toBe(true);
        expect(listBranchRuns).toHaveBeenCalledTimes(3);
        expect(isRunGood).toHaveBeenCalledWith('11');
    });
});

describe('runner capacity cancellations', () => {
    const notAcquired = [
        'The job was not acquired by Runner of type hosted even after multiple attempts',
        'Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.',
    ];
    const jobs: CapacityJob[] = [
        { name: 'lint', conclusion: 'success' },
        { name: 'unit (1/3)', conclusion: 'cancelled', annotations: notAcquired },
        { name: 'bundle budget', conclusion: 'cancelled', annotations: notAcquired },
        { name: 'CI gate', conclusion: 'failure' },
    ];

    it('names the jobs no runner picked up when that alone turned the run red', async () => {
        expect(runnerNotAcquiredJobs(jobs)).toEqual(['unit (1/3)', 'bundle budget']);
        expect(await readRunnerNotAcquired('7', () => Promise.resolve(jobs))).toEqual([
            'unit (1/3)',
            'bundle budget',
        ]);
        expect(formatRunnerNotAcquired('7', ['unit (1/3)'])).toContain('gh run rerun 7 --failed');
    });

    it('keeps an ordinary failure when a real job failed or a cancellation has another cause', () => {
        expect(
            runnerNotAcquiredJobs([...jobs, { name: 'typecheck', conclusion: 'failure' }]),
        ).toBeUndefined();
        expect(
            runnerNotAcquiredJobs([
                ...jobs,
                { name: 'e2e', conclusion: 'cancelled', annotations: [] },
            ]),
        ).toBeUndefined();
        expect(runnerNotAcquiredJobs([{ name: 'CI gate', conclusion: 'failure' }])).toBeUndefined();
    });

    it('fails closed when the jobs or their annotations cannot be read', async () => {
        expect(
            await readRunnerNotAcquired('7', () => Promise.reject(new Error('HTTP 404'))),
        ).toBeUndefined();
    });
});
