const MAX_CACHED_HEIGHTS = 256;
const WIDTH_QUANTUM = 16;
const MIN_QUANTIZED_WIDTH = 160;

const heightCache = new Map<string, number>();

export function quantizeHtmlRenderWidth(width: number): number {
    if (!Number.isFinite(width) || width <= 0) return MIN_QUANTIZED_WIDTH;
    return Math.max(MIN_QUANTIZED_WIDTH, Math.round(width / WIDTH_QUANTUM) * WIDTH_QUANTUM);
}

export function htmlRenderHeightKey(input: {
    environmentId: string;
    renderId: string;
    quantizedWidth: number;
    typographyKey: string;
}): string {
    return `${input.environmentId}\u{0}${input.renderId}\u{0}${input.quantizedWidth}\u{0}${input.typographyKey}`;
}

export function getCachedHtmlRenderHeight(key: string): number | undefined {
    const value = heightCache.get(key);
    if (value === undefined) return undefined;
    heightCache.delete(key);
    heightCache.set(key, value);
    return value;
}

export function setCachedHtmlRenderHeight(key: string, height: number): void {
    if (!Number.isFinite(height) || height <= 0) return;
    heightCache.delete(key);
    heightCache.set(key, height);
    if (heightCache.size > MAX_CACHED_HEIGHTS) {
        const oldest = heightCache.keys().next().value;
        if (oldest !== undefined) heightCache.delete(oldest);
    }
}

export function clearHtmlRenderHeightCacheForTesting(): void {
    heightCache.clear();
}
