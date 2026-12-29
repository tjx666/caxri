/**
 * Shared client-side search and snippet highlighting for a Conversation's loaded user messages (Desktop's message rail
 * and Mobile's Messages sheet). Queries split on whitespace into case-insensitive AND terms so users can locate a
 * message by remembering a few non-contiguous words, even when those words sit past the one-line preview cutoff.
 */

export interface UserMessageSearchSnippet {
    text: string;
    /**
     * Disjoint, sorted `[start, end)` highlight spans inside `text`, matching `snippetSegments`'s contract.
     */
    highlights: Array<[number, number]>;
}

export interface UserMessageSearchMatch<Mark> {
    mark: Mark;
    snippet: UserMessageSearchSnippet;
}

/**
 * Longest body text retained on a mark for client-side search. Keeps even multi-screen prompts searchable while
 * bounding memory and scan cost when a user pastes a huge log file.
 */
export const MAX_USER_MESSAGE_SEARCH_TEXT_LENGTH = 32_768;

const DEFAULT_SNIPPET_LENGTH = 120;

const REGEXP_SPECIAL_CHARACTERS = /[.*+?^${}()|[\]\\]/gu;

function escapeRegExp(value: string): string {
    return value.replaceAll(REGEXP_SPECIAL_CHARACTERS, String.raw`\$&`);
}

/**
 * Collapses whitespace in user message text to single spaces and caps its length for in-memory search.
 */
export function normalizeUserMessageSearchText(text: string): string {
    const bounded =
        text.length > MAX_USER_MESSAGE_SEARCH_TEXT_LENGTH
            ? text.slice(0, MAX_USER_MESSAGE_SEARCH_TEXT_LENGTH)
            : text;
    return bounded.replaceAll(/\s+/gu, ' ').trim();
}

/**
 * Splits a search query into unique, non-empty, case-insensitive terms. Empty or whitespace-only queries produce `[]`.
 */
export function tokenizeUserMessageQuery(query: string): string[] {
    const collapsed = query.replaceAll(/\s+/gu, ' ').trim();
    if (!collapsed) return [];
    const seen = new Set<string>();
    const tokens: string[] = [];
    for (const part of collapsed.split(' ')) {
        const key = part.toLowerCase();
        if (!part || seen.has(key)) continue;
        seen.add(key);
        tokens.push(part);
    }
    return tokens;
}

function isLowSurrogate(codePoint: number): boolean {
    return codePoint >= 0xdc_00 && codePoint <= 0xdf_ff;
}

/**
 * Keeps a UTF-16 slice boundary from splitting a surrogate pair (such as an emoji). If `text[index]` is a low
 * surrogate, `index` sits in the middle of a pair, so a start boundary advances past it and an end boundary steps
 * back.
 */
function adjustSliceStart(text: string, index: number): number {
    if (index > 0 && index < text.length && isLowSurrogate(text.codePointAt(index) ?? 0))
        return index + 1;
    return index;
}

function adjustSliceEnd(text: string, index: number): number {
    if (index > 0 && index < text.length && isLowSurrogate(text.codePointAt(index) ?? 0))
        return index - 1;
    return index;
}

/**
 * Snaps a mid-message window start forward to the next word boundary when one sits shortly before the match, so Latin
 * words are not clipped in half at the leading ellipsis.
 */
function snapWindowStart(text: string, rawStart: number, matchStart: number): number {
    if (rawStart <= 0) return 0;
    const spaceAfter = text.indexOf(' ', rawStart);
    if (spaceAfter !== -1 && spaceAfter + 1 <= matchStart && spaceAfter - rawStart <= 12)
        return adjustSliceStart(text, spaceAfter + 1);
    return adjustSliceStart(text, rawStart);
}

function mergeHighlightRanges(ranges: Array<[number, number]>): Array<[number, number]> {
    if (ranges.length <= 1) return ranges;
    ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const merged: Array<[number, number]> = [ranges[0]];
    for (let index = 1; index < ranges.length; index += 1) {
        const [start, end] = ranges[index];
        const previous = merged.at(-1)!;
        if (start <= previous[1]) previous[1] = Math.max(previous[1], end);
        else merged.push([start, end]);
    }
    return merged;
}

function buildTokenMatchers(tokens: readonly string[]): {
    single: RegExp[];
    global: RegExp[];
} {
    const escaped = tokens.map((token) => escapeRegExp(token));
    return {
        single: escaped.map((pattern) => new RegExp(pattern, 'iu')),
        global: escaped.map((pattern) => new RegExp(pattern, 'giu')),
    };
}

function collectMatcherRanges(
    slice: string,
    matcher: RegExp,
    offset: number,
    ranges: Array<[number, number]>,
): void {
    matcher.lastIndex = 0;
    let hit = matcher.exec(slice);
    while (hit && hit[0].length > 0) {
        ranges.push([hit.index + offset, hit.index + hit[0].length + offset]);
        hit = matcher.exec(slice);
    }
}

function matchWithCompiled(
    source: string,
    matchers: { single: readonly RegExp[]; global: readonly RegExp[] },
    maxLength: number,
): UserMessageSearchSnippet | null {
    const collapsed = normalizeUserMessageSearchText(source);
    if (!collapsed) return null;

    let earliestStart = Infinity;
    let earliestEnd = 0;
    for (const matcher of matchers.single) {
        const hit = matcher.exec(collapsed);
        if (!hit) return null;
        if (hit.index < earliestStart) {
            earliestStart = hit.index;
            earliestEnd = hit.index + hit[0].length;
        }
    }

    const limit = Math.max(8, maxLength);
    let windowStart = 0;
    let windowEnd = collapsed.length;
    let hasLeadingEllipsis = false;
    let hasTrailingEllipsis = false;

    if (collapsed.length > limit) {
        if (earliestEnd <= limit - 1) {
            windowStart = 0;
            windowEnd = adjustSliceEnd(collapsed, limit - 1);
            hasTrailingEllipsis = true;
        } else {
            const leadContext = Math.min(24, Math.floor(limit / 4));
            windowStart = snapWindowStart(
                collapsed,
                Math.max(0, earliestStart - leadContext),
                earliestStart,
            );
            hasLeadingEllipsis = windowStart > 0;
            const prefixCost = hasLeadingEllipsis ? 1 : 0;
            const remaining = collapsed.length - windowStart;
            if (remaining > limit - prefixCost) {
                windowEnd = adjustSliceEnd(collapsed, windowStart + limit - prefixCost - 1);
                hasTrailingEllipsis = true;
            } else {
                windowEnd = collapsed.length;
            }
        }
    }

    const slice = collapsed.slice(windowStart, windowEnd);
    const offset = hasLeadingEllipsis ? 1 : 0;
    const rawRanges: Array<[number, number]> = [];
    for (const matcher of matchers.global) collectMatcherRanges(slice, matcher, offset, rawRanges);

    const text = `${hasLeadingEllipsis ? '…' : ''}${slice}${hasTrailingEllipsis ? '…' : ''}`;
    return { text, highlights: mergeHighlightRanges(rawRanges) };
}

/**
 * Tests `text` against `query` and returns a single-line snippet with highlight ranges when every query term matches,
 * or `null` otherwise. An empty query returns the trimmed preview without highlights.
 */
export function userMessageSearchSnippet(
    text: string,
    query: string,
    maxLength: number = DEFAULT_SNIPPET_LENGTH,
): UserMessageSearchSnippet | null {
    const tokens = tokenizeUserMessageQuery(query);
    if (tokens.length === 0) {
        const collapsed = normalizeUserMessageSearchText(text);
        const truncated =
            collapsed.length <= maxLength
                ? collapsed
                : `${collapsed.slice(0, adjustSliceEnd(collapsed, Math.max(1, maxLength - 1)))}…`;
        return { text: truncated, highlights: [] };
    }
    return matchWithCompiled(text, buildTokenMatchers(tokens), maxLength);
}

function nonEmptyText(value: string | undefined): string | undefined {
    return value && value.length > 0 ? value : undefined;
}

/**
 * Filters a list of user message marks by `query`, returning each match alongside its ready-to-highlight snippet.
 * Compiles query matchers once across the whole list.
 */
export function filterUserMessageMarks<Mark extends { preview: string; searchText?: string }>(
    marks: readonly Mark[],
    query: string,
    options: { fallbackLabel?: string; maxLength?: number } = {},
): Array<UserMessageSearchMatch<Mark>> {
    const fallback = options.fallbackLabel ?? '';
    const tokens = tokenizeUserMessageQuery(query);
    if (tokens.length === 0) {
        return marks.map((mark) => ({
            mark,
            snippet: { text: nonEmptyText(mark.preview) ?? fallback, highlights: [] },
        }));
    }
    const maxLength = options.maxLength ?? DEFAULT_SNIPPET_LENGTH;
    const matchers = buildTokenMatchers(tokens);
    const matches: Array<UserMessageSearchMatch<Mark>> = [];
    for (const mark of marks) {
        const candidate = nonEmptyText(mark.searchText) ?? nonEmptyText(mark.preview) ?? fallback;
        const snippet = matchWithCompiled(candidate, matchers, maxLength);
        if (snippet) matches.push({ mark, snippet });
    }
    return matches;
}
