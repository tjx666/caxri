import { adbShell } from './mobile-android';

/**
 * The disposable emulator's network interfaces: the app reaches the host over Wi-Fi or the emulated cellular link.
 */
const EMULATOR_INTERFACES = ['wlan0', 'eth0'];

/**
 * Sets the disposable emulator's outgoing network latency in milliseconds (`0` clears it), so a case can replay the
 * round trips a phone pays over the Relay. A local gateway answers within one frame, which hides any ordering that only
 * shows when each request takes a noticeable time.
 *
 * Uses the kernel's `netem` qdisc through the emulator image's `su`: the console's `network delay` command left the
 * guest's round trip to the host under one millisecond.
 *
 * Clearing is idempotent, so a scenario can clear in `finally` without tracking whether it set a delay: `tc qdisc del`
 * exits non-zero when the interface has no root qdisc to remove, so only a `netem` root this helper installed is
 * deleted. Any other failure (no `su`, an unknown interface) still fails the case.
 */
export const setEmulatorNetworkDelay = async (serial: string, ms: number): Promise<void> => {
    const tc = (arguments_: string[]) =>
        adbShell(serial, ['su', '0', 'tc', 'qdisc', ...arguments_]);
    await Promise.all(
        EMULATOR_INTERFACES.map(async (device) => {
            if (ms > 0) {
                await tc(['replace', 'dev', device, 'root', 'netem', 'delay', `${ms}ms`]);
                return;
            }
            // The image's `tc` rejects `show ... root`, so the whole interface is listed instead.
            const installed = await tc(['show', 'dev', device]);
            if (/^qdisc netem .* root /m.test(installed)) await tc(['del', 'dev', device, 'root']);
        }),
    );
};
