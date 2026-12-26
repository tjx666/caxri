import { describe, expect, it } from 'vitest';

import type { CommandExecutionContext, Principal } from '../principal';
import { hasRequiredCapabilities, hasRequiredPrincipal, isOwnerPrincipal } from '../principal';

describe('hasRequiredCapabilities', () => {
    it('lets an authenticated Desktop principal bypass explicit capability grants', () => {
        const context = {
            capabilities: ['desktop'],
            principal: { kind: 'desktop', id: 'desktop-1', generation: 1 },
        } as const;
        expect(hasRequiredCapabilities(context, ['projects.write', 'agents.control'])).toBe(true);
    });

    it('still enforces capabilities for a Desktop-kind principal missing the desktop capability', () => {
        const context = {
            capabilities: ['projects.read'],
            principal: { kind: 'desktop', id: 'desktop-1', generation: 1 },
        } as const;
        expect(hasRequiredCapabilities(context, ['desktop'])).toBe(false);
    });

    it('requires every listed capability for a non-desktop principal', () => {
        const context = {
            capabilities: ['projects.read', 'sessions.read'],
            principal: { kind: 'human-cli', id: 'cli-1' },
        } as const;
        expect(hasRequiredCapabilities(context, ['projects.read'])).toBe(true);
        expect(hasRequiredCapabilities(context, ['projects.read', 'sessions.write'])).toBe(false);
    });

    it('does not give an extension principal the Desktop bypass', () => {
        const context: CommandExecutionContext = {
            capabilities: ['projects.read'],
            principal: {
                kind: 'extension',
                id: 'extension:caxri.status',
                extensionId: 'caxri.status',
                generation: 3,
                projectIds: ['project-1'],
            },
        };
        expect(hasRequiredCapabilities(context, ['projects.read'])).toBe(true);
        expect(hasRequiredCapabilities(context, ['sessions.read'])).toBe(false);
    });

    it('is trivially satisfied when no capability is required', () => {
        const context = {
            capabilities: [],
            principal: { kind: 'human-cli', id: 'cli-1' },
        } as const;
        expect(hasRequiredCapabilities(context, [])).toBe(true);
    });
});

describe('hasRequiredPrincipal', () => {
    const principals: Principal[] = [
        { kind: 'desktop', id: 'desktop-1', generation: 1 },
        { kind: 'human-cli', id: 'cli-1' },
        {
            kind: 'agent',
            id: 'agent:e1',
            endpointId: 'e1',
            generation: 1,
            projectIds: ['project-1'],
        },
        {
            kind: 'extension',
            id: 'extension:ext-1',
            extensionId: 'ext-1',
            generation: 1,
            projectIds: ['project-1'],
        },
        {
            kind: 'delegation-client',
            id: 'delegation:c1',
            clientId: 'c1',
            generation: 1,
            projectIds: ['project-1'],
            sessionId: 'session-1',
            callerProvider: 'codex',
        },
        {
            kind: 'paired-device',
            id: 'paired-device:d1',
            deviceId: 'd1',
            generation: 1,
            role: 'control',
            projectIds: ['project-1'],
        },
    ];

    it('treats only desktop and human-cli as owner principals', () => {
        expect(
            principals.filter((principal) => isOwnerPrincipal(principal)).map((p) => p.kind),
        ).toEqual(['desktop', 'human-cli']);
    });

    it('allows every principal when no principal requirement is declared', () => {
        for (const principal of principals) {
            expect(hasRequiredPrincipal({ capabilities: [], principal }, undefined)).toBe(true);
        }
    });

    it('restricts owner-only methods to desktop and human-cli even when capabilities match', () => {
        for (const principal of principals) {
            expect(
                hasRequiredPrincipal({ capabilities: ['agents.control'], principal }, 'owner'),
            ).toBe(principal.kind === 'desktop' || principal.kind === 'human-cli');
        }
    });
});
