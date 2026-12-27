/**
 * Unicode 15.1.0 tables for the Claude v4.8 count model, backed by JSON data exported from `coder/ai-tokenizer` commit
 * `6dec619` (`src/claude/unicode.ts`), which mirrors `ctok` 1.3.0 (`sanderland/ctok`, commit
 * `8c43ffd3c7be467622a540f025516e49ef78d8b1`).
 *
 * Keeping the large numeric run arrays in JSON keeps this TypeScript module compact while preserving exact Unicode
 * 15.1.0 parity independent of the host JavaScript engine's Unicode version.
 */
import unicodeData from './claude-unicode-data.json';

/**
 * Stream class, in the low 3 bits of a fact word.
 */
export const CLASS = {
    WORDY: 0,
    HARD: 1,
    DIGIT: 2,
    PUNCT: 3,
    SPACE: 4,
} as const;

/**
 * One bit per `ctok` predicate in a fact word.
 */
export const FLAG = {
    strayMark: 8,
    marksLikePunct: 16,
    digitBorder: 32,
    nd: 64,
    no: 128,
    upper: 256,
    lower: 512,
    unlowerable: 1024,
} as const;

export const FACT_RUNS: readonly number[] = unicodeData.FACT_RUNS;
export const LOWER: readonly number[] = unicodeData.LOWER;
export const ASSIGNED: readonly number[] = unicodeData.ASSIGNED;
export const CCC: readonly number[] = unicodeData.CCC;
