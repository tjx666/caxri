import type { AppSettings } from '@caxri/protocol';

import { pageRequest } from './helpers';
import { createMobileAcceptanceFixture } from './mobile-acceptance-fixture';
import type { MobileAgentScenarioEnvironment } from './mobile-agent-actions-scenarios';
import { capture, finish } from './mobile-agent-actions-scenarios';
import type { MobileSemanticNode } from './mobile-android';
import {
    adbShell,
    coldStartMobileApp,
    mobileSemantics,
    tapMobileCheck,
    waitForMobile,
} from './mobile-android';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const READ_CACHE_FLUSH_WAIT_MS = 1_500;
const RECONNECT_MS = 60_000;

const isAgentSelected = (nodes: MobileSemanticNode[], kind: string): boolean =>
    nodes.some(({ checkId, selected }) => checkId === `new-session-agent-${kind}` && selected);

const isAgentEnabled = (nodes: MobileSemanticNode[], kind: string): boolean =>
    nodes.some(({ checkId, enabled }) => checkId === `new-session-agent-${kind}` && enabled);

const hasCheck = (nodes: MobileSemanticNode[], id: string): boolean =>
    nodes.some(({ checkId }) => checkId === id);

const backToList = async (serial: string): Promise<void> => {
    await adbShell(serial, ['input', 'keyevent', 'KEYCODE_BACK']);
    await waitForMobile(
        () => mobileSemantics(serial),
        (nodes) => hasCheck(nodes, 'new-session-button'),
    );
};

/**
 * `MOB-NEW-DEFAULT-AGENT-01`: verifies New Session default Agent resolution end-to-end on Android:
 *
 * 1. With no computer default and no saved launch, fallback selects Claude.
 * 2. Launching Codex persists it across a cold start and selects Codex next time.
 * 3. Configuring the computer's `session.defaultAgent` (`shell`) overrides the saved last-used Agent and hides Open as.
 * 4. Tapping Codex temporarily overrides the computer default on this visit, and backing out resets the next open back to
 *    `shell`.
 */
export async function executeMobileNewSessionDefaultAgentScenario(
    environment: MobileAgentScenarioEnvironment,
    artifacts: string[],
): Promise<void> {
    const { serial } = environment;
    const fixture = await createMobileAcceptanceFixture({ mode: 'agent-chat', serial });
    try {
        const { page } = fixture.running;
        if (!fixture.allowedSessionId) throw new Error('The allowed Session is unavailable');
        const row = `session-row-${fixture.allowedSessionId}`;
        const initialSettings = await pageRequest<{ value: AppSettings }>(page, 'settings.get');
        await pageRequest(page, 'settings.update', {
            source: JSON.stringify(
                {
                    ...initialSettings.value,
                    'session.defaultAgent': null,
                    'session.openAgentsInChat': true,
                },
                null,
                2,
            ),
        });
        await fixture.pair();

        // Step 1: No default and no last-used Agent -> catalog fallback picks Claude.
        await tapMobileCheck(serial, 'new-session-button');
        await waitForMobile(
            () => mobileSemantics(serial),
            (nodes) =>
                isAgentEnabled(nodes, 'claude') &&
                isAgentEnabled(nodes, 'codex') &&
                isAgentSelected(nodes, 'claude') &&
                !isAgentSelected(nodes, 'codex'),
        );
        await capture(environment, 'initial-fallback-claude', artifacts);

        // Step 2: Create a Codex Session, let read cache persist, cold-start, and confirm Codex is preselected.
        await tapMobileCheck(serial, 'new-session-agent-codex');
        await waitForMobile(
            () => mobileSemantics(serial),
            (nodes) => isAgentSelected(nodes, 'codex') && !isAgentSelected(nodes, 'claude'),
        );
        await tapMobileCheck(serial, 'new-session-create');
        await waitForMobile(
            () => mobileSemantics(serial),
            (nodes) => hasCheck(nodes, 'session-detail'),
        );
        await pause(READ_CACHE_FLUSH_WAIT_MS);
        await coldStartMobileApp(serial);
        await waitForMobile(
            () => mobileSemantics(serial),
            (nodes) => hasCheck(nodes, row) && !hasCheck(nodes, 'session-list-saved'),
            RECONNECT_MS,
        );
        await tapMobileCheck(serial, 'new-session-button');
        await waitForMobile(
            () => mobileSemantics(serial),
            (nodes) =>
                isAgentEnabled(nodes, 'codex') &&
                isAgentSelected(nodes, 'codex') &&
                !isAgentSelected(nodes, 'claude'),
        );
        await capture(environment, 'after-cold-start-last-used', artifacts);

        // Step 3: Set computer default to shell and verify it overrides the persisted last-used Codex choice.
        await backToList(serial);
        const updatedSettings = await pageRequest<{ value: AppSettings }>(page, 'settings.get');
        await pageRequest(page, 'settings.update', {
            source: JSON.stringify(
                {
                    ...updatedSettings.value,
                    'session.defaultAgent': 'shell',
                    'session.openAgentsInChat': true,
                },
                null,
                2,
            ),
        });
        await tapMobileCheck(serial, 'new-session-button');
        await waitForMobile(
            () => mobileSemantics(serial),
            (nodes) =>
                isAgentEnabled(nodes, 'shell') &&
                isAgentSelected(nodes, 'shell') &&
                !isAgentSelected(nodes, 'codex') &&
                !hasCheck(nodes, 'new-session-surface-chat'),
        );
        await capture(environment, 'computer-default-overrides-last-used', artifacts);

        // Step 4: Tap Codex to temporarily override the computer default, then back out and confirm reset to shell.
        await tapMobileCheck(serial, 'new-session-agent-codex');
        await waitForMobile(
            () => mobileSemantics(serial),
            (nodes) =>
                isAgentSelected(nodes, 'codex') &&
                !isAgentSelected(nodes, 'shell') &&
                hasCheck(nodes, 'new-session-surface-chat'),
        );
        await capture(environment, 'explicit-override-selected', artifacts);

        await backToList(serial);
        await tapMobileCheck(serial, 'new-session-button');
        await waitForMobile(
            () => mobileSemantics(serial),
            (nodes) =>
                isAgentEnabled(nodes, 'shell') &&
                isAgentSelected(nodes, 'shell') &&
                !isAgentSelected(nodes, 'codex') &&
                !hasCheck(nodes, 'new-session-surface-chat'),
        );
        await capture(environment, 'after-cancel-reset-default', artifacts);

        await finish(environment, artifacts, {
            afterColdStart: 'codex',
            afterCancelReset: 'shell',
            computerDefaultOverride: 'shell',
            explicitOverride: 'codex',
            initialFallback: 'claude',
            status: 'passed',
        });
    } finally {
        await fixture.stop();
    }
}
