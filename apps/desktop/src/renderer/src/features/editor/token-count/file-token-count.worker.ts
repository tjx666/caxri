/**
 * Runs exact offline Claude (`v4.8`) and OpenAI (`o200k_base`) token counting off the Renderer main thread. Started
 * lazily on the first open editor tab so the tokenizer tables never enter the initial Renderer bundle.
 */
import { countAllTokens } from './count-tokens';
import type { FileTokenCounts } from './file-token-metrics';

export interface FileTokenCountRequest {
    id: number;
    text: string;
}

export type FileTokenCountResponse =
    { id: number; counts: FileTokenCounts } | { id: number; error: string };

addEventListener('message', (event: MessageEvent<FileTokenCountRequest>) => {
    const { id, text } = event.data;
    try {
        postMessage({ id, counts: countAllTokens(text) } satisfies FileTokenCountResponse);
    } catch (error) {
        postMessage({
            id,
            error: error instanceof Error ? error.message : String(error),
        } satisfies FileTokenCountResponse);
    }
});
