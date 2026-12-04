/**
 * Commit-following mode for `watch-ci.ts --sha <commit>`. A merged release is three runs on one commit: the Guards and
 * CI runs started by the push, then the "Release macOS" run that `.github/workflows/release.yml` starts through `on:
 * workflow_run` once CI completes. That last run does not exist when the watcher starts, so this module lists every run
 * of the commit repeatedly, hands each new run to the caller's single-run watcher (the shared poller, notification, and
 * backoff machinery in `watch-ci.ts`), and keeps waiting while a `workflow_run` downstream of a finished run has not
 * appeared yet.
 */

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { parse as parseYaml } from 'yaml';

import { execFileAsync } from './exec';

const POLL_INTERVAL_MS = 15_000;
/**
 * How long a head may go without any run before the watcher gives up; GitHub normally creates runs within a minute.
 */
const RUN_START_TIMEOUT_MS = 600_000;
/**
 * How long to wait for a `workflow_run` downstream to appear after the upstream run completed successfully. GitHub
 * queues the downstream run within seconds, so three minutes absorbs a slow event delivery. Past it the downstream is
 * assumed not to apply to this commit (a `branches` or `event` filter is not evaluated here) and the watcher stops
 * waiting for it instead of hanging.
 */
export const DOWNSTREAM_GRACE_MS = 180_000;
/**
 * Consecutive failed run listings tolerated before the watcher gives up, matching `watch-ci-pr.ts`.
 */
const MAX_LIST_FAILURES = 5;

const WORKFLOWS_DIRECTORY = fileURLToPath(new URL('../.github/workflows/', import.meta.url));

/**
 * One workflow run of the followed commit, as listed by the Actions API. `completedAtMs` is when this watcher first saw
 * the run completed; it anchors the downstream grace window.
 */
export interface CommitRun {
    completedAtMs?: number;
    conclusion: string;
    id: string;
    name: string;
    status: string;
}

export type FollowStep =
    { kind: 'done' } | { kind: 'timeout' } | { kind: 'wait'; waitingFor: string[] };

function readWorkflowRunDeclaration(document: unknown): { name: string; upstream: string[] } {
    if (typeof document !== 'object' || document === null) return { name: '', upstream: [] };
    const { name, on } = document as { name?: unknown; on?: unknown };
    if (typeof name !== 'string' || typeof on !== 'object' || on === null) {
        return { name: '', upstream: [] };
    }
    const upstream = (on as { workflow_run?: { workflows?: unknown } }).workflow_run?.workflows;
    return {
        name,
        upstream: Array.isArray(upstream)
            ? upstream.filter((entry): entry is string => typeof entry === 'string')
            : [],
    };
}

/**
 * Maps an upstream workflow name to the names of workflows that declare `on: workflow_run: workflows: [upstream]`.
 * Workflow files are read as data; a file without a `name` falls back to nothing because GitHub then names the run
 * after its path, which a `workflow_run` list cannot reference reliably.
 */
export function parseWorkflowRunChains(documents: readonly unknown[]): Map<string, string[]> {
    const chains = new Map<string, string[]>();
    for (const document of documents) {
        const { name, upstream } = readWorkflowRunDeclaration(document);
        for (const upstreamName of upstream) {
            chains.set(upstreamName, [...(chains.get(upstreamName) ?? []), name]);
        }
    }
    return chains;
}

/**
 * Whether a finished run counts as success. A downstream whose jobs are all skipped (the release workflow on an
 * ordinary commit) concludes `skipped`, which means nothing was wrong.
 */
export function isSuccessfulConclusion(conclusion: string): boolean {
    return conclusion === 'success' || conclusion === 'skipped';
}

/**
 * The next step for the runs seen on the commit so far. Done needs at least one run, every run completed, and no
 * downstream of a successfully completed run still inside its grace window. A failed or cancelled upstream never waits
 * for its downstream: the overall result is already a failure.
 */
export function nextFollowStep({
    chains,
    nowMs,
    runs,
    waitedMs,
}: {
    chains: ReadonlyMap<string, readonly string[]>;
    nowMs: number;
    runs: readonly CommitRun[];
    waitedMs: number;
}): FollowStep {
    if (runs.length === 0) {
        return waitedMs >= RUN_START_TIMEOUT_MS
            ? { kind: 'timeout' }
            : { kind: 'wait', waitingFor: [] };
    }
    const waitingFor = runs.filter((run) => run.status !== 'completed').map((run) => run.name);
    const present = new Set(runs.map((run) => run.name));
    const succeeded = runs.filter(
        (run) => run.status === 'completed' && run.conclusion === 'success',
    );
    for (const run of succeeded) {
        const isInGrace = nowMs - (run.completedAtMs ?? nowMs) < DOWNSTREAM_GRACE_MS;
        const missing = (chains.get(run.name) ?? []).filter(
            (downstream) => !present.has(downstream),
        );
        if (isInGrace) waitingFor.push(...missing);
    }
    return waitingFor.length === 0 ? { kind: 'done' } : { kind: 'wait', waitingFor };
}

async function readChains(): Promise<Map<string, string[]>> {
    const files = (await readdir(WORKFLOWS_DIRECTORY)).filter((file) => /\.ya?ml$/u.test(file));
    const documents = await Promise.all(
        files.map(
            async (file) =>
                parseYaml(await readFile(join(WORKFLOWS_DIRECTORY, file), 'utf8')) as unknown,
        ),
    );
    return parseWorkflowRunChains(documents);
}

/**
 * `gh api` fills these placeholders from the checkout's repository. REST, not `gh run list`: the GraphQL budget is
 * shared by every local session.
 */
const REPOSITORY_PATH = 'repos/{owner}/{repo}';

async function ghApi(path: string, jq: string): Promise<string> {
    const { stdout } = await execFileAsync(
        'gh',
        ['api', `${REPOSITORY_PATH}/${path}`, '--jq', jq],
        { timeout: 60_000 },
    );
    return stdout.trim();
}

/**
 * Seams for {@link resolveCommitSha}; production reads GitHub and waits in real time.
 */
export interface ResolveDependencies {
    lookup?: (sha: string) => Promise<string>;
    wait?: (ms: number) => Promise<unknown>;
}

/**
 * Runs one GitHub read, retrying a transport failure (`EOF`, a TLS handshake timeout) up to {@link MAX_LIST_FAILURES}
 * times at the poll cadence; an HTTP 4xx answer (an unknown SHA, missing auth) fails at once. A dropped connection
 * right after a merge used to end the watcher before it followed anything, and later one ended it while it followed the
 * run that superseded a cancelled one, so every read outside the shared run poller goes through here.
 */
async function withTransientRetry<T>(
    label: string,
    read: () => Promise<T>,
    wait: (ms: number) => Promise<unknown> = sleep,
): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
        try {
            // eslint-disable-next-line no-await-in-loop -- retry loop: each attempt waits for the previous one
            return await read();
        } catch (error) {
            if (attempt >= MAX_LIST_FAILURES || /\(HTTP 4\d\d\)/u.test(String(error))) throw error;
            console.error(`${label} failed (retrying): ${String(error)}`);
            // eslint-disable-next-line no-await-in-loop -- retry loop: fixed cadence
            await wait(POLL_INTERVAL_MS);
        }
    }
}

/**
 * Resolves a full or abbreviated commit SHA to the full SHA through the API, which also accepts short forms, so a merge
 * commit that is not fetched locally still resolves. Transport failures retry (`withTransientRetry`); a malformed SHA
 * fails at once.
 */
export async function resolveCommitSha(
    sha: string,
    {
        lookup = (value) => ghApi(`commits/${value}`, '.sha'),
        wait = sleep,
    }: ResolveDependencies = {},
): Promise<string> {
    const full = await withTransientRetry('commit lookup', () => lookup(sha), wait);
    if (!/^[0-9a-f]{40}$/u.test(full)) throw new Error(`could not resolve commit ${sha}`);
    return full;
}

async function listCommitRuns(sha: string): Promise<Array<Omit<CommitRun, 'completedAtMs'>>> {
    const output = await ghApi(
        `actions/runs?head_sha=${sha}&per_page=100`,
        '.workflow_runs[] | [.id, .name, .status, (.conclusion // "")] | @tsv',
    );
    return output
        .split('\n')
        .filter(Boolean)
        .map((line) => {
            const [id = '', name = '', status = '', conclusion = ''] = line.split('\t', 4);
            return { conclusion, id, name, status };
        });
}

/**
 * Seams for tests and for the caller's single-run watcher; production reads GitHub and waits in real time.
 */
export interface FollowDependencies {
    chains?: ReadonlyMap<string, readonly string[]>;
    listRuns?: (sha: string) => Promise<Array<Omit<CommitRun, 'completedAtMs'>>>;
    wait?: (ms: number) => Promise<unknown>;
}

/**
 * Follows every workflow run of `sha`, including `workflow_run` downstreams that appear after an upstream completes,
 * handing each run to `isRunGood` exactly once. Returns the runs that failed; empty means every run succeeded. Throws
 * when no run ever starts or run listing keeps failing.
 */
export async function followCommit(
    sha: string,
    isRunGood: (runId: string) => Promise<boolean>,
    { chains, listRuns = listCommitRuns, wait = sleep }: FollowDependencies = {},
): Promise<CommitRun[]> {
    const resolvedChains = chains ?? (await readChains());
    const startedAt = Date.now();
    const seen = new Map<string, CommitRun>();
    const watchers = new Map<string, Promise<boolean>>();
    let failedReads = 0;
    for (;;) {
        try {
            // eslint-disable-next-line no-await-in-loop -- follow loop: each iteration observes then sleeps
            const listed = await listRuns(sha);
            failedReads = 0;
            for (const run of listed) {
                const previous = seen.get(run.id);
                const completedAtMs =
                    run.status === 'completed'
                        ? (previous?.completedAtMs ?? Date.now())
                        : undefined;
                seen.set(run.id, { ...run, completedAtMs });
                if (!watchers.has(run.id)) watchers.set(run.id, isRunGood(run.id));
            }
        } catch (error) {
            failedReads += 1;
            if (failedReads >= MAX_LIST_FAILURES) throw error;
            console.error(`run lookup failed (retrying): ${String(error)}`);
            // eslint-disable-next-line no-await-in-loop -- follow loop: fixed cadence
            await wait(POLL_INTERVAL_MS);
            continue;
        }
        const step = nextFollowStep({
            chains: resolvedChains,
            nowMs: Date.now(),
            runs: Array.from(seen.values()),
            waitedMs: Date.now() - startedAt,
        });
        if (step.kind === 'timeout') throw new Error(`no workflow run started for commit ${sha}`);
        if (step.kind === 'done') break;
        // eslint-disable-next-line no-await-in-loop -- follow loop: fixed cadence
        await wait(POLL_INTERVAL_MS);
    }
    const failed: CommitRun[] = [];
    const entries = Array.from(watchers);
    for (const [id, watcher] of entries) {
        // eslint-disable-next-line no-await-in-loop -- every listed run is already completed, so these settle at once
        if (!(await watcher)) failed.push(seen.get(id) as CommitRun);
    }
    return failed;
}

/**
 * How many superseding pushes to chase before giving up as unverified; each hop is one more merge landing on `main`
 * while the previous run was still going. Five was too few: parallel sessions merged six times within one CI run, and
 * two watchers reported a commit failed while the sixth successor, which contained it, succeeded.
 */
const MAX_SUPERSEDING_HOPS = 20;

/**
 * How many times to list a cancelled push run's workflow for its successor before treating the cancellation as real.
 * GitHub can report the cancellation before the newer run appears in the workflow's run list, so one listing missed a
 * successor that existed and reported a superseded `main` run as failed.
 */
const SUPERSEDING_DISCOVERY_ATTEMPTS = 8;

interface RunOrigin {
    branch: string;
    conclusion: string;
    event: string;
    workflowId: string;
}

/**
 * Seams for {@link followSupersedingRuns}; production reads GitHub.
 */
export interface SupersedeDependencies {
    /**
     * Whether `head` contains `base`.
     */
    contains?: (base: string, head: string) => Promise<boolean>;
    /**
     * Runs of one workflow on one branch started by one event, newest first.
     */
    listBranchRuns?: (
        workflowId: string,
        branch: string,
        event: string,
    ) => Promise<Array<{ id: string; sha: string }>>;
    readRun?: (runId: string) => Promise<RunOrigin>;
    /**
     * Names of the run's latest-attempt jobs that finished as `failure` or `timed_out` before the run was cancelled.
     */
    readFailedJobs?: (runId: string) => Promise<string[]>;
    /**
     * Waits between successor listings.
     */
    wait?: (milliseconds: number) => Promise<unknown>;
}

async function readRunOrigin(runId: string): Promise<RunOrigin> {
    const [workflowId = '', branch = '', event = '', conclusion = ''] = (
        await ghApi(
            `actions/runs/${runId}`,
            '[.workflow_id, .head_branch, .event, (.conclusion // "")] | @tsv',
        )
    ).split('\t', 4);
    return { branch, conclusion, event, workflowId };
}

/**
 * Events whose cancelled runs a newer run of the same workflow can supersede: a push to the branch, and a
 * `workflow_run` downstream such as Release macOS, which its own concurrency group cancels when the next upstream CI
 * run completes.
 */
const SUPERSEDABLE_EVENTS = new Set(['push', 'workflow_run']);

async function listBranchRuns(
    workflowId: string,
    branch: string,
    event: string,
): Promise<Array<{ id: string; sha: string }>> {
    const output = await ghApi(
        `actions/workflows/${workflowId}/runs?branch=${encodeURIComponent(branch)}&event=${encodeURIComponent(event)}&per_page=10`,
        '.workflow_runs[] | [.id, .head_sha] | @tsv',
    );
    return output
        .split('\n')
        .filter(Boolean)
        .map((line) => {
            const [id = '', runSha = ''] = line.split('\t', 2);
            return { id, sha: runSha };
        });
}

/**
 * A CI run has about twenty jobs, so one 100-job page holds every job of its latest attempt. A job GitHub cancelled
 * reports `cancelled`, not `failure`, even when its step exited non-zero on the cancellation signal.
 */
async function readFailedRunJobs(runId: string): Promise<string[]> {
    const output = await ghApi(
        `actions/runs/${runId}/jobs?filter=latest&per_page=100`,
        '.jobs[] | select(.status == "completed" and (.conclusion == "failure" or .conclusion == "timed_out")) | .name',
    );
    return output.split('\n').filter(Boolean);
}

/**
 * The check-run annotation GitHub leaves on a job it cancelled because no hosted runner picked it up (seen on macOS
 * arm64 under capacity pressure, after about fifteen minutes in the queue). Nothing in such a job ran.
 */
const RUNNER_NOT_ACQUIRED = 'was not acquired by Runner';

/**
 * Jobs that only aggregate other jobs' results, so their failure follows from a job that never ran.
 */
const DERIVED_GATE_JOBS = new Set(['CI gate']);

const FAILED_JOB_CONCLUSIONS = new Set(['failure', 'timed_out', 'startup_failure']);

export interface CapacityJob {
    annotations?: string[];
    conclusion: string;
    name: string;
}

/**
 * The jobs of a red run that no hosted runner ever picked up, when that alone explains the red: every cancelled job
 * carries the not-acquired annotation and nothing but a derived gate failed. Returns `undefined` for anything else (a
 * real failure, a cancellation for another reason, missing annotations), so the caller keeps its ordinary failure.
 */
export function runnerNotAcquiredJobs(jobs: readonly CapacityJob[]): string[] | undefined {
    const notAcquired: string[] = [];
    for (const job of jobs) {
        if (job.conclusion === 'cancelled') {
            if (!job.annotations?.some((message) => message.includes(RUNNER_NOT_ACQUIRED)))
                return undefined;
            notAcquired.push(job.name);
        } else if (FAILED_JOB_CONCLUSIONS.has(job.conclusion) && !DERIVED_GATE_JOBS.has(job.name)) {
            return undefined;
        }
    }
    return notAcquired.length > 0 ? notAcquired : undefined;
}

async function readCapacityJobs(runId: string): Promise<CapacityJob[]> {
    const output = await ghApi(
        `actions/runs/${runId}/jobs?filter=latest&per_page=100`,
        '.jobs[] | [.id, .conclusion, .name] | @tsv',
    );
    const jobs = output
        .split('\n')
        .filter(Boolean)
        .map((line) => {
            const [id = '', conclusion = '', name = ''] = line.split('\t', 3);
            return { id, conclusion, name };
        });
    return Promise.all(
        jobs.map(async ({ id, ...job }) =>
            job.conclusion === 'cancelled'
                ? {
                      ...job,
                      annotations: (
                          await ghApi(`check-runs/${id}/annotations`, '.[].message')
                      ).split('\n'),
                  }
                : job,
        ),
    );
}

/**
 * Reads whether a finished red run failed only because hosted runners were never acquired. Fails closed: a lookup error
 * reads as an ordinary failure.
 */
export async function readRunnerNotAcquired(
    runId: string,
    readJobs: (runId: string) => Promise<CapacityJob[]> = readCapacityJobs,
): Promise<string[] | undefined> {
    try {
        return runnerNotAcquiredJobs(await readJobs(runId));
    } catch {
        return undefined;
    }
}

/**
 * What to do about a run no runner picked up. Rerunning is safe only without a newer run on the branch: on `main` a
 * rerun joins the shared `ci-refs/heads/main` concurrency group and cancels the newer run that already contains it.
 */
export function formatRunnerNotAcquired(runId: string, jobs: readonly string[]): string {
    return `RUNNER NOT ACQUIRED: run ${runId}: no hosted runner picked up ${jobs.join(', ')}, so none of them ran. Rerun once with \`gh run rerun ${runId} --failed\` unless a newer run on this branch already contains the commit.`;
}

async function hasCommitAncestor(base: string, head: string): Promise<boolean> {
    const status = await ghApi(`compare/${base}...${head}`, '.status');
    return status === 'ahead' || status === 'identical';
}

/**
 * Resolves a run that `concurrency: cancel-in-progress` cancelled because a newer push to the same branch started the
 * same workflow, directly or through a `workflow_run` trigger. On `main` that happens whenever another pull request
 * merges while this commit's CI is running: the cancelled run proves nothing, and the newer run, whose commit contains
 * this one, is the evidence to wait for. Returns whether that newest run (chasing further supersessions) succeeded,
 * `undefined` when the run was not superseded, or `'unverified'` when every successor it followed was cancelled too: a
 * cancelled run proves nothing either way, so the commit needs the next `main` run that contains it. A cancelled run
 * with a job that had already failed is a failure (`false`), whatever its successors report.
 */
export async function followSupersedingRuns(
    run: CommitRun,
    sha: string,
    isRunGood: (runId: string) => Promise<boolean>,
    {
        contains: containsOnce = hasCommitAncestor,
        listBranchRuns: listRunsOnce = listBranchRuns,
        readRun: readRunOnce = readRunOrigin,
        readFailedJobs: readFailedJobsOnce = readFailedRunJobs,
        wait = sleep,
    }: SupersedeDependencies = {},
): Promise<boolean | 'unverified' | undefined> {
    const contains = (base: string, head: string) =>
        withTransientRetry('commit comparison', () => containsOnce(base, head), wait);
    const listRuns = (workflowId: string, branch: string, event: string) =>
        withTransientRetry('successor lookup', () => listRunsOnce(workflowId, branch, event), wait);
    const readRun = (runId: string) =>
        withTransientRetry('run lookup', () => readRunOnce(runId), wait);
    const readFailedJobs = (runId: string) =>
        withTransientRetry('job lookup', () => readFailedJobsOnce(runId), wait);
    const findSuccessor = async (origin: RunOrigin, current: { id: string; sha: string }) => {
        for (let attempt = 0; attempt < SUPERSEDING_DISCOVERY_ATTEMPTS; attempt += 1) {
            // eslint-disable-next-line no-await-in-loop -- each listing waits for the previous one to miss
            if (attempt > 0) await wait(POLL_INTERVAL_MS);
            // eslint-disable-next-line no-await-in-loop -- see above
            const candidates = await listRuns(origin.workflowId, origin.branch, origin.event);
            const newer = candidates.find((candidate) => candidate.sha !== current.sha);
            // eslint-disable-next-line no-await-in-loop -- see above
            if (newer && (await contains(current.sha, newer.sha))) return newer;
        }
        return;
    };
    let current = { id: run.id, sha };
    for (let hop = 0; hop <= MAX_SUPERSEDING_HOPS; hop += 1) {
        // eslint-disable-next-line no-await-in-loop -- each hop depends on the run the previous one found
        const origin = await readRun(current.id);
        if (origin.conclusion !== 'cancelled' || !SUPERSEDABLE_EVENTS.has(origin.event))
            return hop === 0 ? undefined : false;
        // A job that already failed stays a failure: a successor compares diff-relative gates (the source-size
        // ratchet, changed-scope React Doctor) against its own push, so it cannot reproduce what this run caught.
        // eslint-disable-next-line no-await-in-loop -- see above
        const failedJobs = await readFailedJobs(current.id);
        if (failedJobs.length > 0) {
            console.log(
                `${run.name} (run ${current.id}) was cancelled after ${failedJobs.join(', ')} failed; a newer run cannot clear that`,
            );
            return false;
        }
        if (hop === MAX_SUPERSEDING_HOPS) break;
        // eslint-disable-next-line no-await-in-loop -- see above
        const newer = await findSuccessor(origin, current);
        // No newer run contains it yet: a run cancelled before any job failed (a sibling's rerun or a manual cancel
        // in the shared `ci-<ref>` concurrency group) proves nothing about this commit, so it is unverified, not failed.
        if (!newer) return 'unverified';
        console.log(
            `${run.name} (run ${current.id}) was cancelled by a newer push; following run ${newer.id} on ${newer.sha.slice(0, 9)}, which contains it`,
        );
        current = newer;
        // eslint-disable-next-line no-await-in-loop -- see above
        if (await isRunGood(current.id)) return true;
    }
    return 'unverified';
}

/**
 * Resolves `sha`, follows its runs with `isRunGood`, and prints each failed or unverified run by name. A run cancelled
 * by a newer push is replaced by that push's run of the same workflow; when no such successor exists or every one was
 * cancelled too, the run is unverified rather than failed.
 */
export async function followAndReport(
    sha: string,
    isRunGood: (runId: string) => Promise<boolean>,
): Promise<{ failed: CommitRun[]; unverified: CommitRun[] }> {
    const fullSha = await resolveCommitSha(sha);
    console.log(`following every workflow run of commit ${fullSha}`);
    const finished = await followCommit(fullSha, isRunGood);
    const failed: CommitRun[] = [];
    const unverified: CommitRun[] = [];
    for (const run of finished) {
        const superseded =
            run.conclusion === 'cancelled'
                ? // eslint-disable-next-line no-await-in-loop -- reported in order, and at most one or two runs ever fail
                  await followSupersedingRuns(run, fullSha, isRunGood)
                : undefined;
        if (superseded === true) continue;
        if (superseded === 'unverified') {
            unverified.push(run);
            console.error(
                `UNVERIFIED: ${run.name} (run ${run.id}): cancelled before any job failed, and no newer run containing this commit finished; watch the next main run instead of rerunning this one`,
            );
            continue;
        }
        // A run no hosted runner picked up ran nothing on this commit: unverified, like a cancelled run, not failed.
        // eslint-disable-next-line no-await-in-loop -- see above
        const notAcquired = await readRunnerNotAcquired(run.id);
        if (notAcquired) {
            unverified.push(run);
            console.error(
                `UNVERIFIED: ${run.name} (run ${run.id}): ${formatRunnerNotAcquired(run.id, notAcquired)}`,
            );
            continue;
        }
        failed.push(run);
        console.error(`FAILED: ${run.name} (run ${run.id}): ${run.conclusion || 'failed'}`);
    }
    return { failed, unverified };
}
