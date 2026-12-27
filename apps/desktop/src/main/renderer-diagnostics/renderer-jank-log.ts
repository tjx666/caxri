import type { RendererJankDiagnostic } from '@caxri/protocol';

type LogFields = Record<string, boolean | number | string | null>;

/**
 * A batch whose slowest sample reaches this is a stall the user noticed, not a hitch, and is logged at `warn`.
 */
const WARN_AT_MS = 1_000;

export function rendererJankLogLevel(diagnostic: RendererJankDiagnostic): 'info' | 'warn' {
    const slowest = Math.max(
        0,
        ...diagnostic.switches.map((sample) => sample.totalMs),
        ...diagnostic.frames.map((frame) => frame.durationMs),
        ...(diagnostic.chatLoads ?? []).map((load) => load.totalMs),
    );
    return slowest >= WARN_AT_MS ? 'warn' : 'info';
}

/**
 * Flattens a Renderer jank batch into scalar fields that `caxri logs query` can match. Each sample is one
 * `key=value,...;` segment so a single field still reads in order, slowest first, without nested JSON. Every value is a
 * number, a boolean, an invoker name, or a Caxri bundle identifier already validated by the protocol schema.
 */
export function rendererJankLogFields(diagnostic: RendererJankDiagnostic): LogFields {
    const switches = diagnostic.switches
        .toSorted((left, right) => right.totalMs - left.totalMs)
        .map(
            (sample) =>
                `total=${sample.totalMs},request=${sample.requestMs},converge=${sample.convergeMs}${
                    sample.snapshotMs === undefined
                        ? ''
                        : `,snapshot=${sample.snapshotMs},apply=${sample.applyMs ?? 0}`
                },paint=${sample.paintMs},endedAgo=${sample.endedAgoMs}`,
        );
    const frames = diagnostic.frames
        .toSorted((left, right) => right.durationMs - left.durationMs)
        .map((frame) => {
            const script = frame.topScript;
            const top = script
                ? `,topInvoker=${script.invokerType},topMs=${script.durationMs},topForcedLayoutMs=${script.forcedStyleLayoutMs},topFile=${script.file ?? '-'},topFunction=${script.functionName ?? '-'}`
                : '';
            return `duration=${frame.durationMs},blocking=${frame.blockingMs},styleLayout=${frame.styleLayoutMs},scripts=${frame.scriptCount},duringSwitch=${frame.isDuringSessionSwitch},endedAgo=${frame.endedAgoMs}${top}`;
        });
    const chatLoads = (diagnostic.chatLoads ?? [])
        .toSorted((left, right) => right.totalMs - left.totalMs)
        .map(
            (load) =>
                `total=${load.totalMs},read=${load.readMs},skeleton=${load.skeletonMs},provider=${load.provider},hydrated=${load.hydrated},endedAgo=${load.endedAgoMs}`,
        );
    return {
        code: 'RENDERER_JANK',
        diagnosticId: diagnostic.diagnosticId,
        documentVisible: diagnostic.documentVisible,
        switchCount: diagnostic.switches.length,
        omittedSwitchCount: diagnostic.omittedSwitchCount,
        frameCount: diagnostic.frames.length,
        omittedFrameCount: diagnostic.omittedFrameCount,
        ...(chatLoads.length > 0 && {
            chatLoadCount: chatLoads.length,
            omittedChatLoadCount: diagnostic.omittedChatLoadCount ?? 0,
            chatLoads: chatLoads.join(';'),
        }),
        ...(switches.length > 0 && { switches: switches.join(';') }),
        ...(frames.length > 0 && { frames: frames.join(';') }),
    };
}

/**
 * A batch whose slowest sample stays below this keeps no record of its own: it is the ordinary 100 to 600 ms Session
 * switch that production logged 10,300 times in 17 days (about 6,300 of them a 300 to 600 ms switch), so the batches
 * rotated every genuine stall out of the log. Their count and worst case are kept in the window aggregate.
 */
const NOTABLE_BATCH_MS = 600;

/**
 * How long ordinary batches accumulate before one aggregate record is written.
 */
const JANK_WINDOW_MS = 10 * 60_000;

interface JankWindow {
    batches: number;
    chatLoads: number;
    frames: number;
    maxChatLoadMs: number;
    maxFrameMs: number;
    maxSwitchMs: number;
    startedAt: number;
    switches: number;
    totalSwitchMs: number;
}

export interface RendererJankLogRecord {
    fields: LogFields;
    level: 'info' | 'warn';
}

/**
 * Decides which Renderer jank batches are written individually. A batch with a sample at or above
 * {@link NOTABLE_BATCH_MS} (and every `warn` batch) keeps its full record. Anything milder only feeds a per-window
 * aggregate (`code: RENDERER_JANK_WINDOW`) written when the first batch after the window elapsed arrives, so an idle
 * app writes nothing and a busy one writes at most one line per ten minutes per Renderer window.
 */
export class RendererJankLogGate {
    private readonly windows = new Map<string, JankWindow>();

    constructor(
        private readonly windowMs = JANK_WINDOW_MS,
        private readonly now: () => number = Date.now,
    ) {}

    private summarize(window: JankWindow, now: number, windowName: string): RendererJankLogRecord {
        return {
            level: 'info',
            fields: {
                code: 'RENDERER_JANK_WINDOW',
                windowMs: now - window.startedAt,
                batches: window.batches,
                switches: window.switches,
                totalSwitchMs: window.totalSwitchMs,
                maxSwitchMs: window.maxSwitchMs,
                frames: window.frames,
                maxFrameMs: window.maxFrameMs,
                chatLoads: window.chatLoads,
                maxChatLoadMs: window.maxChatLoadMs,
                window: windowName,
            },
        };
    }

    /**
     * Returns the records to write for one batch, in order.
     */
    admit(diagnostic: RendererJankDiagnostic, window: string): RendererJankLogRecord[] {
        const records: RendererJankLogRecord[] = [];
        const now = this.now();
        const open = this.windows.get(window);
        if (open && now - open.startedAt >= this.windowMs) {
            this.windows.delete(window);
            records.push(this.summarize(open, now, window));
        }
        const slowest = Math.max(
            0,
            ...diagnostic.switches.map((sample) => sample.totalMs),
            ...diagnostic.frames.map((frame) => frame.durationMs),
            ...(diagnostic.chatLoads ?? []).map((load) => load.totalMs),
        );
        if (slowest >= NOTABLE_BATCH_MS) {
            records.push({
                level: rendererJankLogLevel(diagnostic),
                fields: { ...rendererJankLogFields(diagnostic), window },
            });
            return records;
        }
        const current = this.windows.get(window) ?? {
            batches: 0,
            chatLoads: 0,
            frames: 0,
            maxChatLoadMs: 0,
            maxFrameMs: 0,
            maxSwitchMs: 0,
            startedAt: now,
            switches: 0,
            totalSwitchMs: 0,
        };
        this.windows.set(window, current);
        current.batches += 1;
        current.frames += diagnostic.frames.length + diagnostic.omittedFrameCount;
        current.switches += diagnostic.switches.length + diagnostic.omittedSwitchCount;
        current.chatLoads +=
            (diagnostic.chatLoads?.length ?? 0) + (diagnostic.omittedChatLoadCount ?? 0);
        for (const sample of diagnostic.switches) {
            current.totalSwitchMs += sample.totalMs;
            current.maxSwitchMs = Math.max(current.maxSwitchMs, sample.totalMs);
        }
        for (const frame of diagnostic.frames)
            current.maxFrameMs = Math.max(current.maxFrameMs, frame.durationMs);
        const chatLoads = diagnostic.chatLoads ?? [];
        for (const load of chatLoads)
            current.maxChatLoadMs = Math.max(current.maxChatLoadMs, load.totalMs);
        return records;
    }
}
