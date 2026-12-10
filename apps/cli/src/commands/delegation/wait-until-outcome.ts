import type { CaxriMethod } from '@caxri/protocol';

import { commandTimeoutCeiling } from '../arguments';
import type { RemoteCommandDefinition } from '../types';

/**
 * Exit code of an explicit `--timeout` that ran out before an outcome, matching the CLI's `TIMEOUT` error code.
 */
const TIMEOUT_EXIT_CODE = 7;

function isTimeoutOutcome(value: unknown): boolean {
    return (
        typeof value === 'object' && value !== null && Reflect.get(value, 'outcome') === 'timeout'
    );
}

/**
 * Whether this invocation repeats its long poll until an outcome: the command waits for one
 * (`RemoteCommandDefinition.waitsUntil`) and the caller set no `--timeout` of its own.
 */
function isWaitingUntilOutcome(
    command: RemoteCommandDefinition,
    isTimeoutExplicit: boolean,
): boolean {
    return command.waitsUntil === 'outcome' && !isTimeoutExplicit;
}

/**
 * The long-poll `timeoutMs` for one round: the method's ceiling while waiting until an outcome, so each round holds the
 * connection as long as the Server allows, and the caller's `--timeout` otherwise.
 */
export function longPollTimeout(
    command: RemoteCommandDefinition,
    isTimeoutExplicit: boolean,
    timeoutMs: number,
): number {
    return isWaitingUntilOutcome(command, isTimeoutExplicit)
        ? commandTimeoutCeiling(command.method)
        : timeoutMs;
}

/**
 * Repeats the long poll after a `timeout` result until another outcome arrives or the CLI is interrupted. Later rounds
 * drop `--request-id`, since a replayed ID could return the first round's cached timeout forever.
 */
export async function continueUntilOutcome(options: {
    command: RemoteCommandDefinition;
    first: unknown;
    isTimeoutExplicit: boolean;
    parameters: unknown;
    request(method: CaxriMethod, parameters: unknown): Promise<unknown>;
    signal?: AbortSignal;
}): Promise<unknown> {
    let result = options.first;
    if (!isWaitingUntilOutcome(options.command, options.isTimeoutExplicit)) return result;
    while (isTimeoutOutcome(result) && !options.signal?.aborted)
        // eslint-disable-next-line no-await-in-loop -- each round starts only after the previous one timed out.
        result = await options.request(options.command.method, options.parameters);
    return result;
}

/**
 * Exit code after printing a successful result: `TIMEOUT` when a waiting command's explicit `--timeout` ran out, so
 * `wait && result` and `until wait` scripts see that nothing is ready yet; 0 otherwise.
 */
export function waitExitCode(command: RemoteCommandDefinition, result: unknown): number {
    return command.waitsUntil === 'outcome' && isTimeoutOutcome(result) ? TIMEOUT_EXIT_CODE : 0;
}
