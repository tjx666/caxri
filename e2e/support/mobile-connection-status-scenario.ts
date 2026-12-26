import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { connectToServer } from '@caxri/client/supervise';
import type { AppSettings, MethodResult, MobileAccessStatus } from '@caxri/protocol';

import { pageRequest } from './helpers';
import { createMobileAcceptanceFixture } from './mobile-acceptance-fixture';
import type { MobileAgentScenarioEnvironment } from './mobile-agent-actions-scenarios';
import { capture, finish } from './mobile-agent-actions-scenarios';
import { hasCheck, waitForCheck, waitForNoCheck } from './mobile-agent-chat-helpers';
import {
    adbShell,
    androidBounds,
    mobileSemantics,
    tapMobileCheck,
    tapMobileCheckByBounds,
    waitForMobile,
} from './mobile-android';

const relayMain = fileURLToPath(new URL('../../apps/relay/src/main.ts', import.meta.url));

interface LocalRelayProcess {
    child: ChildProcess;
    port: number;
}

async function startLocalRelay(): Promise<LocalRelayProcess> {
    const child = spawn('bun', [relayMain], {
        env: { ...process.env, CAXRI_RELAY_HOST: '0.0.0.0', CAXRI_RELAY_PORT: '0' },
        stdio: ['ignore', 'pipe', 'inherit'],
    });
    const lines = createInterface({ input: child.stdout });
    const exited = (async (): Promise<never> => {
        await once(child, 'exit');
        throw new Error('Local Relay exited before listening');
    })();
    const listening = (async () => {
        for await (const line of lines) {
            const parsed = JSON.parse(line) as { event?: string; port?: number };
            if (parsed.event === 'relay.listening' && parsed.port) return parsed.port;
        }
        throw new Error('Local Relay stdout ended before listening');
    })();
    return { child, port: await Promise.race([listening, exited]) };
}

async function stopLocalRelay(relay: LocalRelayProcess): Promise<void> {
    if (relay.child.exitCode !== null) return;
    const exited = once(relay.child, 'exit');
    relay.child.kill('SIGTERM');
    await exited;
}

async function scrollDown(serial: string): Promise<void> {
    await adbShell(serial, ['input', 'swipe', '540', '1750', '540', '700', '350']);
    await new Promise((resolve) => setTimeout(resolve, 450));
}

async function scrollUntilVisible(serial: string, checkId: string, maxSwipes = 8): Promise<void> {
    for (let swipe = 0; swipe <= maxSwipes; swipe += 1) {
        // eslint-disable-next-line no-await-in-loop -- Each check inspects the viewport after the previous swipe settles.
        const nodes = await mobileSemantics(serial);
        const target = nodes.find((node) => node.checkId === checkId);
        const bounds = target ? androidBounds(target.bounds) : null;
        const viewportNode = nodes.find((node) => node.checkId === 'connection-status-scroll');
        const viewport = viewportNode ? androidBounds(viewportNode.bounds) : null;
        const minTop = viewport?.top ?? 180;
        const maxBottom = viewport?.bottom ?? 2340;
        if (
            bounds &&
            bounds.top >= minTop &&
            bounds.bottom <= maxBottom &&
            bounds.bottom > bounds.top
        )
            return;
        // eslint-disable-next-line no-await-in-loop -- Swipes must run sequentially.
        await scrollDown(serial);
    }
    throw new Error(`Could not scroll ${checkId} into view`);
}

async function waitForConnectionScreenSamples(serial: string): Promise<void> {
    await waitForMobile(
        () => mobileSemantics(serial),
        (nodes) =>
            hasCheck(nodes, 'connection-status-screen') &&
            hasCheck(nodes, 'connection-latency-chart'),
        20_000,
        'connection status latency chart',
    );
    await new Promise((resolve) => setTimeout(resolve, 4_000));
}

/**
 * `MOB-CONNECTION-STATUS-ZH-01`: Spawns a local Relay, pairs over it, opens Connection status from the home menu,
 * switches to Relay-only to exercise both legs, runs the active speed test, captures scrolled Relay/event charts, and
 * confirms the Settings Status row opens the same screen.
 */
export async function executeMobileConnectionStatusScenario(
    environment: MobileAgentScenarioEnvironment,
    artifacts: string[],
): Promise<void> {
    const { serial } = environment;
    const relay = await startLocalRelay();
    const fixture = await createMobileAcceptanceFixture({ mode: 'empty', serial });
    const client = await connectToServer(join(fixture.testDirectory, 'user-data'), 5_000);
    const waitOnline = (deviceId: string) =>
        waitForMobile(
            () => client.request('mobile.deviceAction.targets', {}),
            ({ devices }: MethodResult<'mobile.deviceAction.targets'>) =>
                devices.some((device) => device.deviceId === deviceId && device.online),
            30_000,
            'device online over Relay',
        );
    try {
        await pageRequest(fixture.running.page, 'mobile.access.enable');
        const access = await pageRequest<MobileAccessStatus>(
            fixture.running.page,
            'mobile.access.status',
            {},
        );
        if (!access.address) throw new Error('Mobile gateway did not advertise a LAN address');
        const relayUrl = `ws://${access.address}:${relay.port}`;
        const currentSettings = await pageRequest<{ value: AppSettings }>(
            fixture.running.page,
            'settings.get',
        );
        const nextSettings = structuredClone(currentSettings.value);
        nextSettings['mobile.relayUrl'] = relayUrl;
        await pageRequest(fixture.running.page, 'settings.update', {
            source: JSON.stringify(nextSettings, null, 2),
        });
        await waitForMobile(
            () => pageRequest<MobileAccessStatus>(fixture.running.page, 'mobile.access.status', {}),
            (status) => status.relay?.state === 'online',
            20_000,
            'local Relay online',
        );

        const { deviceId } = await fixture.pair();
        await waitOnline(deviceId);
        await waitForCheck(serial, 'computer-menu-button');
        await tapMobileCheck(serial, 'computer-menu-button');
        await waitForCheck(serial, 'connection-status-action');
        await capture(environment, 'menu-entry', artifacts);

        await tapMobileCheck(serial, 'settings-action');
        await waitForCheck(serial, 'settings-connection-method');
        await tapMobileCheck(serial, 'settings-connection-method');
        await waitForCheck(serial, 'connection-method-relay');
        await tapMobileCheck(serial, 'connection-method-relay');
        await waitForNoCheck(serial, 'connection-method-sheet');
        await waitOnline(deviceId);
        await tapMobileCheck(serial, 'settings-back');

        await waitForCheck(serial, 'computer-menu-button');
        await tapMobileCheck(serial, 'computer-menu-button');
        await waitForCheck(serial, 'connection-status-action');
        await tapMobileCheck(serial, 'connection-status-action');
        await waitForCheck(serial, 'connection-status-screen');
        await waitForConnectionScreenSamples(serial);
        await capture(environment, 'top-relay', artifacts);

        await scrollUntilVisible(serial, 'connection-speed-test-button');
        await tapMobileCheckByBounds(serial, 'connection-speed-test-button');
        // Let the bounded speed test run past its rapid progress-meter updates before polling UIAutomator.
        await new Promise((resolve) => setTimeout(resolve, 5_000));
        await waitForCheck(serial, 'connection-speed-test-results', 30_000);
        await new Promise((resolve) => setTimeout(resolve, 400));
        await capture(environment, 'speed-test-done', artifacts);

        await scrollUntilVisible(serial, 'connection-events-card');
        await capture(environment, 'bottom-relay-events', artifacts);

        await tapMobileCheck(serial, 'connection-status-back');
        await waitForCheck(serial, 'computer-menu-button');
        await tapMobileCheck(serial, 'computer-menu-button');
        await waitForCheck(serial, 'settings-action');
        await tapMobileCheck(serial, 'settings-action');
        await waitForCheck(serial, 'settings-connection-status');
        await tapMobileCheck(serial, 'settings-connection-status');
        await waitForCheck(serial, 'connection-status-screen');
        await capture(environment, 'from-settings', artifacts);

        await finish(environment, artifacts, {
            relayRouteTested: true,
            speedTestCompleted: true,
            status: 'passed',
        });
    } finally {
        client.close();
        await fixture.stop();
        await stopLocalRelay(relay);
    }
}
