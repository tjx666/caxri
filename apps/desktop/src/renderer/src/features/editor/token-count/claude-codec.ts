/**
 * Offline Claude `v4.8` / `v5` token counter using `ctok` 1.3.0's `vocab_v4_7` vocabulary and min-cost tiling. Ported
 * from `coder/ai-tokenizer` commit `6dec619` (`src/claude/codec.ts`) and `sanderland/ctok` commit
 * `8c43ffd3c7be467622a540f025516e49ef78d8b1`.
 *
 * Only the count path is kept: token IDs and decoder output are never needed by the editor status bar, so the DP omits
 * backpointers and output arrays.
 */
import type { StreamRules } from './claude-normalize';
import { BOW, CAPS, EOW, markText, SHIFT, unescapeLiteral } from './claude-normalize';
import vocabData from './claude-v4-7-vocab.json';

/**
 * Reverse trie over codepoints. `hasPiece` marks whether a vocabulary piece ends at this node.
 */
interface TrieNode {
    next: Map<number, TrieNode> | null;
    hasPiece: boolean;
}

interface Model {
    readonly root: ReadonlyMap<number, TrieNode>;
    readonly prefixes: ReadonlySet<string>;
    readonly maxPrefixBytes: number;
}

const NEWLINE = 0x0a;

/**
 * `claude_v4_8` rules: covers Opus 4.8, Sonnet 5, and Fable 5, and keeps raw trailing whitespace and newlines intact
 * for file-content counting (unlike chat message framing).
 */
const CLAUDE_V4_8_RULES: StreamRules & { readonly tailNewlines: number } = {
    shouldFoldQuotes: false,
    allcapsMin: null,
    frameBow: false,
    tailNewlines: 0,
};

function assertModel(isValid: boolean, message: string): asserts isValid {
    if (!isValid) throw new Error(`claude codec: ${message}`);
}

function buildModel(): Model {
    const root: TrieNode = { next: new Map(), hasPiece: false };
    for (const piece of vocabData.pieces) {
        const cps = Array.from(piece, (c) => c.codePointAt(0) ?? 0);
        let node = root;
        for (let k = cps.length - 1; k >= 0; k -= 1) {
            const cp = cps[k] ?? 0;
            node.next ??= new Map();
            let child = node.next.get(cp);
            if (!child) {
                child = { next: null, hasPiece: false };
                node.next.set(cp, child);
            }
            node = child;
        }
        assertModel(!node.hasPiece, `duplicate piece ${JSON.stringify(piece)}`);
        node.hasPiece = true;
    }
    const rootMap = root.next ?? new Map<number, TrieNode>();
    for (const cp of [BOW, EOW, SHIFT, NEWLINE]) {
        assertModel(rootMap.get(cp)?.hasPiece === true, `U+${cp.toString(16)} is not a piece`);
    }

    const prefixes = new Set<string>();
    let maxPrefixBytes = 1;
    for (const hex of vocabData.bytePrefixes) {
        assertModel(
            hex.length >= 4 && hex.length % 2 === 0 && !prefixes.has(hex),
            `bad prefix ${hex}`,
        );
        prefixes.add(hex);
        maxPrefixBytes = Math.max(maxPrefixBytes, hex.length / 2);
    }
    return { root: rootMap, prefixes, maxPrefixBytes };
}

function utf8Bytes(cp: number): number[] {
    if (cp < 0x80) return [cp];
    if (cp < 0x8_00) return [0xc0 | (cp >> 6), 0x80 | (cp & 0x3f)];
    if (cp < 0x1_00_00) {
        return [0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f)];
    }
    return [
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
    ];
}

/**
 * `ctok` `ByteFloor.chunks()` cost: minimum UTF-8 byte-prefix token count for one uncovered codepoint.
 */
function byteFloorCost(model: Model, cp: number): number {
    assertModel(cp !== BOW && cp !== EOW && cp !== SHIFT && cp !== CAPS, 'marker without a piece');
    const bytes = utf8Bytes(unescapeLiteral(cp));
    const n = bytes.length;
    const best = [0, Infinity, Infinity, Infinity, Infinity];
    const hexOf = (start: number, end: number): string => {
        let hex = '';
        for (let k = start; k < end; k += 1) {
            hex += (bytes[k] ?? 0).toString(16).padStart(2, '0');
        }
        return hex;
    };
    for (let index = 1; index <= n; index += 1) {
        let currentBest = best[index] ?? Infinity;
        for (let index_ = Math.max(0, index - model.maxPrefixBytes); index_ < index; index_ += 1) {
            const candidate = (best[index_] ?? Infinity) + 1;
            if (
                candidate < currentBest &&
                (index - index_ === 1 || model.prefixes.has(hexOf(index_, index)))
            ) {
                currentBest = candidate;
            }
        }
        best[index] = currentBest;
    }
    return best[n] ?? n;
}

/**
 * `ctok` `min_vocab_tile()`: minimum number of vocabulary and byte-floor tokens covering `stream`.
 */
function minTileCost(model: Model, stream: readonly number[]): number {
    const n = stream.length;
    if (n === 0) return 0;
    const best = new Int32Array(n + 1);
    const floorCosts = new Map<number, number>();
    const floorCost = (cp: number): number => {
        let cost = floorCosts.get(cp);
        if (cost === undefined) {
            cost = byteFloorCost(model, cp);
            floorCosts.set(cp, cost);
        }
        return cost;
    };
    const { root } = model;
    for (let end = 1; end <= n; end += 1) {
        const lastCp = stream[end - 1] ?? 0;
        let node = root.get(lastCp);
        let currentBest = (best[end - 1] ?? 0) + (node?.hasPiece === true ? 1 : floorCost(lastCp));
        for (let start = end - 2; node !== undefined && start >= 0; start -= 1) {
            node = node.next?.get(stream[start] ?? 0);
            if (node?.hasPiece === true) {
                const candidate = (best[start] ?? 0) + 1;
                if (candidate < currentBest) currentBest = candidate;
            }
        }
        best[end] = currentBest;
    }
    return best[n] ?? 0;
}

const modelCache: { current?: Model } = {};

function getModel(): Model {
    modelCache.current ??= buildModel();
    return modelCache.current;
}

/**
 * Exact offline Claude `v4.8` token count for raw text, excluding message framing.
 */
export function countClaudeV48Tokens(text: string): number {
    if (text === '') return 0;
    const model = getModel();
    const { stream, tailNewlines } = markText(text, CLAUDE_V4_8_RULES);
    let total = minTileCost(model, stream);
    if (tailNewlines > 0) {
        // `ctok` `frame_tail()`: the message frame pays for the last token of the trailing newline run.
        const run = Array.from(
            { length: tailNewlines + CLAUDE_V4_8_RULES.tailNewlines },
            () => NEWLINE,
        );
        total += Math.max(0, minTileCost(model, run) - 1);
    }
    return total;
}
