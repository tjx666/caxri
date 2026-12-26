import { randomUUID } from 'node:crypto';
import {
    mkdirSync,
    readdirSync,
    readFileSync,
    renameSync,
    statSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import { HTML_RENDER_ID_PATTERN } from '@caxri/protocol';

const STALE_TEMP_FILE_AGE_MS = 5 * 60_000;

/**
 * Disk-backed immutable snapshot store under `<userDataDir>/html-renders/<renderId>.html`. Every file is written
 * atomically with mode `0600` inside a `0700` directory; render IDs are validated strictly before path construction.
 */
export class HtmlRenderBlobStore {
    readonly directory: string;

    constructor(userDataPath: string) {
        this.directory = join(userDataPath, 'html-renders');
    }

    private filePath(renderId: string): string {
        if (!HTML_RENDER_ID_PATTERN.test(renderId)) {
            throw new Error(`Invalid HTML render id: ${renderId}`);
        }
        return join(this.directory, `${renderId}.html`);
    }

    writeBlob(renderId: string, html: string): void {
        const destination = this.filePath(renderId);
        // oxlint-disable-next-line node/no-sync -- creates Caxri's html-renders directory before the synchronous atomic write.
        mkdirSync(this.directory, { recursive: true, mode: 0o700 });
        const temporary = `${destination}.${randomUUID()}.tmp`;
        // oxlint-disable-next-line node/no-sync -- synchronous atomic write on the publish path (capped at 4 MiB).
        writeFileSync(temporary, html, { encoding: 'utf8', mode: 0o600 });
        try {
            // oxlint-disable-next-line node/no-sync -- atomic rename completes the synchronous blob commit.
            renameSync(temporary, destination);
        } catch (error) {
            try {
                // oxlint-disable-next-line node/no-sync -- best-effort cleanup after a failed atomic rename.
                unlinkSync(temporary);
            } catch {
                // Best-effort temp cleanup.
            }
            throw error;
        }
    }

    readBlob(renderId: string): string | undefined {
        const path = this.filePath(renderId);
        try {
            // eslint-disable-next-line caxri/bounded-external-reads -- Caxri owns and size-caps blobs under <userDataDir>/html-renders/.
            return readFileSync(path, 'utf8'); // oxlint-disable-line node/no-sync -- reads one size-capped blob synchronously beside SQLite lookup.
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
            throw error;
        }
    }

    deleteBlob(renderId: string): void {
        const path = this.filePath(renderId);
        try {
            // oxlint-disable-next-line node/no-sync -- deletes one unreferenced blob synchronously during GC or rollback.
            unlinkSync(path);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
    }

    /**
     * Deletes `.html` files missing from `knownRenderIds` and stale `.tmp` files left behind by interrupted writes.
     */
    gcOrphanFiles(knownRenderIds: ReadonlySet<string>, now = Date.now()): number {
        let entries: string[];
        try {
            // oxlint-disable-next-line node/no-sync -- startup and quota GC enumerates Caxri's html-renders directory.
            entries = readdirSync(this.directory);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
            throw error;
        }
        let removed = 0;
        for (const name of entries) {
            const fullPath = join(this.directory, name);
            if (name.endsWith('.tmp')) {
                try {
                    // oxlint-disable-next-line node/no-sync -- checks stale .tmp age during synchronous GC.
                    if (now - statSync(fullPath).mtimeMs >= STALE_TEMP_FILE_AGE_MS) {
                        // oxlint-disable-next-line node/no-sync -- removes stale .tmp during synchronous GC.
                        unlinkSync(fullPath);
                        removed += 1;
                    }
                } catch {
                    // Concurrent delete or stat failure is safe to skip.
                }
                continue;
            }
            if (!name.endsWith('.html')) continue;
            const renderId = name.slice(0, -5);
            if (!HTML_RENDER_ID_PATTERN.test(renderId) || knownRenderIds.has(renderId)) continue;
            try {
                // oxlint-disable-next-line node/no-sync -- removes orphan .html snapshot during synchronous GC.
                unlinkSync(fullPath);
                removed += 1;
            } catch {
                // Concurrent delete is safe to skip.
            }
        }
        return removed;
    }
}
