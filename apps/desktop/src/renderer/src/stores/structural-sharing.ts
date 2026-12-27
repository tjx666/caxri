/**
 * Structural sharing for Server snapshots.
 *
 * `app.bootstrap` crosses the IPC boundary as freshly structured-cloned JSON, so every refresh hands the Renderer brand
 * new object identities even when nothing changed. Without this merge a single full-convergence refresh would
 * invalidate every `useStore` selector and rerender the whole tree. Merging both full and scoped snapshots against the
 * previous state keeps the identity of every deep-equal branch, so a Terminal title change only rerenders the consumers
 * of that Terminal.
 */

type PlainObject = Record<string, unknown>;

function isPlainObject(value: unknown): value is PlainObject {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Stable identity for an array element, so reordering or inserting does not discard the identity of the elements that
 * stayed the same. Falls back to positional matching when no key field exists.
 */
function elementKey(value: unknown): string | undefined {
    if (!isPlainObject(value)) return undefined;
    for (const field of ['id', 'sessionId', 'taskId', 'path'] as const) {
        const candidate = value[field];
        if (typeof candidate === 'string') return `${field}:${candidate}`;
    }
    return undefined;
}

function buildKeyIndex(previous: readonly unknown[]): Map<string, unknown> {
    const byKey = new Map<string, unknown>();
    for (const value of previous) {
        const key = elementKey(value);
        if (key !== undefined && !byKey.has(key)) byKey.set(key, value);
    }
    return byKey;
}

function hasSamePrimaryId(previous: unknown, next: unknown): boolean {
    return (
        isPlainObject(previous) &&
        isPlainObject(next) &&
        typeof previous.id === 'string' &&
        previous.id === next.id
    );
}

function mergeArray(previous: readonly unknown[], next: readonly unknown[]): unknown[] {
    let byKey: Map<string, unknown> | undefined;
    let merged: unknown[] | undefined;
    for (const [index, value] of next.entries()) {
        const previousAtIndex = previous[index];
        let candidate = previousAtIndex;
        // Fast path: when array order is unchanged, matching `id` at the same index avoids allocating key strings or a
        // lookup map across thousands of Session and Terminal rows.
        if (!hasSamePrimaryId(previousAtIndex, value)) {
            const key = elementKey(value);
            if (key !== undefined && key !== elementKey(previousAtIndex)) {
                byKey ??= buildKeyIndex(previous);
                candidate = byKey.get(key) ?? previousAtIndex;
            }
        }
        const result = mergeStructurally(candidate, value);
        if (merged === undefined) {
            if (index >= previous.length || !Object.is(result, previousAtIndex)) {
                merged = previous.slice(0, index);
                merged.push(result);
            }
        } else {
            merged.push(result);
        }
    }
    if (merged !== undefined) return merged;
    return previous.length === next.length
        ? (previous as unknown[])
        : previous.slice(0, next.length);
}

function copyPrefixObject(previous: PlainObject, next: PlainObject, stopKey: string): PlainObject {
    const copied: PlainObject = {};
    for (const key in next) {
        if (key === stopKey) break;
        if (!Object.hasOwn(next, key)) continue;
        copied[key] = previous[key];
    }
    return copied;
}

function mergeObject(previous: PlainObject, next: PlainObject): PlainObject {
    let previousKeyCount = 0;
    for (const key in previous) if (Object.hasOwn(previous, key)) previousKeyCount += 1;
    let nextKeyCount = 0;
    let merged: PlainObject | undefined;
    for (const key in next) {
        if (!Object.hasOwn(next, key)) continue;
        nextKeyCount += 1;
        const hasPrevious = Object.hasOwn(previous, key);
        const previousValue = previous[key];
        const value = hasPrevious ? mergeStructurally(previousValue, next[key]) : next[key];
        if (merged === undefined) {
            if (!hasPrevious || !Object.is(value, previousValue)) {
                merged = copyPrefixObject(previous, next, key);
                merged[key] = value;
            }
        } else {
            merged[key] = value;
        }
    }
    if (merged !== undefined) return merged;
    if (nextKeyCount === previousKeyCount) return previous;
    const shrunk: PlainObject = {};
    for (const key in next) if (Object.hasOwn(next, key)) shrunk[key] = previous[key];
    return shrunk;
}

/**
 * Returns `previous` when `next` is deeply equal to it, and otherwise a copy of `next` that reuses every deep-equal
 * branch of `previous`.
 */
export function mergeStructurally<T>(previous: unknown, next: T): T {
    if (Object.is(previous, next)) return next;
    if (Array.isArray(previous) && Array.isArray(next)) return mergeArray(previous, next) as T;
    if (isPlainObject(previous) && isPlainObject(next)) return mergeObject(previous, next) as T;
    return next;
}
