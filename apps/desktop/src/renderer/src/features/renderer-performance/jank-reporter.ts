import type {
    LongAnimationFrameInvokerType,
    RendererJankDiagnostic,
    SlowAnimationFrame,
    SlowChatLoad,
    SlowSessionSwitch,
} from '@caxri/protocol';
import { longAnimationFrameInvokerTypes } from '@caxri/protocol';

/**
 * A Session switch or animation frame must reach this duration to be reported. 100 ms is where a click stops feeling
 * instant, and Chromium only emits a Long Animation Frame from 50 ms, so this keeps ordinary slow frames out of the
 * log.
 */
export const JANK_THRESHOLD_MS = 100;
/**
 * Samples collected before the first flush, and the least time between two flushes. A burst of slow frames is one
 * record, and a Renderer that stays slow for minutes writes at most six records a minute.
 */
const BATCH_WINDOW_MS = 2_000;
const MIN_FLUSH_INTERVAL_MS = 10_000;
const MAX_FRAMES_PER_BATCH = 5;
const MAX_SWITCHES_PER_BATCH = 5;
const MAX_CHAT_LOADS_PER_BATCH = 5;
/**
 * An Agent Chat cold load is reported when total mount-to-content time reaches this floor, or whenever the user saw the
 * loading skeleton even briefly.
 */
export const CHAT_LOAD_THRESHOLD_MS = 250;
/**
 * How many recent switch intervals are kept to tell whether a slow frame happened during a switch.
 */
const SWITCH_WINDOW_CAPACITY = 8;
const HIDDEN_WINDOW_CAPACITY = 8;
/**
 * A frame with no scripts and no blocking is only a real hitch when it spent this long rendering. Below it the duration
 * is waiting, not work.
 */
const IDLE_FRAME_RENDER_WORK_MS = 50;
/**
 * Chromium's throttled frame rate is about 1 Hz; startup and occlusion frames were measured at ~1008 ms.
 */
const THROTTLE_CADENCE_MIN_MS = 900;
const THROTTLE_CADENCE_MAX_MS = 1_100;

/**
 * One finished Session switch, in `performance.now()` milliseconds.
 */
export interface SessionSwitchTiming {
    /**
     * The Workbench state for the new Session was applied.
     */
    convergedAt: number;
    /**
     * The next frame after convergence was presented.
     */
    paintedAt: number;
    /**
     * The `session.select` reply arrived.
     */
    repliedAt: number;
    /**
     * The full Workbench snapshot read that converged the switch settled, before the Renderer applied it. Absent when
     * no read settled between the reply and convergence.
     */
    snapshotAt?: number;
    /**
     * The select gesture reached the Renderer's command.
     */
    startedAt: number;
}

/**
 * One finished Agent Chat cold load, in `performance.now()` milliseconds.
 */
export interface ChatLoadTiming {
    /**
     * Whether the initial snapshot already carried conversation items (for example hydrated from the tail cache).
     */
    hydrated: boolean;
    /**
     * Provider identifier (`claude`, `codex`, `antigravity`, etc.), normalized before reporting.
     */
    provider: string;
    /**
     * When the first `agentChat.read` snapshot arrived.
     */
    readAt: number;
    /**
     * When the settled content finished painting (after double `requestAnimationFrame`).
     */
    renderedAt: number;
    /**
     * Time spent showing the loading skeleton during this load, in milliseconds.
     */
    skeletonMs: number;
    /**
     * When the visible Chat mount began loading.
     */
    startedAt: number;
}

/**
 * The parts of a `PerformanceScriptTiming` the reporter reads.
 */
interface LongAnimationFrameScript {
    duration: number;
    forcedStyleAndLayoutDuration?: number;
    invokerType?: string;
    sourceFunctionName?: string;
    sourceURL?: string;
}

/**
 * The parts of a `PerformanceLongAnimationFrameTiming` the reporter reads.
 */
export interface LongAnimationFrameEntry {
    blockingDuration?: number;
    duration: number;
    renderStart?: number;
    scripts?: readonly LongAnimationFrameScript[];
    startTime: number;
    styleAndLayoutStart?: number;
}

export interface JankReporterDependencies {
    clearTimer(handle: unknown): void;
    isDocumentVisible(): boolean;
    newId(): string;
    now(): number;
    report(diagnostic: RendererJankDiagnostic): void;
    setTimer(callback: () => void, delayMs: number): unknown;
}

interface PendingFrame {
    endedAt: number;
    frame: Omit<SlowAnimationFrame, 'endedAgoMs'>;
    startedAt: number;
}

interface PendingSwitch {
    endedAt: number;
    sample: Omit<SlowSessionSwitch, 'endedAgoMs'>;
}

interface PendingChatLoad {
    endedAt: number;
    sample: Omit<SlowChatLoad, 'endedAgoMs'>;
}

const invokerTypes: ReadonlySet<string> = new Set(longAnimationFrameInvokerTypes);

function toInvokerType(value: string | undefined): LongAnimationFrameInvokerType {
    return invokerTypes.has(value ?? '') ? (value as LongAnimationFrameInvokerType) : 'unknown';
}

function toProviderId(value: string | undefined): string {
    return value && /^[a-z0-9-]{1,40}$/u.test(value) ? value : 'unknown';
}

function wholeMs(value: number | undefined): number {
    return Number.isFinite(value) ? Math.min(600_000, Math.max(0, Math.round(value as number))) : 0;
}

/**
 * Keeps the bundle chunk name of a script URL and drops everything else (origin, directories, query). A name that is
 * not a plain identifier-like file name is reported as unknown rather than sanitized, because the contract is that only
 * Caxri's own bundle names cross to the log.
 */
export function bundleFileName(sourceUrl: string | undefined): string | null {
    if (!sourceUrl) return null;
    const withoutQuery = sourceUrl.split(/[?#]/u, 1)[0] ?? '';
    const name = withoutQuery.slice(withoutQuery.lastIndexOf('/') + 1);
    return /^[\w.-]{1,80}$/u.test(name) ? name : null;
}

/**
 * Whether a Long Animation Frame is Chromium's frame throttling rather than work: a hidden, occluded or just-created
 * window is given about one frame per second, so a frame that ran no script, blocked nothing and did (almost) no
 * rendering lasts ~1 s while the main thread was idle. A frame with script attribution, blocking time or real style,
 * layout or render work is never idle. Empty scripts and zero blocking alone are not proof, because many short tasks
 * (each under the attribution and blocking floors) can add up to a genuinely busy frame. So the document having been
 * hidden during the frame is the evidence for any length, and without it only the ~1 Hz throttle cadence qualifies.
 */
function isIdleThrottledFrame(
    entry: LongAnimationFrameEntry,
    wasHiddenDuringFrame: boolean,
): boolean {
    if ((entry.scripts?.length ?? 0) > 0 || (entry.blockingDuration ?? 0) >= 1) return false;
    if (wasHiddenDuringFrame) return true;
    if (entry.duration < THROTTLE_CADENCE_MIN_MS || entry.duration > THROTTLE_CADENCE_MAX_MS)
        return false;
    const end = entry.startTime + entry.duration;
    const phaseMs = (start: number | undefined) =>
        start !== undefined && start >= entry.startTime ? end - start : 0;
    const renderWorkMs = Math.max(phaseMs(entry.renderStart), phaseMs(entry.styleAndLayoutStart));
    return renderWorkMs < IDLE_FRAME_RENDER_WORK_MS;
}

function functionIdentifier(name: string | undefined): string | null {
    return name && /^[\w$.]{1,64}$/u.test(name) ? name : null;
}

/**
 * Reduces a Long Animation Frame to the fields worth logging, naming the script that spent the most time in it. The
 * attribution is the lead for "which code made this frame long"; the full script list is never sent.
 */
export function toSlowFrame(
    entry: LongAnimationFrameEntry,
    isDuringSessionSwitch: boolean,
): Omit<SlowAnimationFrame, 'endedAgoMs'> {
    const scripts = entry.scripts ?? [];
    let top: LongAnimationFrameScript | undefined;
    for (const script of scripts) if (!top || script.duration > top.duration) top = script;
    // The spec allows 0 for "no style and layout phase"; only a value inside the frame is a real start.
    const styleLayoutMs =
        entry.styleAndLayoutStart !== undefined && entry.styleAndLayoutStart >= entry.startTime
            ? entry.startTime + entry.duration - entry.styleAndLayoutStart
            : 0;
    return {
        durationMs: wholeMs(entry.duration),
        blockingMs: wholeMs(entry.blockingDuration),
        styleLayoutMs: wholeMs(styleLayoutMs),
        isDuringSessionSwitch,
        scriptCount: scripts.length,
        topScript: top
            ? {
                  invokerType: toInvokerType(top.invokerType),
                  durationMs: wholeMs(top.duration),
                  forcedStyleLayoutMs: wholeMs(top.forcedStyleAndLayoutDuration),
                  file: bundleFileName(top.sourceURL),
                  functionName: functionIdentifier(top.sourceFunctionName),
              }
            : null,
    };
}

/**
 * Collects Session switches and Long Animation Frames that crossed {@link JANK_THRESHOLD_MS} and reports them as one
 * rate-limited batch. Samples below the threshold cost a comparison and are dropped, so a healthy Renderer sends
 * nothing. Within a batch only the slowest samples are kept and the rest are counted, which bounds both memory and the
 * size of the record.
 */
export class RendererJankReporter {
    private chatLoads: PendingChatLoad[] = [];
    private frames: PendingFrame[] = [];
    private lastFlushAt: number | undefined;
    private omittedChatLoads = 0;
    private omittedFrames = 0;
    private omittedSwitches = 0;
    private switches: PendingSwitch[] = [];
    private recentSwitchWindows: Array<{ end: number; start: number }> = [];
    /**
     * Recent stretches where the document was hidden, in `now()` milliseconds. `end` is undefined while still hidden.
     */
    private hiddenWindows: Array<{ end?: number; start: number }> = [];
    private timer: unknown;

    constructor(private readonly dependencies: JankReporterDependencies) {}

    private enqueue<T>(
        queue: T[],
        item: T,
        capacity: number,
        weight: (item: T) => number,
        omit: () => void,
    ): void {
        if (queue.length < capacity) queue.push(item);
        else {
            // Keep the slowest: the smallest queued sample is the one displaced, and either way one sample is omitted.
            let smallest = 0;
            for (const [index, candidate] of queue.entries())
                if (weight(candidate) < weight(queue[smallest])) smallest = index;
            if (weight(item) > weight(queue[smallest])) queue[smallest] = item;
            omit();
        }
        this.schedule();
    }

    private schedule(): void {
        if (this.timer !== undefined) return;
        const now = this.dependencies.now();
        const earliest =
            this.lastFlushAt === undefined ? 0 : this.lastFlushAt + MIN_FLUSH_INTERVAL_MS - now;
        this.timer = this.dependencies.setTimer(
            () => this.flush(),
            Math.max(BATCH_WINDOW_MS, earliest),
        );
    }

    private wasHiddenDuring(start: number, end: number): boolean {
        return this.hiddenWindows.some(
            (window) => window.start <= end && (window.end ?? Infinity) >= start,
        );
    }

    /**
     * Records a finished switch. Every switch is remembered briefly for frame attribution; only a slow one is queued.
     */
    recordSessionSwitch(timing: SessionSwitchTiming): void {
        this.recentSwitchWindows.push({ start: timing.startedAt, end: timing.paintedAt });
        if (this.recentSwitchWindows.length > SWITCH_WINDOW_CAPACITY)
            this.recentSwitchWindows.shift();
        const totalMs = timing.paintedAt - timing.startedAt;
        if (totalMs < JANK_THRESHOLD_MS) return;
        this.enqueue(
            this.switches,
            {
                endedAt: timing.paintedAt,
                sample: {
                    totalMs: wholeMs(totalMs),
                    requestMs: wholeMs(timing.repliedAt - timing.startedAt),
                    convergeMs: wholeMs(timing.convergedAt - timing.repliedAt),
                    ...(timing.snapshotAt !== undefined && {
                        snapshotMs: wholeMs(timing.snapshotAt - timing.repliedAt),
                        applyMs: wholeMs(timing.convergedAt - timing.snapshotAt),
                    }),
                    paintMs: wholeMs(timing.paintedAt - timing.convergedAt),
                },
            },
            MAX_SWITCHES_PER_BATCH,
            (sample) => sample.sample.totalMs,
            () => (this.omittedSwitches += 1),
        );
    }

    /**
     * Records a finished Agent Chat cold load when it crossed {@link CHAT_LOAD_THRESHOLD_MS} or displayed a skeleton.
     */
    recordChatLoad(timing: ChatLoadTiming): void {
        const totalMs = timing.renderedAt - timing.startedAt;
        const skeletonMs = wholeMs(timing.skeletonMs);
        if (totalMs < CHAT_LOAD_THRESHOLD_MS && skeletonMs <= 0) return;
        this.enqueue(
            this.chatLoads,
            {
                endedAt: timing.renderedAt,
                sample: {
                    totalMs: wholeMs(totalMs),
                    readMs: wholeMs(timing.readAt - timing.startedAt),
                    skeletonMs,
                    provider: toProviderId(timing.provider),
                    hydrated: timing.hydrated,
                },
            },
            MAX_CHAT_LOADS_PER_BATCH,
            (sample) => sample.sample.totalMs,
            () => (this.omittedChatLoads += 1),
        );
    }

    /**
     * Tells the reporter the document became hidden or visible, so a throttled frame that is delivered after the window
     * came back can still be recognized as having happened while hidden.
     */
    noteVisibility(isVisible: boolean): void {
        const now = this.dependencies.now();
        const open = this.hiddenWindows.at(-1);
        if (isVisible) {
            if (open && open.end === undefined) open.end = now;
        } else if (!open || open.end !== undefined) {
            this.hiddenWindows.push({ start: now });
            if (this.hiddenWindows.length > HIDDEN_WINDOW_CAPACITY) this.hiddenWindows.shift();
        }
    }

    /**
     * Records one Long Animation Frame entry when it is long enough, the window is visible, and it is not just Chromium
     * throttling an idle window (see {@link isIdleThrottledFrame}).
     */
    recordFrame(entry: LongAnimationFrameEntry): void {
        if (entry.duration < JANK_THRESHOLD_MS || !this.dependencies.isDocumentVisible()) return;
        if (
            isIdleThrottledFrame(
                entry,
                this.wasHiddenDuring(entry.startTime, entry.startTime + entry.duration),
            )
        )
            return;
        this.enqueue(
            this.frames,
            {
                endedAt: entry.startTime + entry.duration,
                frame: toSlowFrame(entry, false),
                startedAt: entry.startTime,
            },
            MAX_FRAMES_PER_BATCH,
            (sample) => sample.frame.durationMs,
            () => (this.omittedFrames += 1),
        );
    }

    /**
     * Sends the pending batch when the minimum interval since the last one has passed; otherwise the scheduled timer
     * still sends it. Called when the window hides, so repeated hide and show cycles cannot beat the rate limit.
     */
    flushIfDue(): void {
        const lastFlushAt = this.lastFlushAt;
        if (
            lastFlushAt === undefined ||
            this.dependencies.now() - lastFlushAt >= MIN_FLUSH_INTERVAL_MS
        )
            this.flush();
    }

    /**
     * Sends the pending batch now, if any. Called by the timer.
     */
    flush(): void {
        if (this.timer !== undefined) this.dependencies.clearTimer(this.timer);
        this.timer = undefined;
        if (this.frames.length === 0 && this.switches.length === 0 && this.chatLoads.length === 0)
            return;
        const now = this.dependencies.now();
        const endedAgo = (endedAt: number) => wholeMs(now - endedAt);
        const diagnostic: RendererJankDiagnostic = {
            kind: 'renderer-jank',
            diagnosticId: this.dependencies.newId(),
            documentVisible: this.dependencies.isDocumentVisible(),
            // A frame is delivered before the switch that contains it finishes, so overlap is decided here, once the
            // switch windows are known.
            frames: this.frames.map(({ endedAt, frame, startedAt }) => ({
                ...frame,
                isDuringSessionSwitch: this.recentSwitchWindows.some(
                    (window) => startedAt <= window.end && endedAt >= window.start,
                ),
                endedAgoMs: endedAgo(endedAt),
            })),
            omittedFrameCount: this.omittedFrames,
            switches: this.switches.map(({ endedAt, sample }) => ({
                ...sample,
                endedAgoMs: endedAgo(endedAt),
            })),
            omittedSwitchCount: this.omittedSwitches,
            ...(this.chatLoads.length > 0 && {
                chatLoads: this.chatLoads.map(({ endedAt, sample }) => ({
                    ...sample,
                    endedAgoMs: endedAgo(endedAt),
                })),
                omittedChatLoadCount: this.omittedChatLoads,
            }),
        };
        this.chatLoads = [];
        this.frames = [];
        this.switches = [];
        this.omittedChatLoads = 0;
        this.omittedFrames = 0;
        this.omittedSwitches = 0;
        this.lastFlushAt = now;
        this.dependencies.report(diagnostic);
    }
}
