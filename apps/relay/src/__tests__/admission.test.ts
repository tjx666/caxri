import { Buffer } from 'node:buffer';

import { describe, expect, it, vi } from 'vitest';
import type WebSocket from 'ws';

import { SourceAdmission } from '../admission';
import { defaultRelayConfig } from '../config';
import { HostRegistry } from '../hosts';
import { RelayLogger } from '../log';
import { Rendezvous } from '../rendezvous';
import type { Splice } from '../splice';
import { deviceAccess } from './harness';

describe('SourceAdmission', () => {
    it('sweeps expired windows before FIFO-evicting active sources without rejecting new ones', () => {
        let now = 0;
        const admission = new SourceAdmission({
            attemptsPerMinute: 1,
            pendingLimit: 4,
            maxSources: 2,
            now: () => now,
        });

        expect(admission.admit('source-a', true)).toBeUndefined();
        admission.release('source-a');
        now = 30_000;
        expect(admission.admit('source-b', true)).toBeUndefined();
        admission.release('source-b');

        // Still within window for both: inserting source-c evicts oldest (source-a), not source-c.
        expect(admission.admit('source-c', true)).toBeUndefined();
        admission.release('source-c');
        expect(admission.admit('source-b', true)).toBe('rate-limited');
        expect(admission.admit('source-a', true)).toBeUndefined();
        admission.release('source-a');

        // After source-b ages out, sweep drops it cleanly.
        now = 95_000;
        admission.sweep();
        expect(admission.admit('source-b', true)).toBeUndefined();
        admission.release('source-b');
    });

    it('refreshes FIFO order when an expired bucket becomes active again', () => {
        let now = 0;
        const admission = new SourceAdmission({
            attemptsPerMinute: 1,
            pendingLimit: 4,
            maxSources: 2,
            now: () => now,
        });

        expect(admission.admit('source-a', true)).toBeUndefined();
        admission.release('source-a');
        now = 30_000;
        expect(admission.admit('source-b', true)).toBeUndefined();
        admission.release('source-b');

        // source-a has expired while source-b is still active; re-admitting moves source-a behind source-b.
        now = 70_000;
        expect(admission.admit('source-a', true)).toBeUndefined();
        admission.release('source-a');

        now = 75_000;
        expect(admission.admit('source-c', true)).toBeUndefined();
        admission.release('source-c');
        // source-b (older) was evicted; source-a (refreshed) remains rate-limited.
        expect(admission.admit('source-a', true)).toBe('rate-limited');
        expect(admission.admit('source-b', true)).toBeUndefined();
        admission.release('source-b');
    });
});

describe('HostRegistry.applyGrants', () => {
    it('revokes live splices when a grant is removed and re-added already expired', () => {
        const now = 10_000;
        const registry = new HostRegistry(() => now);
        const hostId = 'cd'.repeat(16);
        const keyHash = 'ef'.repeat(32);
        registry.register(hostId, {} as WebSocket, [{ keyHash }]);
        const host = registry.host(hostId)!;
        const splice = { hostId, keyHash } as Splice;
        registry.addSplice(splice);

        expect(registry.applyGrants(host, [{ keyHash, expiresAt: now - 1 }], [keyHash])).toEqual([
            splice,
        ]);
        expect(registry.hasGrant(host, keyHash)).toBe(false);
    });
});

describe('RelayLogger.maybeSummary', () => {
    it('suppresses idle summaries until idleIntervalMs elapses or activity occurs', () => {
        let now = 1_000;
        const lines: Array<Record<string, unknown>> = [];
        const logger = new RelayLogger(
            (line) => lines.push(JSON.parse(line) as Record<string, unknown>),
            () => now,
        );

        now = 61_000;
        expect(logger.maybeSummary({ hosts: 1 }, 3_600_000, false)).toBe(false);
        expect(lines).toHaveLength(0);

        expect(logger.maybeSummary({ hosts: 1 }, 3_600_000, true)).toBe(true);
        expect(lines).toHaveLength(1);

        now = 121_000;
        logger.count('standbyParked');
        expect(logger.maybeSummary({ hosts: 1 }, 3_600_000, false)).toBe(true);
        expect(lines).toHaveLength(2);

        now = 3_721_000;
        expect(logger.maybeSummary({ hosts: 1 }, 3_600_000, false)).toBe(true);
        expect(lines).toHaveLength(3);
    });
});

describe('Rendezvous', () => {
    it('rejects with host-offline immediately when host control socket is closing', () => {
        const registry = new HostRegistry();
        const send = vi.fn();
        const control = { readyState: 2, send } as unknown as WebSocket;
        const access = deviceAccess(9);
        const hostId = 'ab'.repeat(16);
        registry.register(hostId, control, [{ keyHash: access.keyHash }]);

        const reject = vi.fn();
        const rendezvous = new Rendezvous({
            config: defaultRelayConfig,
            endCauseOf: () => {},
            logger: new RelayLogger(() => {}),
            now: () => 0,
            random: (bytes) => Buffer.alloc(bytes),
            registry,
            reject,
        });
        const client = { pause: vi.fn(), on: vi.fn(), off: vi.fn() } as unknown as WebSocket;
        rendezvous.acceptClient(
            client,
            {
                type: 'relay-connect',
                version: 1,
                hostId,
                accessKey: access.accessKey,
            },
            () => {},
        );

        expect(reject).toHaveBeenCalledWith(client, 'host-offline');
        expect(send).not.toHaveBeenCalled();
    });
});
