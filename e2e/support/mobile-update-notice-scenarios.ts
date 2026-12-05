import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MOBILE_UPDATE_APK_FILE, MOBILE_UPDATE_MANIFEST_FILE } from '@caxri/protocol';

import { createMobileAcceptanceFixture } from './mobile-acceptance-fixture';
import type { MobileAgentScenarioEnvironment } from './mobile-agent-actions-scenarios';
import { capture, finish } from './mobile-agent-actions-scenarios';
import { hasCheck, waitForCheck } from './mobile-agent-chat-helpers';
import {
    adbShell,
    androidBounds,
    mobileSemantics,
    setMobileNetworkAvailable,
    startMobileFramebufferRecording,
    tapMobileCheck,
} from './mobile-android';
import { setEmulatorNetworkDelay } from './mobile-android-network';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The read cache writes one second after the live view settles; this leaves room for that write before the app dies, so
 * the cold start opens on the saved Session list the way a returning phone does.
 */
const READ_CACHE_SETTLE_MS = 2_500;
/**
 * The round trips a phone pays over the Relay, so the cold start passes through the saved list before the live one.
 */
const RELAY_DELAY_MS = 150;
/**
 * How long the notice is watched after it first appears: past every self-clearing notice delay on the Session list.
 */
const WATCH_MS = 12_000;
/**
 * An outage long enough that the Reconnecting notice must appear over the open Session.
 */
const OUTAGE_MS = 9_000;

/**
 * A Desktop update directory carrying an Android build newer than any real one, so the phone always offers it. The APK
 * is never downloaded: the scenario only watches the offer.
 */
const createUpdateDirectory = async (): Promise<string> => {
    const directory = await mkdtemp(join(tmpdir(), 'caxri-mobile-update-'));
    const apk = Buffer.from('caxri acceptance placeholder apk');
    await writeFile(join(directory, MOBILE_UPDATE_APK_FILE), apk);
    await writeFile(
        join(directory, MOBILE_UPDATE_MANIFEST_FILE),
        JSON.stringify({
            md5: createHash('md5').update(apk).digest('hex'),
            sizeBytes: apk.length,
            version: '999.0.0',
            versionCode: 2_000_000_000,
        }),
    );
    return directory;
};

/**
 * `MOB-UPDATE-NOTICE-01`: a paired phone whose computer offers a newer Android build is closed and opened again. The
 * "Update available" notice that appears on the Session list must stay until the user answers it; it must not appear
 * for a moment and vanish while the live list replaces the saved one.
 */
export async function executeMobileUpdateNoticeColdStartScenario(
    environment: MobileAgentScenarioEnvironment & { remoteVideoPath?: string },
    artifacts: string[],
): Promise<void> {
    const { remoteVideoPath, serial } = environment;
    if (!remoteVideoPath) throw new Error('MOB-UPDATE-NOTICE-01 keeps its cold start on film');
    const updateDirectory = await createUpdateDirectory();
    const fixture = await createMobileAcceptanceFixture({
        env: { CAXRI_MOBILE_UPDATE_DIRECTORY: updateDirectory },
        mode: 'agent-chat',
        serial,
    });
    let recording: Awaited<ReturnType<typeof startMobileFramebufferRecording>> | undefined;
    let isDelayed = false;
    try {
        if (!fixture.allowedSessionId) throw new Error('Chat fixture is unavailable');
        await fixture.pair();
        const row = `session-row-${fixture.allowedSessionId}`;
        await waitForCheck(serial, row);
        await waitForCheck(serial, 'mobile-update-banner', 60_000);
        await capture(environment, 'update-offered', artifacts);
        await pause(READ_CACHE_SETTLE_MS);

        await adbShell(serial, ['am', 'force-stop', 'com.caxri.mobile']);
        await setEmulatorNetworkDelay(serial, RELAY_DELAY_MS);
        isDelayed = true;
        recording = await startMobileFramebufferRecording(serial, remoteVideoPath);
        const startedAt = Date.now();
        await adbShell(serial, ['am', 'start', '-W', 'com.caxri.mobile/.MainActivity']);
        await waitForCheck(serial, 'mobile-update-banner', 30_000);
        const shownMs = Date.now() - startedAt;
        /**
         * Each semantics read takes about a second, so this timeline is coarse; the film carries the exact frames. It
         * names every notice the home screen can draw, so a notice that replaced the offer is on record.
         */
        const timeline: Array<{ ms: number; notices: string[] }> = [];
        const notices = [
            'mobile-update-banner',
            'connection-stale-banner',
            'session-list-saved',
            'session-list-error-notice',
        ];
        while (Date.now() - startedAt < shownMs + WATCH_MS) {
            // eslint-disable-next-line no-await-in-loop -- each read is one sample of the timeline.
            const nodes = await mobileSemantics(serial);
            timeline.push({
                ms: Date.now() - startedAt,
                notices: notices.filter((id) => hasCheck(nodes, id)),
            });
        }
        await capture(environment, 'cold-start-settled', artifacts);
        await recording.stop();
        recording = undefined;
        await setEmulatorNetworkDelay(serial, 0);
        isDelayed = false;
        const lost = timeline.filter(({ notices }) => !notices.includes('mobile-update-banner'));
        if (lost.length > 0)
            throw new Error(
                `The update notice shown ${shownMs}ms after launch went away unanswered: ${JSON.stringify(timeline)}`,
            );
        await finish(environment, artifacts, {
            relayDelayMs: RELAY_DELAY_MS,
            samples: timeline.length,
            shownMs,
            status: 'passed',
            watchMs: WATCH_MS,
        });
    } finally {
        if (isDelayed) await setEmulatorNetworkDelay(serial, 0);
        await recording?.stop();
        await fixture.stop();
        await rm(updateDirectory, { force: true, recursive: true });
    }
}

/**
 * `MOB-SESSION-ISLAND-HEADER-01`: with a Session open, the phone loses its network long enough for the Reconnecting
 * notice to appear. The notice floats at the top of the screen and must be drawn above the Session header, not under
 * it.
 */
export async function executeMobileSessionIslandHeaderScenario(
    environment: MobileAgentScenarioEnvironment,
    artifacts: string[],
): Promise<void> {
    const { serial } = environment;
    const fixture = await createMobileAcceptanceFixture({ mode: 'agent-chat', serial });
    let isOffline = false;
    try {
        if (!fixture.allowedSessionId) throw new Error('Chat fixture is unavailable');
        await fixture.pair();
        const row = `session-row-${fixture.allowedSessionId}`;
        await waitForCheck(serial, row);
        await tapMobileCheck(serial, row);
        await waitForCheck(serial, 'session-detail-back');
        await capture(environment, 'session-online', artifacts);

        await setMobileNetworkAvailable(serial, false);
        isOffline = true;
        await pause(OUTAGE_MS);
        await waitForCheck(serial, 'connection-stale-banner', 30_000);
        const nodes = await mobileSemantics(serial);
        const bounds = (id: string) => {
            const node = nodes.find(({ checkId }) => checkId === id);
            return node && androidBounds(node.bounds);
        };
        const island = bounds('connection-stale-banner');
        const back = bounds('session-detail-back');
        if (!island || !back) throw new Error('The offline Session screen is not laid out');
        await capture(environment, 'session-offline', artifacts);
        await setMobileNetworkAvailable(serial, true);
        isOffline = false;
        await finish(environment, artifacts, {
            backTopPx: back.top,
            islandBottomPx: island.bottom,
            islandTopPx: island.top,
            outageMs: OUTAGE_MS,
            status: 'passed',
        });
    } finally {
        if (isOffline) await setMobileNetworkAvailable(serial, true);
        await fixture.stop();
    }
}
