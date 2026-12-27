/**
 * Lightweight token-count types, size guard, and zero-copy text metrics shared by the Renderer and the lazy token-count
 * Worker. Kept separate from `count-tokens.ts` so tokenizer tables never enter the initial Renderer entry bundle.
 */

/**
 * Matches `vscode-neo-file-utils`: buffers beyond 10M UTF-16 code units are skipped rather than spending unbounded
 * memory and Worker time on a single file.
 */
export const MAX_TOKEN_COUNT_CHARS = 10_000_000;

export type FileTokenEncoding = 'claude' | 'openai';

export interface FileTokenCounts {
    claude: number;
    openai: number;
}

export interface FileTextMetrics {
    characters: number;
    lines: number;
    utf8Bytes: number;
}

/**
 * Counts UTF-16 characters, line count (treating `\r\n`, `\r`, and `\n` identically to Monaco), and exact UTF-8 byte
 * length without allocating a split array or encoded `Uint8Array`.
 */
export function measureTextMetrics(text: string): FileTextMetrics {
    const characters = text.length;
    if (characters === 0) return { characters: 0, lines: 1, utf8Bytes: 0 };
    let lines = 1;
    let utf8Bytes = 0;
    for (let index = 0; index < characters; index += 1) {
        const codePoint = text.codePointAt(index) ?? 0;
        if (codePoint === 0x0a) {
            lines += 1;
            utf8Bytes += 1;
        } else if (codePoint === 0x0d) {
            lines += 1;
            utf8Bytes += 1;
            if (index + 1 < characters && text.codePointAt(index + 1) === 0x0a) {
                index += 1;
                utf8Bytes += 1;
            }
        } else if (codePoint < 0x80) {
            utf8Bytes += 1;
        } else if (codePoint < 0x8_00) {
            utf8Bytes += 2;
        } else if (codePoint > 0xff_ff) {
            index += 1;
            utf8Bytes += 4;
        } else {
            // BMP codepoint or lone surrogate encoded as U+FFFD (3 bytes in UTF-8).
            utf8Bytes += 3;
        }
    }
    return { characters, lines, utf8Bytes };
}
