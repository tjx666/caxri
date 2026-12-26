import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';

import type { HtmlRenderReadResult, MobileHtmlRenderChunkResult } from '@caxri/protocol';
import { CaxriError, MOBILE_HTML_RENDER_CHUNK_LENGTH } from '@caxri/protocol';

import type { ServerDomainService } from '../../domain-service';

interface CachedHtmlRender {
    metadata: Omit<MobileHtmlRenderChunkResult, 'chunkIndex' | 'chunkCount' | 'data'>;
    base64: string;
    expiresAt: number;
}

const RECENT_HTML_RENDERS_LIMIT = 4;
const RECENT_HTML_RENDER_LIFETIME_MS = 60_000;
const recentHtmlRenders = new Map<string, CachedHtmlRender>();

/**
 * Reads one base64 chunk of an authorized HTML card through Server Core's domain service, keeping a short-lived cache
 * so sequential chunk requests avoid re-reading disk on every frame.
 */
export async function readMobileAgentChatHtmlRenderChunk(
    domainService: ServerDomainService,
    target: { terminalId: string; renderId: string; chunkIndex: number },
    now = Date.now(),
): Promise<MobileHtmlRenderChunkResult | null> {
    for (const [key, entry] of recentHtmlRenders) {
        if (entry.expiresAt <= now) recentHtmlRenders.delete(key);
    }
    const cacheKey = JSON.stringify([target.terminalId, target.renderId]);
    let entry = recentHtmlRenders.get(cacheKey);
    if (!entry) {
        let result: HtmlRenderReadResult;
        try {
            result = await domainService.request('agentChat.readHtmlRender', {
                terminalId: target.terminalId,
                renderId: target.renderId,
            });
        } catch (error) {
            if (error instanceof CaxriError && error.code === 'NOT_FOUND') return null;
            throw error;
        }
        const buffer = Buffer.from(result.html, 'utf8');
        entry = {
            metadata: {
                renderId: result.renderId,
                title: result.title,
                ...(result.height !== undefined && { height: result.height }),
                totalBytes: result.byteSize,
                sha256: createHash('sha256').update(buffer).digest('hex'),
            },
            base64: buffer.toString('base64'),
            expiresAt: now + RECENT_HTML_RENDER_LIFETIME_MS,
        };
        recentHtmlRenders.set(cacheKey, entry);
        while (recentHtmlRenders.size > RECENT_HTML_RENDERS_LIMIT) {
            const oldest = recentHtmlRenders.keys().next().value;
            if (oldest !== undefined) recentHtmlRenders.delete(oldest);
        }
    }
    const chunkCount = Math.max(
        1,
        Math.ceil(entry.base64.length / MOBILE_HTML_RENDER_CHUNK_LENGTH),
    );
    if (target.chunkIndex >= chunkCount) {
        throw new CaxriError('VALIDATION', 'HTML card chunk is out of range');
    }
    const start = target.chunkIndex * MOBILE_HTML_RENDER_CHUNK_LENGTH;
    return {
        ...entry.metadata,
        chunkIndex: target.chunkIndex,
        chunkCount,
        data: entry.base64.slice(start, start + MOBILE_HTML_RENDER_CHUNK_LENGTH),
    };
}
