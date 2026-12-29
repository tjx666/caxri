import { lstat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { AgentProvider } from '@caxri/protocol';
import { rememberBounded } from '@caxri/utils';

import type { UsageTranscriptFiles } from '../scanner';
import type { ModelPriceLookup } from '../summary';
import { analyzeAntigravityConversation } from './antigravity-analyzer';
import { analyzeClaudeConversation } from './claude-analyzer';
import { analyzeCodexConversation } from './codex-analyzer';
import { analyzeGrokConversation } from './grok-analyzer';
import type { ConversationAnalysis } from './types';

const MAX_CACHED_ANALYSES = 48;

interface CachedAnalysis {
    fingerprint: string;
    extraStamp: string;
    analysis: ConversationAnalysis;
}

const analysisCache = new Map<string, CachedAnalysis>();

async function fileStamp(path: string): Promise<string> {
    try {
        const stats = await lstat(path);
        if (!stats.isFile()) return '';
        return `${stats.size}:${Math.trunc(stats.mtimeMs)}`;
    } catch {
        return '';
    }
}

async function extraTranscriptStamp(
    provider: AgentProvider,
    agentSessionId: string,
    files: UsageTranscriptFiles,
    options?: { codexCacheForever?: boolean },
): Promise<string> {
    if (provider === 'codex') return options?.codexCacheForever ? 'forever' : 'ttl';
    if (provider !== 'antigravity') return '';
    const logsRoot = join(
        dirname(dirname(files.main.path)),
        'brain',
        agentSessionId,
        '.system_generated',
        'logs',
    );
    const [full, compact] = await Promise.all([
        fileStamp(join(logsRoot, 'transcript_full.jsonl')),
        fileStamp(join(logsRoot, 'transcript.jsonl')),
    ]);
    return `${full}|${compact}`;
}

/**
 * Analyzes one conversation transcript set for the single-Session Usage page, caching the content-free result in a
 * bounded LRU map keyed by provider, agentSessionId, transcript fingerprint, and (for Antigravity) JSONL log stamps.
 */
export async function analyzeConversation(
    provider: AgentProvider,
    agentSessionId: string,
    files: UsageTranscriptFiles,
    priceOf: ModelPriceLookup,
    options?: { codexCacheForever?: boolean },
): Promise<ConversationAnalysis> {
    const key = `${provider}:${agentSessionId}`;
    const extraStamp = await extraTranscriptStamp(provider, agentSessionId, files, options);
    const cached = analysisCache.get(key);
    if (cached && cached.fingerprint === files.fingerprint && cached.extraStamp === extraStamp) {
        rememberBounded(analysisCache, key, cached, MAX_CACHED_ANALYSES);
        return cached.analysis;
    }

    let analysis: ConversationAnalysis;
    switch (provider) {
        case 'claude': {
            analysis = await analyzeClaudeConversation(files, priceOf);
            break;
        }
        case 'codex': {
            analysis = await analyzeCodexConversation(files, priceOf, options);
            break;
        }
        case 'antigravity': {
            analysis = await analyzeAntigravityConversation(files, agentSessionId, priceOf);
            break;
        }
        case 'grok': {
            analysis = await analyzeGrokConversation(files, priceOf);
            break;
        }
    }

    rememberBounded(
        analysisCache,
        key,
        { fingerprint: files.fingerprint, extraStamp, analysis },
        MAX_CACHED_ANALYSES,
    );
    return analysis;
}
