import { isServerBusy } from '@caxri/protocol';

/**
 * How many bulk reads may be in flight at once from this Renderer. Server Core admits 64 requests across every surface
 * (`MAX_IN_FLIGHT_REQUESTS`), so a Chat that mounts dozens of image or reference reads together must not be able to
 * fill that budget and starve the interactive reads (usage chip, tree views, the Chat snapshot itself).
 */
export const BULK_READ_CONCURRENCY = 6;

/**
 * Waits before each automatic retry of a bulk read the Server rejected as `CAPACITY`. Only the wait is spent outside
 * the queue, so a retrying read never holds a slot.
 */
const CAPACITY_RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000] as const;

interface BulkReadQueueOptions {
    concurrency?: number;
    retryDelaysMs?: readonly number[];
    wait?: (milliseconds: number) => Promise<void>;
}

/**
 * Runs reads through a shared queue that bounds how many are in flight, and retries a read the Server rejected with
 * `CAPACITY` after a growing delay instead of surfacing it. Without it, opening a transcript with many images sent
 * every `agentChat.readImage` at once; the Server rejected the overflow, and a rejected read stayed a broken image for
 * good while also starving unrelated requests for as long as the burst lasted.
 */
export function createBulkReadQueue({
    concurrency = BULK_READ_CONCURRENCY,
    retryDelaysMs = CAPACITY_RETRY_DELAYS_MS,
    wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
}: BulkReadQueueOptions = {}) {
    let active = 0;
    const waiting: Array<() => void> = [];

    async function acquire(): Promise<void> {
        if (active < concurrency) {
            active += 1;
            return;
        }
        // The slot is handed over without decrementing `active`, so a new caller cannot overtake the queue.
        await new Promise<void>((resolve) => waiting.push(resolve));
    }

    function release(): void {
        const next = waiting.shift();
        if (next) next();
        else active -= 1;
    }

    async function runOnce<T>(read: () => Promise<T>): Promise<T> {
        await acquire();
        try {
            return await read();
        } finally {
            release();
        }
    }
    async function run<T>(read: () => Promise<T>, attempt: number): Promise<T> {
        try {
            return await runOnce(read);
        } catch (error) {
            if (attempt >= retryDelaysMs.length || !isServerBusy(error)) throw error;
            await wait(retryDelaysMs[attempt] ?? 0);
            return run(read, attempt + 1);
        }
    }

    return { run: <T>(read: () => Promise<T>): Promise<T> => run(read, 0) };
}

/**
 * The queue every bulk transcript read shares (images and reference previews), so their combined load stays bounded.
 */
export const bulkReadQueue = createBulkReadQueue();
