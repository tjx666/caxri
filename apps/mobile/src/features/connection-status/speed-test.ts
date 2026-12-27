import type {
    MobileConnectionSpeedTestParameters,
    MobileConnectionSpeedTestResult,
} from '@caxri/protocol';
import { MOBILE_SPEED_TEST_MAX_BYTES } from '@caxri/protocol';

import {
    MobileConnectionClosedError,
    MobileGatewayTimeoutError,
} from '../connection/mobile-gateway-errors';

type SpeedTestPhase = 'cancelled' | 'done' | 'download' | 'error' | 'idle' | 'ping' | 'upload';
export type SpeedTestErrorCode = 'cancelled' | 'disconnected' | 'failed' | 'timeout';

/**
 * Classifies a speed test failure into a closed UI error code without relying on error message strings.
 */
export function classifySpeedTestError(error: unknown, signal?: AbortSignal): SpeedTestErrorCode {
    if (signal?.aborted) return 'cancelled';
    if (error instanceof MobileConnectionClosedError) return 'disconnected';
    if (error instanceof MobileGatewayTimeoutError) return 'timeout';
    return 'failed';
}

interface SpeedTestSample {
    elapsedMs: number;
    bytesPerSec: number;
    phase: 'download' | 'upload';
}

export interface SpeedTestResult {
    completedAt: number;
    idleMedianRttMs: number | null;
    jitterMs: number | null;
    downloadBytesPerSec: number;
    downloadBytes: number;
    downloadDurationMs: number;
    downloadLoadedRttMs: number | null;
    uploadBytesPerSec: number;
    uploadBytes: number;
    uploadDurationMs: number;
    uploadLoadedRttMs: number | null;
    samples: SpeedTestSample[];
}

export interface SpeedTestProgress {
    phase: SpeedTestPhase;
    /**
     * Normalized 0..1 progress across ping, download, and upload.
     */
    progress: number;
    liveDownloadBps: number;
    liveUploadBps: number;
    idleMedianRttMs: number | null;
    jitterMs: number | null;
    samples: SpeedTestSample[];
    result: SpeedTestResult | null;
    errorCode?: SpeedTestErrorCode;
}

export interface RunSpeedTestOptions {
    invoke: (
        parameters: MobileConnectionSpeedTestParameters,
    ) => Promise<MobileConnectionSpeedTestResult>;
    onProgress?: (progress: SpeedTestProgress) => void;
    signal?: AbortSignal;
    now?: () => number;
    pingCount?: number;
    phaseDurationMs?: number;
    maxPhaseBytes?: number;
    sampleIntervalMs?: number;
}

const DEFAULT_PING_COUNT = 5;
const DEFAULT_PHASE_DURATION_MS = 3_500;
const DEFAULT_MAX_PHASE_BYTES = 4 * 1024 * 1024;
const DEFAULT_SAMPLE_INTERVAL_MS = 250;
const INITIAL_CHUNK_BYTES = 8_192;
const MID_CHUNK_BYTES = 16_384;
const MAX_CHUNK_BYTES = Math.min(32_768, MOBILE_SPEED_TEST_MAX_BYTES);
const MAX_CONCURRENCY = 4;

const payloadCache = new Map<number, string>();
const uploadPayload = (bytes: number): string => {
    const clamped = Math.max(1, Math.min(bytes, MOBILE_SPEED_TEST_MAX_BYTES));
    let cached = payloadCache.get(clamped);
    if (!cached) {
        cached = 'a'.repeat(clamped);
        payloadCache.set(clamped, cached);
    }
    return cached;
};

const medianOf = (values: readonly number[]): number | null => {
    if (values.length === 0) return null;
    // eslint-disable-next-line unicorn/no-array-sort -- The mobile Hermes target does not support ES2023 toSorted.
    const sorted = values.slice().sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    if (sorted.length % 2 === 1) return sorted[middle];
    return Math.round((sorted[middle - 1] + sorted[middle]) / 2);
};

const jitterOf = (values: readonly number[]): number | null => {
    if (values.length < 2) return null;
    let totalDiff = 0;
    for (let index = 1; index < values.length; index += 1)
        totalDiff += Math.abs(values[index] - values[index - 1]);
    return Math.round(totalDiff / (values.length - 1));
};

const isAbortedError = (signal?: AbortSignal): boolean => Boolean(signal?.aborted);

interface TransferPhaseResult {
    bytes: number;
    durationMs: number;
    bytesPerSec: number;
    loadedRttMs: number | null;
}

async function runTransferPhase(input: {
    phase: 'download' | 'upload';
    invoke: RunSpeedTestOptions['invoke'];
    now: () => number;
    signal?: AbortSignal;
    durationMs: number;
    maxBytes: number;
    sampleIntervalMs: number;
    onSample: (sample: SpeedTestSample, bytesPerSec: number, phaseProgress: number) => void;
}): Promise<TransferPhaseResult> {
    const startedAt = input.now();
    const deadline = startedAt + input.durationMs;
    let totalBytes = 0;
    let windowBytes = 0;
    let lastSampleAt = startedAt;
    let chunkBytes = INITIAL_CHUNK_BYTES;
    let targetConcurrency = 1;
    let activeWorkers = 0;
    const chunkRtts: number[] = [];
    let firstError: Error | undefined;
    let isStopped = false;

    const recordSample = (isForced: boolean): void => {
        const current = input.now();
        const elapsedSinceSample = current - lastSampleAt;
        if (!isForced && elapsedSinceSample < input.sampleIntervalMs) return;
        const safeWindowMs = Math.max(1, elapsedSinceSample);
        const instantBps = Math.round((windowBytes * 1_000) / safeWindowMs);
        const elapsedMs = Math.max(0, Math.round(current - startedAt));
        const timeRatio = elapsedMs / Math.max(1, input.durationMs);
        const byteRatio = totalBytes / Math.max(1, input.maxBytes);
        input.onSample(
            { elapsedMs, bytesPerSec: instantBps, phase: input.phase },
            instantBps,
            Math.min(1, Math.max(timeRatio, byteRatio)),
        );
        windowBytes = 0;
        lastSampleAt = current;
    };

    const shouldStop = (): boolean =>
        isStopped ||
        isAbortedError(input.signal) ||
        input.now() >= deadline ||
        totalBytes >= input.maxBytes;

    const runOneChunk = async (): Promise<void> => {
        const size = chunkBytes;
        const chunkStart = input.now();
        const response = await input.invoke(
            input.phase === 'download'
                ? { mode: 'download', responseBytes: size }
                : { mode: 'upload', payload: uploadPayload(size) },
        );
        const chunkElapsed = Math.max(1, input.now() - chunkStart);
        chunkRtts.push(chunkElapsed);
        const countedBytes =
            input.phase === 'download' ? (response.payload?.length ?? 0) : response.receivedBytes;
        totalBytes += countedBytes;
        windowBytes += countedBytes;
        if (chunkElapsed < 250 && chunkBytes < MID_CHUNK_BYTES) chunkBytes = MID_CHUNK_BYTES;
        else if (chunkElapsed < 150 && chunkBytes < MAX_CHUNK_BYTES) chunkBytes = MAX_CHUNK_BYTES;
        if (chunkElapsed < 250 && targetConcurrency < 2) targetConcurrency = 2;
        else if (chunkElapsed < 120 && targetConcurrency < MAX_CONCURRENCY)
            targetConcurrency = Math.min(MAX_CONCURRENCY, targetConcurrency + 1);
        recordSample(false);
    };

    await new Promise<void>((resolve) => {
        const pump = (): void => {
            while (activeWorkers < targetConcurrency && !shouldStop()) {
                activeWorkers += 1;
                void runOneChunk()
                    .catch((error: unknown) => {
                        firstError ??= error instanceof Error ? error : new Error(String(error));
                        isStopped = true;
                    })
                    .finally(() => {
                        activeWorkers -= 1;
                        if (activeWorkers === 0 && shouldStop()) resolve();
                        else pump();
                    });
            }
            if (activeWorkers === 0 && shouldStop()) resolve();
        };
        pump();
    });

    if (isAbortedError(input.signal)) throw new Error('Speed test cancelled');
    if (firstError !== undefined && totalBytes === 0) throw firstError;
    if (windowBytes > 0) recordSample(true);
    const durationMs = Math.max(1, Math.round(input.now() - startedAt));
    return {
        bytes: totalBytes,
        durationMs,
        bytesPerSec: Math.round((totalBytes * 1_000) / durationMs),
        loadedRttMs: medianOf(chunkRtts),
    };
}

/**
 * Runs a bounded, cancellable 3-phase speed test (idle ping/jitter, adaptive download, adaptive upload) over the active
 * encrypted gateway socket.
 */
export async function runConnectionSpeedTest(
    options: RunSpeedTestOptions,
): Promise<SpeedTestResult> {
    const now = options.now ?? Date.now;
    const pingCount = options.pingCount ?? DEFAULT_PING_COUNT;
    const phaseDurationMs = options.phaseDurationMs ?? DEFAULT_PHASE_DURATION_MS;
    const maxPhaseBytes = options.maxPhaseBytes ?? DEFAULT_MAX_PHASE_BYTES;
    const sampleIntervalMs = options.sampleIntervalMs ?? DEFAULT_SAMPLE_INTERVAL_MS;
    const samples: SpeedTestSample[] = [];
    let liveDownloadBps = 0;
    let liveUploadBps = 0;
    let idleMedianRttMs: number | null = null;
    let jitterMs: number | null = null;

    const emit = (
        phase: SpeedTestPhase,
        progress: number,
        result: SpeedTestResult | null,
    ): void => {
        options.onProgress?.({
            phase,
            progress: Math.min(1, Math.max(0, progress)),
            liveDownloadBps,
            liveUploadBps,
            idleMedianRttMs,
            jitterMs,
            samples: [...samples],
            result,
        });
    };

    emit('ping', 0, null);
    const pingRtts: number[] = [];
    /**
     * Idle RTT pings run strictly sequentially so they do not queue behind each other.
     */
    const runPing = async (index: number): Promise<void> => {
        if (index >= pingCount) return;
        if (isAbortedError(options.signal)) throw new Error('Speed test cancelled');
        const startedAt = now();
        await options.invoke({ mode: 'ping' });
        const elapsedMs = now() - startedAt;
        pingRtts.push(Math.max(0, Math.round(elapsedMs)));
        idleMedianRttMs = medianOf(pingRtts);
        jitterMs = jitterOf(pingRtts);
        const ratio = (index + 1) / Math.max(1, pingCount);
        emit('ping', ratio * 0.14, null);
        return runPing(index + 1);
    };
    await runPing(0);

    emit('download', 0.15, null);
    const download = await runTransferPhase({
        phase: 'download',
        invoke: options.invoke,
        now,
        signal: options.signal,
        durationMs: phaseDurationMs,
        maxBytes: maxPhaseBytes,
        sampleIntervalMs,
        onSample: (sample, bps, phaseProgress) => {
            samples.push(sample);
            liveDownloadBps = bps;
            emit('download', 0.15 + phaseProgress * 0.42, null);
        },
    });
    liveDownloadBps = download.bytesPerSec;

    emit('upload', 0.58, null);
    const upload = await runTransferPhase({
        phase: 'upload',
        invoke: options.invoke,
        now,
        signal: options.signal,
        durationMs: phaseDurationMs,
        maxBytes: maxPhaseBytes,
        sampleIntervalMs,
        onSample: (sample, bps, phaseProgress) => {
            samples.push(sample);
            liveUploadBps = bps;
            emit('upload', 0.58 + phaseProgress * 0.41, null);
        },
    });
    liveUploadBps = upload.bytesPerSec;

    const result: SpeedTestResult = {
        completedAt: now(),
        idleMedianRttMs,
        jitterMs,
        downloadBytesPerSec: download.bytesPerSec,
        downloadBytes: download.bytes,
        downloadDurationMs: download.durationMs,
        downloadLoadedRttMs: download.loadedRttMs,
        uploadBytesPerSec: upload.bytesPerSec,
        uploadBytes: upload.bytes,
        uploadDurationMs: upload.durationMs,
        uploadLoadedRttMs: upload.loadedRttMs,
        samples: [...samples],
    };
    emit('done', 1, result);
    return result;
}
