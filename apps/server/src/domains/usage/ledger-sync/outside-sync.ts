import { logEventCatalog } from '@caxri/protocol';
import type { StructuredLogger } from '@caxri/system';

import type { AgentEnvironment, DiscoveredTranscript } from '../../agents';
import {
    discoverTranscripts,
    readAntigravityConversationSummary,
    readTranscriptCwd,
} from '../../agents';
import type { CaxriDatabase, ExternalAgentUsageRow } from '../../db';
import type { UsageKeyIndex } from '../key-index';
import { outsideReference } from '../key-index';
import type { UsageRecord } from '../record';
import { describeOutsideTranscripts, SCAN_CONCURRENCY } from '../scan-progress';
import type { ClaudeTranscriptMisses, UsageScanOptions, UsageTranscriptFiles } from '../scanner';
import { compressedFailureCounter, scanUsage, UsageTranscriptLocator } from '../scanner';
import { MAX_SYNC_PASSES } from './session-row-sync';

export type OutsideScanOutcome = 'scanned' | 'unchanged' | 'unavailable' | 'failed';

export interface OutsideSyncDependencies {
    database: CaxriDatabase;
    environment: AgentEnvironment;
    logger: StructuredLogger;
    claudeMisses: ClaudeTranscriptMisses;
    usageKeys: () => UsageKeyIndex;
    indexScan: (reference: string, record: UsageRecord, scannedSince: number) => void;
    now: () => number;
}

/**
 * Brings the cache of transcripts outside the usage ledger up to date, newest file first so recent days are accurate
 * soonest. Every finished file is stored immediately, so a report built mid-scan already includes it.
 */
export class OutsideSync {
    private readonly staleRows = new Set<string>();
    /**
     * Transcripts the running outside-Caxri scan has not reached yet.
     */
    pendingScans = 0;

    constructor(private readonly dependencies: OutsideSyncDependencies) {}

    private async syncTranscript(
        transcript: DiscoveredTranscript,
        files: UsageTranscriptFiles | undefined,
        previous: ExternalAgentUsageRow | undefined,
        onFailure?: UsageScanOptions['onFailure'],
    ): Promise<OutsideScanOutcome> {
        const { database, environment, usageKeys, indexScan, now } = this.dependencies;
        try {
            if (!files) return 'unavailable';
            if (files.fingerprint === previous?.sourceFingerprint) return 'unchanged';
            const reference = outsideReference(transcript);
            const scannedSince = usageKeys().version;
            const record = await scanUsage(transcript.provider, files, {
                isContinuation: transcript.isContinuation,
                isCountedElsewhere: usageKeys().countedElsewhere(reference, files.bornAt),
                ...(onFailure && { onFailure }),
            });
            database.agentSessionUsage.saveExternalScan({
                provider: transcript.provider,
                transcriptId: transcript.transcriptId,
                agentSessionId: transcript.agentSessionId,
                path: transcript.main.path,
                cwd:
                    transcript.cwd ??
                    previous?.cwd ??
                    (transcript.provider === 'antigravity'
                        ? readAntigravityConversationSummary(environment, transcript.agentSessionId)
                              ?.cwd
                        : await readTranscriptCwd(transcript.main)) ??
                    null,
                sourceFingerprint: files.fingerprint,
                scannedAt: now(),
                usageJson: JSON.stringify(record),
            });
            indexScan(reference, record, scannedSince);
            return 'scanned';
        } catch {
            return 'failed';
        }
    }

    markStale(reference: string): void {
        this.staleRows.add(reference);
    }

    async sync(): Promise<void> {
        const startedAt = performance.now();
        const { database, environment, logger, claudeMisses, now } = this.dependencies;
        const hosted = new Set(
            database.agentSessionUsage.list().map((row) => `${row.provider}:${row.agentSessionId}`),
        );
        const listCached = () =>
            new Map(
                database.agentSessionUsage
                    .listExternal()
                    .map((row) => [`${row.provider}:${row.transcriptId}`, row]),
            );
        let cached = listCached();
        const discovered = await discoverTranscripts(environment, { includeCompressed: true });
        const queue = discovered.filter(
            (transcript) => !hosted.has(`${transcript.provider}:${transcript.agentSessionId}`),
        );
        const cachedRow = (transcript: DiscoveredTranscript) =>
            cached.get(`${transcript.provider}:${transcript.transcriptId}`);
        /**
         * Only transcripts that will actually be parsed count as pending. A resync finds nearly every file unchanged in
         * a couple of seconds, and counting those flashed "Reading 8,000 more transcripts" on every refresh. Until the
         * files are described, a transcript without a stored aggregate is the best estimate.
         */
        this.pendingScans = queue.filter((transcript) => !cachedRow(transcript)).length;
        const shouldScan = ({
            transcript,
            files,
        }: {
            transcript: DiscoveredTranscript;
            files?: UsageTranscriptFiles;
        }) => files !== undefined && files.fingerprint !== cachedRow(transcript)?.sourceFingerprint;
        const locator = new UsageTranscriptLocator(environment, claudeMisses, now);
        const outcomes: Record<OutsideScanOutcome, number> = {
            scanned: 0,
            unchanged: 0,
            unavailable: 0,
            failed: 0,
        };
        const { counts: unreadableCompressed, onFailure } = compressedFailureCounter();
        const described = await describeOutsideTranscripts(queue, (provider, main) =>
            locator.describe(provider, main),
        );
        const mtime = (fingerprint: string | undefined) =>
            Number(fingerprint?.split('|', 2)[1]?.split(':', 2)[1] ?? 0);
        const sorted = described.toSorted(
            (a, b) => mtime(b.files?.fingerprint) - mtime(a.files?.fingerprint),
        );
        let work = [...sorted];
        let rescans = 0;
        this.pendingScans = work.filter(shouldScan).length;
        try {
            for (let pass = 0; pass < MAX_SYNC_PASSES && work.length > 0; pass++) {
                this.staleRows.clear();
                const worker = async () => {
                    for (let item = work.shift(); item; item = work.shift()) {
                        const previous = cachedRow(item.transcript);
                        const isPending = shouldScan(item);
                        // eslint-disable-next-line no-await-in-loop -- each worker parses one transcript at a time
                        const outcome = await this.syncTranscript(
                            item.transcript,
                            item.files,
                            previous,
                            onFailure,
                        );
                        outcomes[outcome] += 1;
                        if (isPending) this.pendingScans = Math.max(0, this.pendingScans - 1);
                    }
                };
                // eslint-disable-next-line no-await-in-loop -- the next pass rescans what this one invalidated
                await Promise.all(Array.from({ length: SCAN_CONCURRENCY }, worker));
                cached = listCached();
                work = sorted.filter(({ transcript }) =>
                    this.staleRows.has(outsideReference(transcript)),
                );
                rescans += work.length;
                this.pendingScans = work.filter(shouldScan).length;
            }
        } finally {
            this.pendingScans = 0;
        }
        logger.write(outcomes.failed > 0 ? 'warn' : 'debug', logEventCatalog.usage.externalScan, {
            durationMs: performance.now() - startedAt,
            fields: {
                discovered: discovered.length,
                hosted: discovered.length - queue.length,
                ...outcomes,
                ...unreadableCompressed,
                rescans,
                skippedSearches: locator.skippedSearches,
            },
        });
    }
}
