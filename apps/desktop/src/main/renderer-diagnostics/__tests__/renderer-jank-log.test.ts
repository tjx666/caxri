import type { RendererJankDiagnostic } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import {
    rendererJankLogFields,
    RendererJankLogGate,
    rendererJankLogLevel,
} from '../renderer-jank-log';

const diagnostic: RendererJankDiagnostic = {
    kind: 'renderer-jank',
    diagnosticId: 'd66947a8-0da0-4a4b-8629-a7694116d8e5',
    documentVisible: true,
    omittedFrameCount: 1,
    omittedSwitchCount: 0,
    switches: [
        { totalMs: 150, requestMs: 100, convergeMs: 30, paintMs: 20, endedAgoMs: 50 },
        {
            totalMs: 400,
            requestMs: 300,
            convergeMs: 60,
            snapshotMs: 45,
            applyMs: 15,
            paintMs: 40,
            endedAgoMs: 900,
        },
    ],
    frames: [
        {
            durationMs: 180,
            endedAgoMs: 20,
            blockingMs: 130,
            styleLayoutMs: 40,
            isDuringSessionSwitch: true,
            scriptCount: 2,
            topScript: {
                invokerType: 'user-callback',
                durationMs: 95,
                forcedStyleLayoutMs: 30,
                file: 'index-ab12.js',
                functionName: null,
            },
        },
    ],
};

describe('Renderer jank log', () => {
    it('flattens samples slowest first into queryable scalar fields', () => {
        const fields = rendererJankLogFields(diagnostic);

        expect(fields).toMatchObject({
            code: 'RENDERER_JANK',
            switchCount: 2,
            frameCount: 1,
            omittedFrameCount: 1,
        });
        expect(String(fields.switches).split(';', 1)[0]).toBe(
            'total=400,request=300,converge=60,snapshot=45,apply=15,paint=40,endedAgo=900',
        );
        expect(String(fields.switches).split(';', 2)[1]).toBe(
            'total=150,request=100,converge=30,paint=20,endedAgo=50',
        );
        expect(fields.frames).toBe(
            'duration=180,blocking=130,styleLayout=40,scripts=2,duringSwitch=true,endedAgo=20,topInvoker=user-callback,topMs=95,topForcedLayoutMs=30,topFile=index-ab12.js,topFunction=-',
        );
    });

    it('escalates to warn only when a sample reached one second', () => {
        expect(rendererJankLogLevel(diagnostic)).toBe('info');
        expect(
            rendererJankLogLevel({
                ...diagnostic,
                switches: [{ ...diagnostic.switches[0], totalMs: 1_000 }],
            }),
        ).toBe('warn');
    });
});

describe('RendererJankLogGate', () => {
    const batch = (totalMs: number): RendererJankDiagnostic => ({
        ...diagnostic,
        frames: [],
        omittedFrameCount: 0,
        switches: [{ totalMs, requestMs: 10, convergeMs: 10, paintMs: 10, endedAgoMs: 5 }],
    });

    it('counts ordinary batches and writes one aggregate per window', () => {
        let now = 0;
        const gate = new RendererJankLogGate(60_000, () => now);
        expect(gate.admit(batch(300), 'workbench')).toEqual([]);
        now += 1_000;
        expect(gate.admit(batch(450), 'workbench')).toEqual([]);
        now += 60_000;
        const records = gate.admit(batch(200), 'workbench');
        expect(records).toHaveLength(1);
        expect(records[0]).toMatchObject({
            level: 'info',
            fields: {
                code: 'RENDERER_JANK_WINDOW',
                batches: 2,
                switches: 2,
                totalSwitchMs: 750,
                maxSwitchMs: 450,
                window: 'workbench',
            },
        });
    });

    it('keeps a notable batch whole, in order after an elapsed aggregate', () => {
        let now = 0;
        const gate = new RendererJankLogGate(60_000, () => now);
        gate.admit(batch(300), 'workbench');
        now += 60_000;
        const records = gate.admit(batch(700), 'workbench');
        expect(records.map((record) => record.fields.code)).toEqual([
            'RENDERER_JANK_WINDOW',
            'RENDERER_JANK',
        ]);
        expect(gate.admit(batch(1_200), 'workbench')[0]?.level).toBe('warn');
    });

    it('windows each Renderer separately', () => {
        let now = 0;
        const gate = new RendererJankLogGate(60_000, () => now);
        gate.admit(batch(300), 'workbench');
        now += 60_000;
        expect(gate.admit(batch(300), 'bot')).toEqual([]);
    });
});
