import { agentProviderIds } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import {
    acknowledgeCheckedUncertainCreate,
    availableNewSessionAgent,
    canCreateNewSession,
    confirmNewSessionLaunch,
    forgetNewSessionAgent,
    forgetNewSessionProject,
    isNewSessionAvailabilityLoading,
    isNewSessionAvailabilityOffline,
    markUncertainSessionsChecked,
    NEW_SESSION_AGENT_ORDER,
    newSessionAgentReason,
    newSessionAvailabilityPlaceholder,
    newSessionCreateFailure,
    newSessionDefaultSurface,
    newSessionSurface,
    newSessionSurfaceDescription,
    projectFilterAfterCreate,
    savedLastNewSessionAgentForScope,
    selectedNewSessionProject,
    sortNewSessionProjects,
} from '../new-session-model';

describe('New Session choices', () => {
    it('offers every Agent provider as a choice', () => {
        for (const provider of agentProviderIds)
            expect(NEW_SESSION_AGENT_ORDER).toContain(provider);
    });

    it('sorts granted Projects by server-projected recent use, then title', () => {
        const projects = [
            { id: 'older', title: 'Older', lastActivityAt: 100 },
            { id: 'unused', title: 'Unused' },
            { id: 'recent', title: 'Recent', lastActivityAt: 200 },
        ];
        const sorted = sortNewSessionProjects(projects);
        expect(sorted.map(({ id }) => id)).toEqual(['recent', 'older', 'unused']);
        expect(projects[0]?.id).toBe('older');
    });

    it('sorts using Project recency even when no Session is in the dashboard', () => {
        const sorted = sortNewSessionProjects([
            { id: 'visible', title: 'Visible' },
            { id: 'hidden', title: 'Hidden', lastActivityAt: 500 },
        ]);
        expect(sorted.map(({ id }) => id)).toEqual(['hidden', 'visible']);
    });

    it('keeps a remembered granted Project and rejects a removed grant', () => {
        const projects = [{ id: 'granted', title: 'Granted' }];
        expect(selectedNewSessionProject('granted', projects, null)).toBe('granted');
        expect(selectedNewSessionProject('removed', projects, null)).toBe('granted');
        expect(selectedNewSessionProject(null, [], null)).toBeNull();
    });

    it('starts in the Project chip the Session list is filtered to, unless a Project was picked', () => {
        // Sorted most recent first: without the chip, + under `caxri` created the Session in `recent`.
        const projects = [
            { id: 'recent', title: 'Recent', lastActivityAt: 200 },
            { id: 'caxri', title: 'caxri', lastActivityAt: 100 },
        ];
        expect(selectedNewSessionProject(null, projects, 'caxri')).toBe('caxri');
        expect(selectedNewSessionProject('recent', projects, 'caxri')).toBe('recent');
        expect(selectedNewSessionProject(null, projects, 'removed')).toBe('recent');
        expect(selectedNewSessionProject(null, projects, null)).toBe('recent');
    });

    it('moves a Project chip to the created Session so the list does not hide it', () => {
        expect(projectFilterAfterCreate('caxri', 'recent')).toBe('recent');
        expect(projectFilterAfterCreate('caxri', 'caxri')).toBe('caxri');
        expect(projectFilterAfterCreate(null, 'recent')).toBeNull();
    });

    it('forgets the earlier Project pick when another chip is chosen', () => {
        const picked = { agent: 'claude' as const, projectId: 'recent', surface: null };
        expect(forgetNewSessionProject(picked)).toEqual({ ...picked, projectId: null });
        const unpicked = { ...picked, projectId: null };
        expect(forgetNewSessionProject(unpicked)).toBe(unpicked);
    });

    it('prefers explicit pick, then computer default, then last used, then catalog order', () => {
        const agents = [
            { kind: 'claude' as const, available: true },
            { kind: 'codex' as const, available: true },
            { kind: 'grok' as const, available: true },
            { kind: 'shell' as const, available: true },
        ];
        expect(
            availableNewSessionAgent(
                { picked: 'grok', defaultAgent: 'shell', lastUsed: 'codex' },
                agents,
            ),
        ).toBe('grok');
        expect(
            availableNewSessionAgent(
                { picked: null, defaultAgent: 'shell', lastUsed: 'codex' },
                agents,
            ),
        ).toBe('shell');
        expect(
            availableNewSessionAgent(
                { picked: null, defaultAgent: null, lastUsed: 'codex' },
                agents,
            ),
        ).toBe('codex');
        expect(
            availableNewSessionAgent({ picked: null, defaultAgent: null, lastUsed: null }, agents),
        ).toBe('claude');
    });

    it('skips unavailable candidates and falls through to the next available Agent', () => {
        const agents = [
            { kind: 'claude' as const, available: false, reason: 'CLI unavailable.' },
            { kind: 'codex' as const, available: true },
            { kind: 'shell' as const, available: true },
        ];
        expect(
            availableNewSessionAgent(
                { picked: 'claude', defaultAgent: 'grok', lastUsed: 'shell' },
                agents,
            ),
        ).toBe('shell');
        expect(
            availableNewSessionAgent(
                { picked: 'claude', defaultAgent: null, lastUsed: null },
                agents,
            ),
        ).toBe('codex');
        expect(
            availableNewSessionAgent({ picked: null, defaultAgent: null, lastUsed: null }, [
                agents[0],
            ]),
        ).toBeNull();
    });

    it('forgets the temporary Agent tap without changing objects that had none', () => {
        const picked = { agent: 'codex' as const, projectId: 'project-1', surface: null };
        expect(forgetNewSessionAgent(picked)).toEqual({ ...picked, agent: null });
        const unpicked = { ...picked, agent: null };
        expect(forgetNewSessionAgent(unpicked)).toBe(unpicked);
    });

    it('returns the saved last-used Agent only for the active pairing scope', () => {
        expect(
            savedLastNewSessionAgentForScope({ scope: 'scope-a', value: 'codex' }, 'scope-a'),
        ).toBe('codex');
        expect(
            savedLastNewSessionAgentForScope({ scope: 'scope-a', value: 'codex' }, 'scope-b'),
        ).toBeNull();
        expect(
            savedLastNewSessionAgentForScope({ scope: 'scope-a', value: 'codex' }, null),
        ).toBeNull();
        expect(savedLastNewSessionAgentForScope(null, 'scope-a')).toBeNull();
    });

    it('allows only a control device with fresh choices to create once', () => {
        const ready = {
            agent: 'claude' as const,
            createState: { kind: 'idle' as const },
            dashboardError: null,
            hasDashboard: true,
            isAvailabilityError: false,
            isAvailabilityLoading: false,
            isForeground: true,
            projectId: 'project-1',
            role: 'control' as const,
            status: 'connected' as const,
        };
        expect(canCreateNewSession(ready)).toBe(true);
        expect(canCreateNewSession({ ...ready, role: 'reply' })).toBe(false);
        expect(canCreateNewSession({ ...ready, role: 'view' })).toBe(false);
        expect(canCreateNewSession({ ...ready, role: null })).toBe(false);
        expect(
            canCreateNewSession({
                ...ready,
                createState: { kind: 'partial', sessionId: 'created', message: 'Launch failed' },
            }),
        ).toBe(false);
        expect(canCreateNewSession({ ...ready, createState: { kind: 'creating' } })).toBe(false);
        expect(canCreateNewSession({ ...ready, isAvailabilityError: true })).toBe(false);
    });

    it('requires an explicit Sessions check before resetting an uncertain create', () => {
        const uncertain = {
            kind: 'uncertain' as const,
            checkedSessions: false,
            message: 'Delivery is unknown.',
        };
        expect(acknowledgeCheckedUncertainCreate(uncertain)).toEqual(uncertain);
        const checked = markUncertainSessionsChecked(uncertain);
        expect(checked).toEqual({ ...uncertain, checkedSessions: true });
        expect(acknowledgeCheckedUncertainCreate(checked)).toEqual({ kind: 'idle' });
    });

    it('reports the offline Agent list once instead of per card', () => {
        expect(
            isNewSessionAvailabilityOffline({
                agent: undefined,
                isConnected: false,
                isError: false,
            }),
        ).toBe(true);
        expect(
            isNewSessionAvailabilityOffline({
                agent: { available: true },
                isConnected: false,
                isError: false,
            }),
        ).toBe(false);
        expect(
            isNewSessionAvailabilityOffline({
                agent: undefined,
                isConnected: true,
                isError: false,
            }),
        ).toBe(false);
        expect(
            isNewSessionAvailabilityOffline({
                agent: undefined,
                isConnected: false,
                isError: true,
            }),
        ).toBe(false);
    });

    it('asks to reconnect instead of checking forever while offline without an answer', () => {
        const base = { isConnected: false, isError: false, isLoading: true };
        expect(newSessionAgentReason({ ...base, agent: undefined })).toBe(
            'Reconnect to check availability.',
        );
        expect(newSessionAgentReason({ ...base, agent: undefined, isConnected: true })).toBe(
            'Checking availability…',
        );
        expect(
            newSessionAgentReason({
                ...base,
                agent: { available: true },
                isConnected: true,
                isLoading: false,
            }),
        ).toBeUndefined();
        expect(
            newSessionAgentReason({
                ...base,
                agent: { available: true },
                isConnected: true,
                isDefault: true,
                isLoading: false,
            }),
        ).toBe('Default');
        expect(
            newSessionAgentReason({
                ...base,
                agent: { available: false, reason: 'Not installed' },
                isConnected: true,
                isDefault: true,
                isLoading: false,
            }),
        ).toBe('Not installed');
    });
});

describe('New Session surface', () => {
    it("defaults a Chat-capable Agent to the Mac's Open Agents in Chat setting", () => {
        expect(newSessionSurface(null, 'claude', true)).toBe('chat');
        expect(newSessionSurface(null, 'codex', false)).toBe('pty');
    });

    it('keeps an explicit pick over the Mac setting', () => {
        expect(newSessionSurface('pty', 'claude', true)).toBe('pty');
        expect(newSessionSurface('chat', 'codex', false)).toBe('chat');
    });

    it('hides the choice for a Shell or no Agent, which always open in a Terminal', () => {
        expect(newSessionSurface('chat', 'shell', true)).toBeNull();
        expect(newSessionSurface('chat', null, true)).toBeNull();
    });
});

describe('New Session surface descriptions', () => {
    it('reads the default from the computer setting once it is known', () => {
        expect(newSessionDefaultSurface(undefined)).toBeNull();
        expect(newSessionDefaultSurface(true)).toBe('chat');
        expect(newSessionDefaultSurface(false)).toBe('pty');
    });

    it('explains each surface in one line and marks the default', () => {
        expect(newSessionSurfaceDescription('chat', 'chat')).toBe(
            'Replies as readable messages · Default',
        );
        expect(newSessionSurfaceDescription('pty', 'chat')).toBe("The Agent's own terminal");
        expect(newSessionSurfaceDescription('pty', null)).toBe("The Agent's own terminal");
    });
});

describe('newSessionCreateFailure', () => {
    it('words an explicit refusal by code instead of echoing the Server message', () => {
        const state = newSessionCreateFailure({ kind: 'rejected', code: 'NOT_FOUND' });
        expect(state).toEqual({
            kind: 'failed',
            message: 'This Project is no longer available on your computer. Pick another Project.',
        });
        expect(newSessionCreateFailure({ kind: 'rejected', code: 'SOMETHING_NEW' })).toEqual({
            kind: 'failed',
            message: "Caxri couldn't create the Session. Try again.",
        });
    });

    it('asks to reconnect when the request never left the phone', () => {
        expect(newSessionCreateFailure({ kind: 'offline' })).toEqual({
            kind: 'failed',
            message: 'Reconnect to your computer before creating a Session.',
        });
    });

    it('keeps an unconfirmed create uncertain', () => {
        expect(newSessionCreateFailure({ kind: 'unknown' })).toMatchObject({
            kind: 'uncertain',
            checkedSessions: false,
        });
    });
});

describe('New Session availability across a Project switch', () => {
    it('keeps Create enabled while the next Project is read over the previous answer', () => {
        const base = {
            agent: 'claude' as const,
            createState: { kind: 'idle' as const },
            dashboardError: null,
            hasDashboard: true,
            isAvailabilityError: false,
            isForeground: true,
            projectId: 'project-b',
            role: 'control' as const,
            status: 'connected' as const,
        };
        const placeholderRead = isNewSessionAvailabilityLoading({
            isFetching: true,
            isPending: false,
            isPlaceholderData: true,
        });
        expect(canCreateNewSession({ ...base, isAvailabilityLoading: placeholderRead })).toBe(true);
        const firstRead = isNewSessionAvailabilityLoading({
            isFetching: true,
            isPending: true,
            isPlaceholderData: false,
        });
        expect(canCreateNewSession({ ...base, isAvailabilityLoading: firstRead })).toBe(false);
    });

    it('launches a Create pressed during the switch only when the new answer still offers the Agent', () => {
        expect(
            confirmNewSessionLaunch({
                agent: 'claude',
                agents: [{ available: true, kind: 'claude' }],
                openAgentsInChat: true,
                surfacePreference: null,
            }),
        ).toEqual({ agent: 'claude', surface: 'chat' });
        expect(
            confirmNewSessionLaunch({
                agent: 'claude',
                agents: [{ available: true, kind: 'claude' }],
                openAgentsInChat: true,
                surfacePreference: 'pty',
            }),
        ).toEqual({ agent: 'claude', surface: 'pty' });
        expect(
            confirmNewSessionLaunch({
                agent: 'claude',
                agents: [
                    { available: false, kind: 'claude' },
                    { available: true, kind: 'codex' },
                ],
                openAgentsInChat: true,
                surfacePreference: null,
            }),
        ).toBeNull();
    });

    it('keeps the cards steady while the next Project is read over the previous answer', () => {
        expect(
            isNewSessionAvailabilityLoading({
                isFetching: true,
                isPending: false,
                isPlaceholderData: true,
            }),
        ).toBe(false);
    });

    it('shows loading before any answer and on a refresh of the same Project', () => {
        expect(
            isNewSessionAvailabilityLoading({
                isFetching: true,
                isPending: true,
                isPlaceholderData: false,
            }),
        ).toBe(true);
        expect(
            isNewSessionAvailabilityLoading({
                isFetching: true,
                isPending: false,
                isPlaceholderData: false,
            }),
        ).toBe(true);
    });

    it('borrows the previous answer only for a live read on the same connection', () => {
        const previous = { agents: [] };
        const base = {
            connectionScopeKey: 'scope-a',
            isReadEnabled: true,
            previous,
            previousScopeKey: 'scope-a',
        };
        expect(newSessionAvailabilityPlaceholder(base)).toBe(previous);
        expect(
            newSessionAvailabilityPlaceholder({ ...base, isReadEnabled: false }),
        ).toBeUndefined();
        expect(
            newSessionAvailabilityPlaceholder({ ...base, previousScopeKey: 'scope-b' }),
        ).toBeUndefined();
        expect(
            newSessionAvailabilityPlaceholder({
                ...base,
                connectionScopeKey: null,
                previousScopeKey: null,
            }),
        ).toBeUndefined();
    });

    it('opens on the saved answer for this pairing until the live read arrives', () => {
        const saved = { agents: ['saved'] };
        const base = {
            connectionScopeKey: 'scope-a',
            isReadEnabled: true,
            previous: undefined,
            previousScopeKey: undefined,
            saved: { scope: 'scope-a', value: saved },
        };
        expect(newSessionAvailabilityPlaceholder(base)).toBe(saved);
        const previous = { agents: ['previous Project'] };
        expect(
            newSessionAvailabilityPlaceholder({ ...base, previous, previousScopeKey: 'scope-a' }),
        ).toBe(previous);
        expect(
            newSessionAvailabilityPlaceholder({
                ...base,
                saved: { scope: 'scope-b', value: saved },
            }),
        ).toBeUndefined();
        expect(
            newSessionAvailabilityPlaceholder({ ...base, isReadEnabled: false }),
        ).toBeUndefined();
    });
});
