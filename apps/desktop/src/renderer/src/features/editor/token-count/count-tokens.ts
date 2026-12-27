/**
 * Dual exact offline file token counting (Claude `v4.8` and OpenAI `o200k_base`) plus zero-copy text metrics. Imported
 * only by the lazy token-count Worker and unit tests, keeping tokenizer tables completely out of the initial Renderer
 * bundle.
 */
import { countTokens } from 'gpt-tokenizer/encoding/o200k_base';

import { countClaudeV48Tokens } from './claude-codec';
import type { FileTokenCounts } from './file-token-metrics';

/**
 * Treat every special token string (such as `<|endoftext|>` or `<|endofprompt|>`) as ordinary text so source files
 * documenting or testing model markers are counted accurately instead of throwing `Disallowed special token found`.
 */
const OPENAI_ORDINARY_TEXT_OPTIONS = {
    allowedSpecial: new Set<string>(),
    disallowedSpecial: new Set<string>(),
};

/**
 * Computes exact offline token counts for raw file text under both Claude (`v4.8`) and OpenAI (`o200k_base`).
 */
export function countAllTokens(text: string): FileTokenCounts {
    if (text.length === 0) return { claude: 0, openai: 0 };
    return {
        claude: countClaudeV48Tokens(text),
        openai: countTokens(text, OPENAI_ORDINARY_TEXT_OPTIONS),
    };
}
