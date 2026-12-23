import { realpath } from 'node:fs/promises';

/**
 * How long the canonical form of the approved Project roots is reused. Roots only change when a Project is added,
 * removed, or its folder is deleted or recreated; a stale answer can only delay recognizing a recreated folder, and a
 * forced Git refresh skips the reuse.
 */
export const APPROVED_ROOT_REALPATH_TTL_MS = 30_000;

/**
 * Canonicalizes the approved Project roots for the Git summary's containment checks, once per interval instead of once
 * per summary.
 *
 * Production Server Core held ~2,000 registered worktree Projects, about half of them already deleted from disk. Every
 * Git summary called `realpath` on all of them, and each missing folder threw an `ENOENT` error with a captured stack:
 * the sampling heap profiler attributed about 375 MB of short-lived allocation per two minutes to those errors alone,
 * which is what pushed the process's high-water mark to 2 GB and kept its resident size there.
 */
export class ApprovedRootRealpaths {
    private cached?: { key: string; at: number; value: Promise<string[]> };

    constructor(private readonly now: () => number = Date.now) {}

    private async canonicalize(roots: readonly string[]): Promise<string[]> {
        const paths = await Promise.all(
            roots.map(async (path) => {
                try {
                    return await realpath(path);
                } catch {
                    return;
                }
            }),
        );
        return paths.filter((path): path is string => Boolean(path));
    }

    /**
     * The canonical paths of the roots that still exist on disk. Concurrent callers with the same roots share one
     * resolution.
     */
    resolve(roots: readonly string[], options: { force?: boolean } = {}): Promise<string[]> {
        const key = roots.join('\0');
        const current = this.now();
        const { cached } = this;
        // A clock that moved backward counts as expired.
        if (
            !options.force &&
            cached?.key === key &&
            current >= cached.at &&
            current - cached.at < APPROVED_ROOT_REALPATH_TTL_MS
        )
            return cached.value;
        const value = this.canonicalize(roots);
        this.cached = { key, at: current, value };
        return value;
    }
}

const approvedKeyCache = new WeakMap<readonly string[], string>();

/**
 * Reuses the sorted cache key while {@link ApprovedRootRealpaths} returns the same array instance, avoiding sorting and
 * joining thousands of worktree paths on every `git.summary`.
 */
export function approvedRootsKey(approvedRoots: readonly string[]): string {
    const cached = approvedKeyCache.get(approvedRoots);
    if (cached !== undefined) return cached;
    const key = [...approvedRoots]
        .toSorted((left, right) => Number(left > right) - Number(left < right))
        .join('\0');
    approvedKeyCache.set(approvedRoots, key);
    return key;
}
