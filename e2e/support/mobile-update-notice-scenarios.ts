import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { MOBILE_UPDATE_APK_FILE, MOBILE_UPDATE_MANIFEST_FILE } from '@caxri/protocol';

import { createMobileAcceptanceFixture } from './mobile-acceptance-fixture';
import type { MobileAgentScenarioEnvironment } from './mobile-agent-actions-scenarios';
import { capture, concludeScenario, finish } from './mobile-agent-actions-scenarios';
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

const execFileAsync = promisify(execFile);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The read cache writes one second after the live view settles; this leaves room for that write before the app dies, so
 * the cold start opens on the saved Session list the way a returning phone does.
 */
const READ_CACHE_SETTLE_MS = 2_500;
/**
 * The network delay of each cold start: none, as on the LAN the reporting phone used, then a Relay-like round trip.
 */
const COLD_START_DELAYS_MS = [0, 0, 0, 150, 150] as const;
/**
 * How long the notice is watched after it first appears: past every self-clearing notice delay on the Session list.
 */
const WATCH_MS = 6_000;
/**
 * An outage long enough that the Reconnecting notice must appear over the open Session.
 */
const OUTAGE_MS = 9_000;

/**
 * The capsule's leading strip in device pixels: past its rounded left end, where the title's last letters still peek
 * out beside the pill, and short of its spinner.
 */
const CAPSULE_LEAD = { leftPx: 22, verticalInsetPx: 6, widthPx: 22 } as const;
/**
 * Gray level above which a pixel is title text: the capsule's own fill is a dark elevated color.
 */
const TEXT_GRAY = 180;

/**
 * Counts title-bright pixels inside the capsule's leading strip of a captured frame. The Session title runs under the
 * capsule's left end, so a capsule drawn above the header leaves that strip dark, while a capsule drawn below it shows
 * the title's last letters there.
 */
async function brightPixelsInCapsuleLead(
    screenshotPath: string,
    capsule: { bottom: number; left: number; top: number },
): Promise<number> {
    const height = capsule.bottom - capsule.top - 2 * CAPSULE_LEAD.verticalInsetPx;
    const crop = `crop=${CAPSULE_LEAD.widthPx}:${height}:${capsule.left + CAPSULE_LEAD.leftPx}:${capsule.top + CAPSULE_LEAD.verticalInsetPx}`;
    const { stdout } = await execFileAsync(
        'ffmpeg',
        [
            '-v',
            'error',
            '-i',
            screenshotPath,
            '-vf',
            crop,
            '-f',
            'rawvideo',
            '-pix_fmt',
            'gray',
            '-',
        ],
        { encoding: 'buffer', maxBuffer: 1024 * 1024 },
    );
    return stdout.filter((value) => value > TEXT_GRAY).length;
}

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
        /**
         * Each semantics read takes about a second, so a timeline is coarse; the film carries the exact frames. It
         * names every notice the home screen can draw, so a notice that replaced the offer is on record.
         */
        const notices = [
            'mobile-update-banner',
            'connection-stale-banner',
            'session-list-saved',
            'session-list-error-notice',
        ];
        const runs: Array<{
            delayMs: number;
            shownMs: number;
            timeline: Array<{ ms: number; notices: string[] }>;
        }> = [];
        // The reporting phone reached the computer over the LAN, so most cold starts add no delay.
        for (const [index, delayMs] of COLD_START_DELAYS_MS.entries()) {
            // eslint-disable-next-line no-await-in-loop -- each cold start follows the previous one.
            await pause(READ_CACHE_SETTLE_MS);
            // eslint-disable-next-line no-await-in-loop -- see above.
            await adbShell(serial, ['am', 'force-stop', 'com.caxri.mobile']);

            // Clearing a delay that was never set fails, so only a set delay is ever cleared.
            // eslint-disable-next-line no-await-in-loop -- see above.
            if (isDelayed || delayMs > 0) await setEmulatorNetworkDelay(serial, delayMs);
            isDelayed = delayMs > 0;
            if (index === 0)
                // eslint-disable-next-line no-await-in-loop -- see above.
                recording = await startMobileFramebufferRecording(serial, remoteVideoPath);
            const startedAt = Date.now();
            // eslint-disable-next-line no-await-in-loop -- see above.
            await adbShell(serial, ['am', 'start', '-W', 'com.caxri.mobile/.MainActivity']);
            // eslint-disable-next-line no-await-in-loop -- see above.
            await waitForCheck(serial, 'mobile-update-banner', 30_000);
            const shownMs = Date.now() - startedAt;
            const timeline: Array<{ ms: number; notices: string[] }> = [];
            while (Date.now() - startedAt < shownMs + WATCH_MS) {
                // eslint-disable-next-line no-await-in-loop -- each read is one sample of the timeline.
                const nodes = await mobileSemantics(serial);
                timeline.push({
                    ms: Date.now() - startedAt,
                    notices: notices.filter((id) => hasCheck(nodes, id)),
                });
            }
            runs.push({ delayMs, shownMs, timeline });
            if (recording) {
                // eslint-disable-next-line no-await-in-loop -- see above.
                await capture(environment, 'cold-start-settled', artifacts);
                // eslint-disable-next-line no-await-in-loop -- see above.
                await recording.stop();
                recording = undefined;
            }
        }
        if (isDelayed) await setEmulatorNetworkDelay(serial, 0);
        isDelayed = false;
        const lost = runs.filter(({ timeline }) =>
            timeline.some(({ notices: shown }) => !shown.includes('mobile-update-banner')),
        );
        if (lost.length > 0)
            throw new Error(
                `The update notice went away unanswered in ${lost.length} of ${runs.length} cold starts: ${JSON.stringify(lost)}`,
            );
        await finish(environment, artifacts, {
            coldStarts: runs.map(({ delayMs, shownMs, timeline }) => ({
                delayMs,
                samples: timeline.length,
                shownMs,
            })),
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
        const coveredInk = await brightPixelsInCapsuleLead(
            join(environment.assetsDirectory, `${environment.caseId}-session-offline-android.png`),
            island,
        );
        await setMobileNetworkAvailable(serial, true);
        isOffline = false;
        await concludeScenario(
            environment,
            artifacts,
            {
                backTopPx: back.top,
                coveredInk,
                islandBottomPx: island.bottom,
                islandLeftPx: island.left,
                islandTopPx: island.top,
                outageMs: OUTAGE_MS,
            },
            { 'the Reconnecting capsule is drawn over the Session header title': coveredInk === 0 },
        );
    } finally {
        if (isOffline) await setMobileNetworkAvailable(serial, true);
        await fixture.stop();
    }
}
