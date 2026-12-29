import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const workflow = await readFile(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
const setupAction = await readFile(
    new URL('../../.github/actions/setup-caxri-job/action.yml', import.meta.url),
    'utf8',
);

interface WorkflowStep {
    env?: Record<string, string>;
    name?: string;
    run?: string;
    with?: Record<string, string>;
}

interface WorkflowJob {
    'if'?: string;
    'needs'?: string[] | string;
    'outputs'?: Record<string, string>;
    'runs-on'?: string;
    'steps'?: WorkflowStep[];
}

const ciDocument = parse(workflow) as { jobs: Record<string, WorkflowJob> };
const setupDocument = parse(setupAction) as { runs: { steps: WorkflowStep[] } };

function setupStep(name: string): WorkflowStep {
    const step = setupDocument.runs.steps.find((entry) => entry.name === name);
    if (!step) throw new Error(`Missing setup step: ${name}`);
    return step;
}

describe('CI platform routing contract', () => {
    it('runs portable Vitest shards on Linux and macOS-native suites on a single macos-15 job', () => {
        const portable = ciDocument.jobs.unit;
        const macos = ciDocument.jobs['unit-macos'];
        const retryPolicy = ciDocument.jobs['retry-policy'];
        const gateStep = ciDocument.jobs.ci.steps?.find(
            (step) => step.name === 'Verify required execution path',
        );
        expect(retryPolicy.outputs?.run_unit_macos).toBe(
            '${{ steps.policy.outputs.run_unit_macos }}',
        );
        expect(retryPolicy.outputs?.run_chat_switch_performance).toBe(
            '${{ steps.policy.outputs.run_chat_switch_performance }}',
        );
        expect(portable['runs-on']).toBe('ubuntu-latest');
        expect(macos['runs-on']).toBe('macos-15');
        expect(macos.needs).toBe('retry-policy');
        expect(macos.if?.replaceAll(/\s+/gu, ' ').trim()).toBe(
            `needs.retry-policy.outputs.run_unit_macos == 'true' && ( ${portable.if?.replaceAll(/\s+/gu, ' ').trim()} )`,
        );
        expect(gateStep?.env?.RUN_UNIT_MACOS).toBe(
            '${{ needs.retry-policy.outputs.run_unit_macos }}',
        );
        expect(gateStep?.run).toContain(
            'if test "$CHECKS_SCOPE" = full || test "$RUN_UNIT_MACOS" = true; then',
        );
        expect(gateStep?.run).toContain(
            'elif test "$CHECKS_SCOPE" = affected && test "$RUN_UNIT_MACOS" = false; then',
        );

        const portableSetup = portable.steps?.find((step) => step.with?.['setup-toolchain']);
        expect(portableSetup?.with?.['install-electron']).toBeUndefined();
        expect(portableSetup?.with?.['install-playwright-shell']).toBe('true');
        expect(portableSetup?.with?.['install-media-tools']).toBe('true');
        const portableRun = portable.steps?.find(
            (step) => step.run === 'bun run scripts/run-ci-unit-tests.ts',
        );
        expect(portableRun?.env?.CAXRI_VITEST_TARGET).toBe('portable');

        const macosSetup = macos.steps?.find((step) => step.with?.['setup-toolchain']);
        expect(macosSetup?.with).toEqual({
            'install-dependencies': 'true',
            'setup-toolchain': 'true',
        });
        const macosRun = macos.steps?.find(
            (step) => step.run === 'bun run scripts/run-ci-unit-tests.ts',
        );
        expect(macosRun?.env?.CAXRI_VITEST_TARGET).toBe('macos');
        expect(macosRun?.env?.CAXRI_VITEST_SHARD).toBe('1/1');
        expect(macosRun?.env?.CAXRI_VITEST_MAX_WORKERS).toBe('1');
    });

    it('keeps non-native checks scopes on Linux and skips unneeded heavy installs', () => {
        const checks = ciDocument.jobs.checks;
        const setup = checks.steps?.find((step) => step.with?.['setup-toolchain']);
        expect(checks['runs-on']).toBe(
            "${{ (needs.retry-policy.outputs.checks_scope == 'focused-source' || needs.retry-policy.outputs.checks_scope == 'focused-skills') && 'macos-15' || 'ubuntu-latest' }}",
        );
        expect(setup?.with?.['install-electron']).toBe(
            "${{ needs.retry-policy.outputs.checks_scope == 'focused-source' }}",
        );
        expect(setup?.with?.['install-playwright-shell']).toBe(
            "${{ needs.retry-policy.outputs.checks_scope == 'focused-source' || needs.retry-policy.outputs.checks_scope == 'focused-skills' }}",
        );
        expect(setup?.with?.['install-media-tools']).toBe(
            "${{ needs.retry-policy.outputs.checks_scope == 'focused-source' }}",
        );
    });

    it('supports both Linux X64 and macOS ARM64 inside the shared setup action', () => {
        const android = setupStep('Install exact Android toolchain').run ?? '';
        expect(android).toContain('JAVA_HOME_17_arm64');
        expect(android).toContain('JAVA_HOME_17_X64');
        expect(android).toContain('sudo chown -R "$(id -u):$(id -g)" "$sdk_root"');
        expect(android).toContain('set +o pipefail; yes | JAVA_HOME="$java_home" "$sdkmanager"');

        const ccache = setupStep('Enable the native compiler cache').run ?? '';
        expect(ccache).toContain('brew install ccache');
        expect(ccache).toContain('apt-get install -y --no-install-recommends ccache');

        const media = setupStep('Install media tools on hosted runner').run ?? '';
        expect(media).toContain('brew install ffmpeg');
        expect(media).toContain('apt-get install -y --no-install-recommends ffmpeg');

        const playwright = setupStep('Install Playwright Chromium headless shell').run ?? '';
        expect(playwright).toContain('playwright install --with-deps chromium-headless-shell');
        expect(playwright).toContain('playwright install chromium-headless-shell');
    });
});
