import type { App } from 'electron';

interface HeldRequests {
    pending: string[];
    consumer?: (value: string) => void;
}

const openFileRequests: HeldRequests = { pending: [] };
const openUrlRequests: HeldRequests = { pending: [] };

function hold(requests: HeldRequests, value: string): void {
    if (requests.consumer) requests.consumer(value);
    else requests.pending.push(value);
}

function consume(requests: HeldRequests, next: (value: string) => void): void {
    requests.consumer = next;
    const held = requests.pending;
    requests.pending = [];
    for (const value of held) next(value);
}

/**
 * Starts holding what macOS asks Caxri to open until the Workbench consumes it: documents (`open-file`, how the bundled
 * share extension hands over a share) and URLs (`open-url`, a clicked `caxri://` link).
 *
 * Installed from `bootstrap.ts`, before the Main graph loads: on a cold launch macOS delivers the request right after
 * `will-finish-launching`, and a request with no listener is lost. `preventDefault` tells Electron the request was
 * handled, so macOS does not report that Caxri could not open it.
 */
export function holdMacosOpenRequests(app: Pick<App, 'on'>): void {
    app.on('open-file', (event, path) => {
        event.preventDefault();
        hold(openFileRequests, path);
    });
    app.on('open-url', (event, url) => {
        event.preventDefault();
        hold(openUrlRequests, url);
    });
}

/**
 * Hands every held document request, then each later one, to `next`. Called once the Workbench can receive them.
 */
export function consumeOpenFileRequests(next: (path: string) => void): void {
    consume(openFileRequests, next);
}

/**
 * Hands every held URL request, then each later one, to `next`. Called once the Workbench can receive them.
 */
export function consumeOpenUrlRequests(next: (url: string) => void): void {
    consume(openUrlRequests, next);
}
