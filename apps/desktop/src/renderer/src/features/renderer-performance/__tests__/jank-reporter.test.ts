import type { RendererJankDiagnostic } from '@caxri/protocol';
import { rendererDiagnosticSchema } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import {
    bundleFileName,
    CHAT_LOAD_THRESHOLD_MS,
    JANK_THRESHOLD_MS,
    RendererJankReporter,
    toSlowFrame,
} from '../jank-reporter';

function createReporter(options: { visible?: boolean } = {}) {
    let nowMs = 10_000;
    const reports: RendererJankDiagnostic[] = [];
    const timers: Array<{ callback: () => void; delayMs: number; fired: boolean }> = [];
    let ids = 0;
    const reporter = new RendererJankReporter({
        clearTimer: (handle) => {
            (handle as { fired: boolean }).fired = true;
        },
        isDocumentVisible: () => options.visible ?? true,
        newId: () => `00000000-0000-4000-8000-${String((ids += 1)).padStart(12, '0')}`,
        now: () => nowMs,
        report: (diagnostic) => reports.push(diagnostic),
        setTimer: (callback, delayMs) => {
            const timer = { callback, delayMs, fired: false };
            timers.push(timer);
            return timer;
        },
    });
    return {
        reporter,
        reports,
        timers,
        advance: (ms: number) => (nowMs += ms),
        fire: () => {
            const timer = timers.findLast((candidate) => !candidate.fired);
            if (!timer) return;
            timer.fired = true;
            timer.callback();
        },
    };
}

const slowSwitch = (startedAt: number, totalMs: number) => ({
    startedAt,
    repliedAt: startedAt + totalMs * 0.6,
    convergedAt: startedAt + totalMs * 0.9,
    paintedAt: startedAt + totalMs,
});

describe('Renderer jank reporter', () => {
    it('sends nothing for fast switches and short frames', () => {
        const { reporter, reports, timers } = createReporter();

        reporter.recordSessionSwitch(slowSwitch(0, JANK_THRESHOLD_MS - 1));
        reporter.recordFrame({ startTime: 0, duration: JANK_THRESHOLD_MS - 1 });

        expect(timers).toEqual([]);
        expect(reports).toEqual([]);
    });

    it('reports a slow switch split into request, converge, and paint time', () => {
        const { reporter, reports, fire, advance } = createReporter();

        reporter.recordSessionSwitch(slowSwitch(9_500, 400));
        advance(100);
        fire();

        expect(reports).toHaveLength(1);
        expect(reports[0]?.switches).toEqual([
            { totalMs: 400, requestMs: 240, convergeMs: 120, paintMs: 40, endedAgoMs: 200 },
        ]);
        expect(() => rendererDiagnosticSchema.parse(reports[0])).not.toThrow();
    });

    it('splits convergence into the snapshot read and the apply when the arrival is known', () => {
        const { reporter, reports, fire, advance } = createReporter();

        reporter.recordSessionSwitch({ ...slowSwitch(9_500, 400), snapshotAt: 9_500 + 300 });
        advance(100);
        fire();

        expect(reports[0]?.switches).toEqual([
            {
                totalMs: 400,
                requestMs: 240,
                convergeMs: 120,
                snapshotMs: 60,
                applyMs: 60,
                paintMs: 40,
                endedAgoMs: 200,
            },
        ]);
        expect(() => rendererDiagnosticSchema.parse(reports[0])).not.toThrow();
    });

    it('attributes the slowest script and marks a frame that overlapped a switch', () => {
        const { reporter, reports, fire } = createReporter();

        reporter.recordSessionSwitch(slowSwitch(1_000, 300));
        reporter.recordFrame({
            startTime: 1_050,
            duration: 180,
            blockingDuration: 130,
            styleAndLayoutStart: 1_190,
            scripts: [
                { duration: 20, invokerType: 'event-listener', sourceURL: 'app://x/assets/a.js' },
                {
                    duration: 95,
                    forcedStyleAndLayoutDuration: 30,
                    invokerType: 'user-callback',
                    sourceFunctionName: 'renderRows',
                    sourceURL: 'app://caxri/assets/index-ab12.js?v=3',
                },
            ],
        });
        fire();

        expect(reports[0]?.frames).toEqual([
            {
                durationMs: 180,
                blockingMs: 130,
                styleLayoutMs: 40,
                isDuringSessionSwitch: true,
                scriptCount: 2,
                endedAgoMs: 8_770,
                topScript: {
                    invokerType: 'user-callback',
                    durationMs: 95,
                    forcedStyleLayoutMs: 30,
                    file: 'index-ab12.js',
                    functionName: 'renderRows',
                },
            },
        ]);
        expect(() => rendererDiagnosticSchema.parse(reports[0])).not.toThrow();
    });

    it('marks a frame delivered before its switch finished, and treats a zero layout start as absent', () => {
        const { reporter, reports, fire } = createReporter();

        reporter.recordFrame({
            startTime: 1_100,
            duration: 150,
            blockingDuration: 80,
            styleAndLayoutStart: 0,
        });
        reporter.recordSessionSwitch(slowSwitch(1_000, 400));
        fire();

        expect(reports[0]?.frames[0]).toMatchObject({
            isDuringSessionSwitch: true,
            styleLayoutMs: 0,
        });
    });

    it('does not let a visibility flush beat the minimum interval', () => {
        const { reporter, reports, advance, fire } = createReporter();

        reporter.recordFrame({ startTime: 0, duration: 200, blockingDuration: 150 });
        fire();
        advance(1_000);
        reporter.recordFrame({ startTime: 0, duration: 200, blockingDuration: 150 });
        reporter.flushIfDue();
        expect(reports).toHaveLength(1);

        advance(10_000);
        reporter.flushIfDue();
        expect(reports).toHaveLength(2);
    });

    it('drops an idle ~1 s frame with no scripts and no blocking, as Chromium throttling', () => {
        const { reporter, timers } = createReporter();

        reporter.recordFrame({
            startTime: 2_000,
            duration: 1_008,
            blockingDuration: 0,
            renderStart: 3_005,
            styleAndLayoutStart: 3_006,
            scripts: [],
        });

        expect(timers).toEqual([]);
    });

    it('drops an empty frame that happened while hidden even if it is delivered after the window came back', () => {
        const { reporter, reports, timers, advance, fire } = createReporter();

        reporter.noteVisibility(false);
        advance(100);
        reporter.noteVisibility(true);
        // Rendering work this long would normally keep an empty frame, but the document was hidden for it.
        reporter.recordFrame({
            startTime: 9_950,
            duration: 300,
            blockingDuration: 0,
            renderStart: 9_960,
        });
        expect(timers).toEqual([]);

        // A frame after the window returned is judged on its own evidence.
        reporter.recordFrame({
            startTime: 10_200,
            duration: 300,
            blockingDuration: 0,
            renderStart: 10_210,
        });
        fire();
        expect(reports[0]?.frames).toHaveLength(1);
    });

    it('keeps genuine long frames: scripts, blocking, or real render work', () => {
        const { reporter, reports, fire } = createReporter();

        reporter.recordFrame({
            startTime: 0,
            duration: 1_000,
            blockingDuration: 0,
            scripts: [{ duration: 400, invokerType: 'event-listener' }],
        });
        reporter.recordFrame({ startTime: 0, duration: 1_008, blockingDuration: 900 });
        reporter.recordFrame({
            startTime: 0,
            duration: 300,
            blockingDuration: 0,
            renderStart: 10,
            styleAndLayoutStart: 100,
        });
        // Many short tasks under the attribution and blocking floors add up to a busy frame without a throttle cadence.
        reporter.recordFrame({
            startTime: 0,
            duration: 125,
            blockingDuration: 0,
            renderStart: 100,
            scripts: [],
        });
        fire();

        expect(reports[0]?.frames).toHaveLength(4);
    });

    it('ignores frames while the window is hidden', () => {
        const { reporter, timers } = createReporter({ visible: false });

        reporter.recordFrame({ startTime: 0, duration: 500 });

        expect(timers).toEqual([]);
    });

    it('keeps the slowest samples of a burst and counts the rest', () => {
        const { reporter, reports, fire } = createReporter();

        for (const duration of [110, 120, 130, 140, 150, 900, 105]) {
            reporter.recordFrame({ startTime: 5_000, duration, blockingDuration: 60 });
        }
        fire();

        const frame = reports[0]?.frames
            .map((candidate) => candidate.durationMs)
            .toSorted((left, right) => left - right);
        expect(frame).toEqual([120, 130, 140, 150, 900]);
        expect(reports[0]?.omittedFrameCount).toBe(2);
    });

    it('delays the next batch until the minimum interval has passed', () => {
        const { reporter, reports, timers, fire, advance } = createReporter();

        reporter.recordFrame({ startTime: 0, duration: 200, blockingDuration: 150 });
        fire();
        advance(1_000);
        reporter.recordFrame({ startTime: 0, duration: 200, blockingDuration: 150 });

        expect(reports).toHaveLength(1);
        expect(timers.at(-1)?.delayMs).toBe(9_000);
        fire();
        expect(reports).toHaveLength(2);
    });

    it('drops script locations that are not plain bundle names', () => {
        expect(bundleFileName('app://caxri/assets/index-ab12.js?x=1')).toBe('index-ab12.js');
        expect(bundleFileName('file:///Users/someone/My Project.js')).toBeNull();
        expect(bundleFileName(undefined)).toBeNull();
        expect(
            toSlowFrame(
                { startTime: 0, duration: 120, scripts: [{ duration: 5, invokerType: 'weird' }] },
                false,
            ).topScript?.invokerType,
        ).toBe('unknown');
    });

    it('reports slow Agent Chat loads and skeleton flashes, ignoring fast cached opens', () => {
        const { reporter, reports, timers, fire, advance } = createReporter();

        reporter.recordChatLoad({
            startedAt: 9_000,
            readAt: 9_010,
            renderedAt: 9_000 + CHAT_LOAD_THRESHOLD_MS - 1,
            skeletonMs: 0,
            provider: 'antigravity',
            hydrated: true,
        });
        expect(timers).toEqual([]);
        expect(reports).toEqual([]);

        reporter.recordChatLoad({
            startedAt: 9_500,
            readAt: 9_560,
            renderedAt: 9_620,
            skeletonMs: 60,
            provider: 'Codex/bad',
            hydrated: false,
        });
        reporter.recordChatLoad({
            startedAt: 9_000,
            readAt: 9_050,
            renderedAt: 9_400,
            skeletonMs: 0,
            provider: 'claude',
            hydrated: true,
        });
        advance(100);
        fire();

        expect(reports).toHaveLength(1);
        expect(reports[0]?.chatLoads).toEqual([
            {
                totalMs: 120,
                readMs: 60,
                skeletonMs: 60,
                provider: 'unknown',
                hydrated: false,
                endedAgoMs: 480,
            },
            {
                totalMs: 400,
                readMs: 50,
                skeletonMs: 0,
                provider: 'claude',
                hydrated: true,
                endedAgoMs: 700,
            },
        ]);
        expect(reports[0]?.omittedChatLoadCount).toBe(0);
        expect(() => rendererDiagnosticSchema.parse(reports[0])).not.toThrow();
    });

    it('keeps the slowest Agent Chat loads in a burst and counts omitted ones', () => {
        const { reporter, reports, fire } = createReporter();

        for (const totalMs of [300, 320, 340, 360, 380, 950, 260]) {
            reporter.recordChatLoad({
                startedAt: 5_000,
                readAt: 5_020,
                renderedAt: 5_000 + totalMs,
                skeletonMs: 0,
                provider: 'codex',
                hydrated: true,
            });
        }
        fire();

        const totals = reports[0]?.chatLoads
            ?.map((load) => load.totalMs)
            .toSorted((left, right) => left - right);
        expect(totals).toEqual([320, 340, 360, 380, 950]);
        expect(reports[0]?.omittedChatLoadCount).toBe(2);
    });
});
