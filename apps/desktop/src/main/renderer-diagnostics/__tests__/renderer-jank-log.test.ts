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
        expect(
            rendererJankLogLevel({
                ...diagnostic,
                chatLoads: [
                    {
                        totalMs: 1_050,
                        readMs: 100,
                        skeletonMs: 900,
                        provider: 'codex',
                        hydrated: false,
                        endedAgoMs: 10,
                    },
                ],
                omittedChatLoadCount: 0,
            }),
        ).toBe('warn');
    });

    it('flattens Agent Chat load samples slowest first', () => {
        const fields = rendererJankLogFields({
            ...diagnostic,
            switches: [],
            frames: [],
            omittedFrameCount: 0,
            chatLoads: [
                {
                    totalMs: 300,
                    readMs: 40,
                    skeletonMs: 0,
                    provider: 'claude',
                    hydrated: true,
                    endedAgoMs: 50,
                },
                {
                    totalMs: 850,
                    readMs: 120,
                    skeletonMs: 700,
                    provider: 'antigravity',
                    hydrated: false,
                    endedAgoMs: 20,
                },
            ],
            omittedChatLoadCount: 1,
        });

        expect(fields).toMatchObject({
            chatLoadCount: 2,
            omittedChatLoadCount: 1,
            chatLoads:
                'total=850,read=120,skeleton=700,provider=antigravity,hydrated=false,endedAgo=20;total=300,read=40,skeleton=0,provider=claude,hydrated=true,endedAgo=50',
        });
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

    it('aggregates mild Chat loads and logs notable ones immediately', () => {
        let now = 0;
        const gate = new RendererJankLogGate(60_000, () => now);
        const chatBatch = (totalMs: number): RendererJankDiagnostic => ({
            ...diagnostic,
            frames: [],
            omittedFrameCount: 0,
            switches: [],
            chatLoads: [
                {
                    totalMs,
                    readMs: 30,
                    skeletonMs: totalMs - 30,
                    provider: 'codex',
                    hydrated: false,
                    endedAgoMs: 5,
                },
            ],
            omittedChatLoadCount: 0,
        });
        expect(gate.admit(chatBatch(350), 'workbench')).toEqual([]);
        now += 60_000;
        const records = gate.admit(chatBatch(700), 'workbench');
        expect(records).toHaveLength(2);
        expect(records[0]?.fields).toMatchObject({
            code: 'RENDERER_JANK_WINDOW',
            chatLoads: 1,
            maxChatLoadMs: 350,
        });
        expect(records[1]?.fields).toMatchObject({
            code: 'RENDERER_JANK',
            chatLoadCount: 1,
        });
    });
});
