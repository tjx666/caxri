/**
 * Converts text into the marked codepoint stream that `claude-codec.ts` tiles. Ported from `coder/ai-tokenizer` commit
 * `6dec619` (`src/claude/normalize.ts`), which ports `ctok` 1.3.0 (`sanderland/ctok`, commit
 * `8c43ffd3c7be467622a540f025516e49ef78d8b1`). MIT licensed. Unused `unmark` decoder helpers are omitted.
 *
 * Python indexes strings by codepoint, so every rule here works on codepoint arrays and index ranges. Unicode facts
 * come from `claude-unicode.ts` so no rule depends on the JS engine version.
 */
import { ASSIGNED, CCC, CLASS, FACT_RUNS, FLAG, LOWER } from './claude-unicode';

export const BOW = 0xfd_d0;
export const EOW = 0xfd_d1;
export const SHIFT = 0xfd_d3;
export const CAPS = 0xfd_d4;

/**
 * Literal U+FDD0..U+FDD4 in the text become U+E000..U+E004. `nfc()` strips BMP private use, so the escapes cannot
 * collide with text.
 */
const LITERAL = 0xfd_d0;
const ESCAPE = 0xe0_00;

function escapeLiteral(cp: number): number {
    return cp >= LITERAL && cp <= LITERAL + 4 ? ESCAPE + cp - LITERAL : cp;
}

export function unescapeLiteral(cp: number): number {
    return cp >= ESCAPE && cp <= ESCAPE + 4 ? LITERAL + cp - ESCAPE : cp;
}

export interface StreamRules {
    readonly shouldFoldQuotes: boolean;
    /**
     * Shortest all-caps word that takes CAPS. `null` disables it (`ctok` v4.7 and later).
     */
    readonly allcapsMin: number | null;
    /**
     * Whether the message frame ends in a BOW that absorbs one raw leading space.
     */
    readonly frameBow: boolean;
}

export interface MarkedText {
    readonly stream: number[];
    /**
     * Content-final newlines cut from the stream for the frame tail.
     */
    readonly tailNewlines: number;
}

const FACTS = new Uint16Array(0x1_00_00);
for (let k = 0, cp = 0; k < FACT_RUNS.length; k += 2) {
    const last = FACT_RUNS[k] ?? 0;
    FACTS.fill(FACT_RUNS[k + 1] ?? 0, cp, last + 1);
    cp = last + 1;
}
const LOWER_OF = new Map<number, number>();
for (let k = 0; k < LOWER.length; k += 2) {
    LOWER_OF.set(LOWER[k] ?? 0, LOWER[k + 1] ?? 0);
}

/**
 * `ctok` asks no category question of an astral codepoint: HARD, no flags.
 */
function facts(cp: number): number {
    return cp < 0x1_00_00 ? (FACTS[cp] ?? 0) : CLASS.HARD;
}

// A sixth run class next to the five stream classes (`ctok`'s `_STRAY_MARK`).
const STRAY = 5;
const classOf = (cp: number): number => facts(cp) & 7;
const hasFlag = (cp: number, flag: number): boolean => (facts(cp) & flag) !== 0;
const isSelector = (cp: number): boolean => cp >= 0xfe_00 && cp <= 0xfe_0f;

function lower(cp: number): number {
    if (cp === 0x1_30) throw new Error('ctok never lowers U+0130');
    return LOWER_OF.get(cp) ?? cp;
}

function isAssigned(cp: number): boolean {
    let lo = 0;
    let hi = ASSIGNED.length / 2;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if ((ASSIGNED[mid * 2 + 1] ?? -1) < cp) lo = mid + 1;
        else hi = mid;
    }
    return lo * 2 < ASSIGNED.length && (ASSIGNED[lo * 2] ?? Infinity) <= cp;
}

/**
 * Canonical combining class of a codepoint, 0 for a starter.
 */
function ccc(cp: number): number {
    let lo = 0;
    let hi = CCC.length / 3;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if ((CCC[mid * 3 + 1] ?? -1) < cp) lo = mid + 1;
        else hi = mid;
    }
    return lo * 3 < CCC.length && (CCC[lo * 3] ?? Infinity) <= cp ? (CCC[lo * 3 + 2] ?? 0) : 0;
}

/**
 * The marks of one run, stably sorted by canonical combining class.
 */
function sortMarks(marks: string): string {
    const chars = Array.from(marks);
    const classes = chars.map((ch) => ccc(ch.codePointAt(0) ?? 0));
    const order = chars.map((_, k) => k).toSorted((a, b) => (classes[a] ?? 0) - (classes[b] ?? 0));
    return order.map((k) => chars[k] ?? '').join('');
}

/**
 * Sorts every run of marks by class before the engine's NFC. ICU and JSC order a run by insertion, which is quadratic
 * when out of order. NFC stays identical because it stable-sorts each run by class too, and decomposing a mark never
 * changes its class.
 */
function orderMarks(text: string): string {
    let out = '';
    let copied = 0;
    let runStart = 0;
    let previous = 0;
    let isOrdered = true;
    const firstCcc = CCC[0] ?? Infinity;
    for (let index = 0; index <= text.length;) {
        // A starter past the end closes the last run.
        const cp = index < text.length ? (text.codePointAt(index) ?? 0) : 0;
        const cls = cp < firstCcc ? 0 : ccc(cp);
        if (cls === 0) {
            if (!isOrdered) {
                out += text.slice(copied, runStart) + sortMarks(text.slice(runStart, index));
                copied = index;
                isOrdered = true;
            }
        } else if (previous === 0) {
            runStart = index;
        } else if (cls < previous) {
            isOrdered = false;
        }
        previous = cls;
        index += cp > 0xff_ff ? 2 : 1;
    }
    return copied === 0 ? text : out + text.slice(copied);
}

// eslint-disable-next-line no-control-regex -- matches ASCII boundary for fast non-ASCII guard.
const NON_ASCII = /[^\u{00}-\u{7F}]/u;
const LONE_SURROGATE = /[\u{D800}-\u{DFFF}]/gu;
// eslint-disable-next-line no-control-regex -- mirrors ctok control-character stripping rule.
const STRIP_CONTROL = /[\u{01}-\u{08}\u{0B}-\u{1F}\u{7F}-\u{9F}]/gu;
const STRIP_PRIVATE = /[\u{E000}-\u{F8FF}]/gu;
const FUNNY_SPACE = /[\u{00A0}\u{1680}\u{2000}-\u{200A}\u{2028}\u{2029}\u{202F}\u{205F}]/gu;

/**
 * NFC matching Python's Unicode 15.1 data. Codepoints unassigned in 15.1 split the text into runs that the engine may
 * normalize independently.
 */
function pinnedNfc(text: string): string {
    if (!NON_ASCII.test(text)) return text;
    let current = orderMarks(text);
    let out = '';
    let from = 0;
    for (let index = 0; index < current.length;) {
        const cp = current.codePointAt(index) ?? 0;
        const width = cp > 0xff_ff ? 2 : 1;
        if (cp >= 0x80 && !isAssigned(cp)) {
            out +=
                current.slice(from, index).normalize('NFC') + current.slice(index, index + width);
            from = index + width;
        }
        index += width;
    }
    current = out + current.slice(from).normalize('NFC');
    return current;
}

/**
 * `ctok` `nfc()`: measured text normalization in `ctok`'s exact order.
 */
function nfc(text: string, shouldFoldQuotes: boolean): string {
    let normalized = pinnedNfc(text.replaceAll(LONE_SURROGATE, '\u{FFFD}'));
    normalized = normalized.replaceAll(STRIP_CONTROL, '').replaceAll('\0', ' ');
    normalized = normalized.replaceAll('\u{E4D}\u{E32}', '\u{E33}');
    normalized = normalized.replaceAll(STRIP_PRIVATE, '');
    if (shouldFoldQuotes) {
        normalized = normalized
            .replaceAll(/[\u{2018}\u{2019}]/gu, "'")
            .replaceAll(/[\u{201C}\u{201D}]/gu, '"');
    }
    return normalized.replaceAll(FUNNY_SPACE, ' ');
}

interface Run {
    readonly kind: number;
    readonly start: number;
    readonly end: number;
}

function hardKind(cp: number): number {
    if (hasFlag(cp, FLAG.marksLikePunct)) return 0;
    if (hasFlag(cp, FLAG.digitBorder)) return 1;
    return 2;
}

function splitHardRun(s: Uint32Array, run: Run, out: Run[]): void {
    let from = run.start;
    let hk = hardKind(s[from] ?? 0);
    for (let k = from + 1; k < run.end; k += 1) {
        const cp = s[k] ?? 0;
        if (isSelector(cp) || hardKind(cp) === hk) continue;
        out.push({ kind: CLASS.HARD, start: from, end: k });
        from = k;
        hk = hardKind(cp);
    }
    out.push({ kind: CLASS.HARD, start: from, end: run.end });
}

/**
 * `ctok` `_runs()`: class runs, stray-mark runs, then HARD runs split by kind.
 */
function splitRuns(s: Uint32Array): Run[] {
    if (s.length === 0) return [];
    const runs: Run[] = [];
    let start = 0;
    const initial = s[0];
    let kind = hasFlag(initial, FLAG.strayMark) ? STRAY : classOf(initial);
    for (let k = 1; k < s.length; k += 1) {
        const cp = s[k] ?? 0;
        const c = classOf(cp);
        const isStray = hasFlag(cp, FLAG.strayMark);
        if (c === kind || (kind === STRAY && isStray)) continue;
        runs.push({ kind, start, end: k });
        start = k;
        kind = isStray && kind !== CLASS.WORDY ? STRAY : c;
    }
    runs.push({ kind, start, end: s.length });

    const split: Run[] = [];
    for (const run of runs) {
        if (run.kind !== CLASS.HARD || run.end - run.start === 1) {
            split.push(run);
        } else {
            splitHardRun(s, run, split);
        }
    }
    return split;
}

const CONTRACTION_SUFFIXES = ['s', 't', 'd', 'm', 'll', 're', 've'].map((x) =>
    Array.from(x, (c) => c.codePointAt(0) ?? 0),
);
const APOSTROPHE = 0x27;
const SPACE_CP = 0x20;
const NEWLINE = 0x0a;

/**
 * The marked stream of one text for one family (`ctok` `tile()` head plus `stream()`).
 */
export function markText(text: string, rules: StreamRules): MarkedText {
    const norm = nfc(text, rules.shouldFoldQuotes);
    const all = new Uint32Array(norm.length);
    let n = 0;
    for (const ch of norm) {
        all[n] = escapeLiteral(ch.codePointAt(0) ?? 0);
        n += 1;
    }
    let end = n;
    while (end > 0 && all[end - 1] === NEWLINE) end -= 1;
    const tailNewlines = n - end;
    let start = 0;
    if (
        rules.frameBow &&
        text.startsWith(' ') &&
        end > 0 &&
        all[0] === SPACE_CP &&
        !(end > 1 && all[1] === SPACE_CP)
    ) {
        start = 1;
    }
    return { stream: markRuns(all.subarray(start, end), rules), tailNewlines };
}

/**
 * `ctok` `mark_case()`: the case marker a whole word takes (`0` for none).
 */
function markCase(
    s: Uint32Array,
    r: Run,
    allcapsMin: number | null,
): 0 | typeof CAPS | typeof SHIFT {
    let isDotted = false;
    for (let k = r.start; k < r.end; k += 1) {
        if (s[k] === 0x1e_9e) return 0;
        if (s[k] === 0x1_30) isDotted = true;
    }
    const head = s[r.start] ?? 0;
    const hasUpperAfterHead = (shouldSkipDotted: boolean): boolean => {
        for (let k = r.start + 1; k < r.end; k += 1) {
            const cp = s[k] ?? 0;
            if (shouldSkipDotted && cp === 0x1_30) continue;
            if (hasFlag(cp, FLAG.upper)) return true;
        }
        return false;
    };
    if (isDotted) {
        return head !== 0x1_30 && hasFlag(head, FLAG.upper) && !hasUpperAfterHead(true) ? SHIFT : 0;
    }
    if (allcapsMin !== null && r.end - r.start >= allcapsMin) {
        let isCased = false;
        let isAllUpper = true;
        let isUnlowerable = false;
        for (let k = r.start; k < r.end; k += 1) {
            const f = facts(s[k] ?? 0);
            if ((f & (FLAG.upper | FLAG.lower)) !== 0) isCased = true;
            if ((f & FLAG.lower) !== 0 && (f & FLAG.upper) === 0) isAllUpper = false;
            if ((f & FLAG.unlowerable) !== 0) isUnlowerable = true;
        }
        if (isCased && isAllUpper && !isUnlowerable) return CAPS;
    }
    if (lower(head) === head) return 0;
    return hasFlag(head, FLAG.upper) && !hasUpperAfterHead(false) ? SHIFT : 0;
}

/**
 * The lowered body of a word that `markCase()` marked. U+0130 stays literal.
 */
function writeLowered(s: Uint32Array, r: Run, mark: number, out: number[]): void {
    for (let k = r.start; k < r.end; k += 1) {
        const cp = s[k] ?? 0;
        if (cp === 0x1_30) {
            out.push(cp);
            continue;
        }
        const low = lower(cp);
        // The CAPS body lowers final sigma like any other sigma.
        out.push(mark === CAPS && low === 0x3_c2 ? 0x3_c3 : low);
    }
}

/**
 * `ctok` `SEAM_RE`: `(.)EOW (SHIFT|CAPS)*BOW` loses its space. `.` is any codepoint but newline. Compacts in place left
 * to right like `re.sub`.
 */
function seam(s: number[]): number[] {
    let w = 0;
    for (let p = 0; p < s.length;) {
        if (p + 2 < s.length && s[p] !== NEWLINE && s[p + 1] === EOW && s[p + 2] === SPACE_CP) {
            let q = p + 3;
            while (q < s.length && (s[q] === SHIFT || s[q] === CAPS)) q += 1;
            if (q < s.length && s[q] === BOW) {
                s[w] = s[p] ?? 0;
                w += 1;
                s[w] = EOW;
                w += 1;
                for (let k = p + 3; k <= q; k += 1) {
                    s[w] = s[k] ?? 0;
                    w += 1;
                }
                p = q + 1;
                continue;
            }
        }
        s[w] = s[p] ?? 0;
        w += 1;
        p += 1;
    }
    s.length = w;
    return s;
}

/**
 * `ctok` `stream_norm()` after its head rules: runs to markers, then the seam.
 */
function markRuns(s: Uint32Array, rules: StreamRules): number[] {
    const runs = splitRuns(s);
    if (runs.length === 0) return rules.frameBow ? [BOW] : [];
    const out: number[] = [];
    const body = (r: Run): void => {
        for (let k = r.start; k < r.end; k += 1) out.push(s[k] ?? 0);
    };
    const first = (r: Run): number => s[r.start] ?? 0;
    const last = (r: Run): number => s[r.end - 1] ?? 0;
    const isApostrophe = (r: Run): boolean => r.end - r.start === 1 && first(r) === APOSTROPHE;

    const hasHardBow = (r: Run): boolean =>
        isSelector(first(r)) || hasFlag(first(r), FLAG.marksLikePunct);
    const hasHardEow = (r: Run): boolean =>
        isSelector(last(r)) || hasFlag(last(r), FLAG.marksLikePunct);
    /**
     * Astral digits never take border markers, so reading them as non-digits leaves the stream unchanged.
     */
    const isDigitRun = (r: Run): boolean => {
        const cat = facts(first(r)) & (FLAG.nd | FLAG.no);
        if (cat === 0) return false;
        for (let k = r.start + 1; k < r.end; k += 1) {
            if ((facts(s[k] ?? 0) & (FLAG.nd | FLAG.no)) !== cat) return false;
        }
        return true;
    };
    const hasDigitBow = (r: Run): boolean => isDigitRun(r) && hasFlag(first(r), FLAG.digitBorder);
    const hasDigitEow = (r: Run): boolean => isDigitRun(r) && hasFlag(last(r), FLAG.digitBorder);
    const hasRightBorder = (r: Run): boolean =>
        r.kind === CLASS.PUNCT ||
        hasHardEow(r) ||
        ((r.kind === CLASS.DIGIT || r.kind === CLASS.HARD) && isDigitRun(r) && hasDigitEow(r));
    const isWordOpening = (index: number): boolean => {
        if (index + 1 >= runs.length) return false;
        const current = runs[index];
        const next = runs[index + 1];
        return isApostrophe(current) && (next.kind === CLASS.WORDY || next.kind === STRAY);
    };
    const isContractionSeam = (index: number): boolean => {
        if (index === 0) return false;
        const r = runs[index];
        const suffix = CONTRACTION_SUFFIXES.some(
            (x) => x.length === r.end - r.start && x.every((cp, k) => s[r.start + k] === cp),
        );
        if (!suffix) return false;
        const previous = runs[index - 1];
        if (previous.kind !== CLASS.PUNCT || !isApostrophe(previous)) return false;
        if (index < 2) return true;
        const before = runs[index - 2];
        return !hasRightBorder(before);
    };
    const isBorderingSpace = (index: number, side: -1 | 1): boolean => {
        const index_ = index + side;
        if (index_ < 0) return rules.frameBow;
        if (index_ >= runs.length) return false;
        const r = runs[index_];
        if (r.kind !== CLASS.SPACE) return false;
        if (side < 0) return last(r) === SPACE_CP;
        return first(r) === SPACE_CP && !(r.end - r.start > 1 && s[r.start + 1] === SPACE_CP);
    };

    const head = runs[0];
    const isHeadQuote = isWordOpening(0);
    const hasOwnBow =
        !isHeadQuote &&
        (head.kind === CLASS.WORDY ||
            head.kind === CLASS.PUNCT ||
            head.kind === STRAY ||
            hasHardBow(head) ||
            ((head.kind === CLASS.DIGIT || head.kind === CLASS.HARD) && hasDigitBow(head)) ||
            (head.kind === CLASS.SPACE && first(head) === SPACE_CP));
    if (!hasOwnBow && rules.frameBow) out.push(isHeadQuote ? SPACE_CP : BOW);

    for (let index = 0; index < runs.length; index += 1) {
        const r = runs[index];
        if (r.kind === CLASS.WORDY) {
            const isFused = index > 0 && runs[index - 1]?.kind === STRAY;
            const mark = isFused ? 0 : markCase(s, r, rules.allcapsMin);
            if (mark !== 0) out.push(mark);
            if (!isFused && !isContractionSeam(index)) out.push(BOW);
            if (mark === 0) body(r);
            else writeLowered(s, r, mark, out);
            out.push(EOW);
        } else if (r.kind === STRAY) {
            out.push(BOW);
            body(r);
            if (runs[index + 1]?.kind !== CLASS.WORDY) out.push(EOW);
        } else if (r.kind === CLASS.PUNCT || hasHardBow(r) || hasHardEow(r)) {
            const isPunct = r.kind === CLASS.PUNCT;
            if (
                isBorderingSpace(index, -1) &&
                !isWordOpening(index) &&
                (isPunct || hasHardBow(r))
            ) {
                out.push(BOW);
            }
            body(r);
            if (isBorderingSpace(index, 1) && (isPunct || hasHardEow(r))) out.push(EOW);
        } else if ((r.kind === CLASS.DIGIT || r.kind === CLASS.HARD) && isDigitRun(r)) {
            if (hasDigitBow(r) && isBorderingSpace(index, -1)) out.push(BOW);
            body(r);
            if (hasDigitEow(r) && isBorderingSpace(index, 1)) out.push(EOW);
        } else {
            body(r);
        }
    }
    return seam(out);
}
