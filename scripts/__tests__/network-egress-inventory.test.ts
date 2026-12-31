import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
    isNetworkEgressTestPath,
    NETWORK_EGRESS_SCANNED_ROOTS,
    NETWORK_EGRESS_SECURITY_DOC,
} from '../network-egress-inventory-scope';

/**
 * Keeps the outbound-network inventory in `security.md` from drifting silently. Every scanned root (CLI, Desktop Main,
 * Mobile, Relay, Server Core, Extensions, Client, mobile-transport, and system) may only open a network request from a
 * file listed below, and each listed file names the `security.md` entries (bold list-item titles under "Main outbound
 * requests", "Server outbound requests", or "Mobile and Client outbound requests") that document it. Adding a request
 * therefore fails here until the author adds the document entry and this mapping; the second test fails when an entry
 * is renamed or deleted without updating the mapping.
 *
 * Known limit: the scan matches literal call sites only. A request made through an injected `fetch` parameter that
 * defaults to the global (for example the Model price list in `usage/pricing/model-pricing.ts`) is reviewed by hand,
 * not detected.
 */
const REPOSITORY_ROOT = join(import.meta.dirname, '..', '..');

const REQUEST_CALL =
    /(?<![\w.$])fetch\(|\bnet\.(?:fetch|request)\(|\bhttps?\.request\(|\bnew WebSocket\(|\bFile\.downloadFileAsync\(/;

/**
 * Source file to the `security.md` entry names that account for its network requests.
 */
const ALLOWED_REQUEST_SITES: Record<string, string[]> = {
    'apps/desktop/src/main/environment-monitor/mihomo-controller.ts': ['Mihomo Controller'],
    'apps/desktop/src/main/link-favicons.ts': ['Link favicons'],
    'apps/desktop/src/main/link-previews.ts': ['Link previews'],
    'apps/desktop/src/main/main-methods.ts': [
        'Agent provider status',
        'Codex global reset forecast',
    ],
    'apps/desktop/src/main/net-request-fetch.ts': [
        'Link favicons',
        'Link previews',
        'Update check and download',
    ],
    'apps/desktop/src/main/notifications/desktop-notifications.ts': ['Environment public exit'],
    'apps/desktop/src/main/public-https-fetch.ts': ['Link favicons', 'Link previews'],
    'apps/desktop/src/main/updates/desktop-update-service.ts': ['Update check and download'],
    'apps/desktop/src/main/updates/updates.ts': ['Update check and download'],
    'apps/mobile/src/features/connection/expo-mobile-gateway-runtime.ts': [
        'Mobile gateway WebSocket',
    ],
    'apps/mobile/src/features/update/mobile-update-native.ts': ['Mobile Android update download'],
    'apps/server/src/core/mobile/agent-usage-requests.ts': ['Agent provider status for mobile'],
    'apps/server/src/core/mobile/relay/host-connector.ts': ['Mobile Relay host connection'],
    'packages/client/src/supervise/binary-stream-client-support.ts': ['Local Server binary stream'],
    'packages/client/src/supervise/client-handshake.ts': ['Local Server control handshake'],
    'packages/system/src/network/agent-provider-status.ts': ['Agent provider status'],
    'packages/system/src/network/codex-global-reset.ts': ['Codex global reset forecast'],
};

function isCommentLine(line: string): boolean {
    return /^\s*(?:\/\/|\/?\*)/.test(line);
}

function filesWithRequestCalls(): string[] {
    const tracked = execFileSync(
        'git',
        [
            'ls-files',
            '--cached',
            '--others',
            '--exclude-standard',
            '--',
            ...NETWORK_EGRESS_SCANNED_ROOTS,
        ],
        { cwd: REPOSITORY_ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
    )
        .split('\n')
        .filter((path) => /\.tsx?$/.test(path) && !isNetworkEgressTestPath(path));
    return tracked
        .filter((path) =>
            readFileSync(join(REPOSITORY_ROOT, path), 'utf8')
                .split('\n')
                .some((line) => !isCommentLine(line) && REQUEST_CALL.test(line)),
        )
        .toSorted((a, b) => a.localeCompare(b));
}

describe('network egress inventory', () => {
    it('lists every source file that opens a network request', () => {
        const unlisted = filesWithRequestCalls().filter((path) => !(path in ALLOWED_REQUEST_SITES));
        expect(
            unlisted,
            `Add a "Main outbound requests", "Server outbound requests", or "Mobile and Client outbound requests" entry to ${NETWORK_EGRESS_SECURITY_DOC}, then list the file in ALLOWED_REQUEST_SITES.`,
        ).toEqual([]);
    });

    it('does not keep an allowlist row for a file that no longer makes requests', () => {
        const present = new Set(filesWithRequestCalls());
        expect(Object.keys(ALLOWED_REQUEST_SITES).filter((path) => !present.has(path))).toEqual([]);
    });

    it('documents every allowlisted entry in security.md', () => {
        const document_ = readFileSync(join(REPOSITORY_ROOT, NETWORK_EGRESS_SECURITY_DOC), 'utf8');
        const entries = new Set(Object.values(ALLOWED_REQUEST_SITES).flat());
        const missing = [...entries].filter((name) => !document_.includes(`- **${name}**`));
        expect(missing).toEqual([]);
    });
});
