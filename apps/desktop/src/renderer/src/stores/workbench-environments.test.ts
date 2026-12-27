import type { BootstrapState, SshEnvironmentState } from '@caxri/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { caxri } from '../lib/caxri';
import { useEnvironmentStore } from './environment';
import type { MachineSelection } from './workbench-environments';
import {
    composeSnapshots,
    didApplyRemoteSelection,
    followSelection,
    readComposedSnapshot,
} from './workbench-environments';

function state(prefix: string, selectedSessionId?: string): BootstrapState {
    return {
        projects: [{ id: `${prefix}-project` }],
        sessions: [{ id: `${prefix}-session` }],
        terminals: [],
        archivedTerminals: [],
        sessionStates: [],
        selectedSessionId,
        selectedProjectId: selectedSessionId === undefined ? undefined : `${prefix}-project`,
        settings: { device: prefix },
    } as unknown as BootstrapState;
}

describe('composeSnapshots', () => {
    it("returns this Mac's snapshot untouched while no SSH Host is connected", () => {
        const local = state('local', 'local-session');
        expect(composeSnapshots(local, [], undefined)).toBe(local);
    });

    it('lists this Mac first, then each Host, and keeps device state local', () => {
        const composed = composeSnapshots(
            state('local', 'local-session'),
            [
                ['a', state('a')],
                ['b', state('b')],
            ],
            undefined,
        );
        expect(composed.sessions.map((session) => session.id)).toEqual([
            'local-session',
            'a-session',
            'b-session',
        ]);
        expect(composed.selectedSessionId).toBe('local-session');
        expect((composed as unknown as { settings: unknown }).settings).toEqual({
            device: 'local',
        });
        expect(composed.openSessionIds).toBeUndefined();
    });

    it("shows the active Host's selection, falling back to this Mac when it has none", () => {
        const local = state('local', 'local-session');
        expect(
            composeSnapshots(local, [['a', state('a', 'a-session')]], 'a').selectedProjectId,
        ).toBe('a-project');
        expect(composeSnapshots(local, [['a', state('a')]], 'a').selectedSessionId).toBe(
            'local-session',
        );
    });
});

function selection(
    selectedSessionId: string | undefined,
    ...sessionIds: string[]
): MachineSelection {
    return { selectedSessionId, sessionIds: new Set(sessionIds) };
}

describe('followSelection', () => {
    const before = new Map([
        ['', selection('m1', 'm1', 'm2')],
        ['a', selection('a1', 'a1')],
        ['b', selection(undefined)],
    ]);

    it('follows a Host whose Server selected a Session created or revealed there', () => {
        const after = new Map([...before, ['b', selection('b1', 'b1')]]);
        expect(followSelection(before, after, '')).toBe('b');
        const revealed = new Map([...before, ['a', selection('a2', 'a1', 'a2')]]);
        expect(followSelection(before, revealed, '')).toBe('a');
    });

    it('follows this Mac when its selection moves while a Host is shown', () => {
        const after = new Map([...before, ['', selection('m2', 'm1', 'm2')]]);
        expect(followSelection(before, after, 'a')).toBe('');
    });

    it("stays put when a machine's selection fell back after its Session was deleted", () => {
        const after = new Map([...before, ['', selection('m2', 'm2')]]);
        expect(followSelection(before, after, 'a')).toBe('a');
    });

    it('stays on the active machine when it moved too, and ignores a newly connected Host', () => {
        const after = new Map([
            ...before,
            ['', selection('m2', 'm1', 'm2')],
            ['a', selection('a2', 'a1', 'a2')],
            ['c', selection('c1', 'c1')],
        ]);
        expect(followSelection(before, after, 'a')).toBe('a');
        const connected = new Map([...before, ['c', selection('c1', 'c1')]]);
        expect(followSelection(before, connected, '')).toBe('');
    });
});

describe('didApplyRemoteSelection', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        useEnvironmentStore.setState({ hosts: [] });
    });

    it('preserves newer local in-place fields instead of reverting to stale cached local snapshot', async () => {
        const local = {
            projects: [{ id: 'local-project', lastVisitedAt: 1 }],
            sessions: [{ id: 'local-session', title: 'Old title', lastVisitedAt: 1 }],
            terminals: [],
            archivedTerminals: [],
            sessionStates: [{ sessionId: 'local-session' }],
            selectedSessionId: 'local-session',
            selectedProjectId: 'local-project',
            windowKey: 'win-1',
            settings: {},
        } as unknown as BootstrapState;
        const remote = {
            projects: [{ id: 'remote-project', lastVisitedAt: 1 }],
            sessions: [
                { id: 'remote-1', lastVisitedAt: 1 },
                { id: 'remote-2', lastVisitedAt: 1 },
            ],
            terminals: [],
            archivedTerminals: [],
            sessionStates: [{ sessionId: 'remote-1' }, { sessionId: 'remote-2' }],
            selectedSessionId: 'remote-1',
            selectedProjectId: 'remote-project',
            windowKey: 'remote-win-1',
            settings: {},
        } as unknown as BootstrapState;

        useEnvironmentStore.setState({
            hosts: [{ hostIdentity: 'ssh-a', phase: 'connected' } as SshEnvironmentState],
        });
        vi.spyOn(caxri, 'request').mockResolvedValueOnce(local);
        vi.spyOn(caxri, 'in').mockReturnValue({
            request: vi.fn().mockResolvedValueOnce(remote),
        } as unknown as ReturnType<typeof caxri.in>);

        const initial = await readComposedSnapshot();
        const updatedLocally = {
            ...initial,
            sessions: initial.sessions.map((session) =>
                session.id === 'local-session' ? { ...session, title: 'Renamed locally' } : session,
            ),
        };

        let committed: BootstrapState | undefined;
        const applied = didApplyRemoteSelection(
            'ssh-a',
            {
                sessionId: 'remote-2',
                projectId: 'remote-project',
                lastVisitedAt: 99,
                windowKey: 'remote-win-1',
                windowOpenSessions: { 'remote-win-1': ['remote-2'] },
            },
            updatedLocally,
            (next) => {
                committed = next;
            },
        );

        expect(applied).toBe(true);
        expect(
            (
                committed?.sessions as Array<{ id: string; title?: string; lastVisitedAt?: number }>
            ).find((session) => session.id === 'local-session')?.title,
        ).toBe('Renamed locally');
        expect(
            (committed?.sessions as Array<{ id: string; lastVisitedAt?: number }>).find(
                (session) => session.id === 'remote-2',
            )?.lastVisitedAt,
        ).toBe(99);
        expect(committed?.selectedSessionId).toBe('remote-2');
    });
});
