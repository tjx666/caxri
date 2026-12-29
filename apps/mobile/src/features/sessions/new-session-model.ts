import type { TerminalKind, TerminalSurface } from '@caxri/protocol';
import { canUseAgentChat } from '@caxri/protocol';

import type { Translate, TranslationKey } from '../../i18n';
import { translate } from '../../i18n';
import type { MobileConnectionStatus } from '../connection/connection-state';
import type { MobileWriteFailure } from '../connection/mobile-write-failure';

export interface NewSessionProject {
    title: string;
    id: string;
    lastActivityAt?: number;
}

export interface NewSessionAgent {
    available: boolean;
    kind: TerminalKind;
    reason?: string;
}

export interface NewSessionSelection {
    agent: TerminalKind | null;
    projectId: string | null;
    /**
     * The surface the user picked on this screen; `null` follows the Mac's `session.openAgentsInChat` setting.
     */
    surface: TerminalSurface | null;
}

export type NewSessionCreateState =
    | { kind: 'idle' }
    | { kind: 'creating' }
    | { kind: 'failed'; message: string }
    | { kind: 'uncertain'; checkedSessions: boolean; message: string }
    | { kind: 'partial'; message: string; sessionId: string };

export const emptyNewSessionSelection = (): NewSessionSelection => ({
    agent: null,
    projectId: null,
    surface: null,
});

export const markUncertainSessionsChecked = (
    state: NewSessionCreateState,
): NewSessionCreateState =>
    state.kind === 'uncertain' ? { ...state, checkedSessions: true } : state;

export const acknowledgeCheckedUncertainCreate = (
    state: NewSessionCreateState,
): NewSessionCreateState =>
    state.kind === 'uncertain' && state.checkedSessions ? { kind: 'idle' } : state;

export const NEW_SESSION_AGENT_ORDER: TerminalKind[] = [
    'claude',
    'codex',
    'grok',
    'antigravity',
    'shell',
];

export const sortNewSessionProjects = (projects: NewSessionProject[]): NewSessionProject[] => {
    // eslint-disable-next-line unicorn/no-array-sort -- The mobile Hermes target does not support ES2023 toSorted.
    return [...projects].sort((left, right) => {
        const leftRecent = left.lastActivityAt ?? 0;
        const rightRecent = right.lastActivityAt ?? 0;
        return (
            rightRecent - leftRecent ||
            left.title.localeCompare(right.title) ||
            left.id.localeCompare(right.id)
        );
    });
};

/**
 * The candidate Agents New Session considers in order: an explicit tap during this visit, the computer's configured
 * `session.defaultAgent`, and the last Agent this pairing launched successfully.
 */
export interface NewSessionAgentPreferences {
    defaultAgent: TerminalKind | null;
    lastUsed: TerminalKind | null;
    picked: TerminalKind | null;
}

export const availableNewSessionAgent = (
    preferences: NewSessionAgentPreferences,
    agents: NewSessionAgent[],
): TerminalKind | null => {
    const isAvailable = (kind: TerminalKind | null): kind is TerminalKind =>
        kind !== null && agents.some((agent) => agent.kind === kind && agent.available);
    if (isAvailable(preferences.picked)) return preferences.picked;
    if (isAvailable(preferences.defaultAgent)) return preferences.defaultAgent;
    if (isAvailable(preferences.lastUsed)) return preferences.lastUsed;
    return (
        NEW_SESSION_AGENT_ORDER.find((kind) =>
            agents.some((agent) => agent.kind === kind && agent.available),
        ) ?? null
    );
};

/**
 * Clears the temporary Agent tap made on the current New Session visit so the next open resolves from the computer's
 * default and the pairing's last-used Agent again. Returns the same object when there was no tap.
 */
export const forgetNewSessionAgent = (selection: NewSessionSelection): NewSessionSelection =>
    selection.agent === null ? selection : { ...selection, agent: null };

/**
 * The last New Session Agent saved for `connectionScopeKey`, or `null` when none exists or the saved value belongs to
 * another pairing.
 */
export const savedLastNewSessionAgentForScope = (
    saved: { scope: string; value: TerminalKind } | null,
    connectionScopeKey: string | null,
): TerminalKind | null =>
    connectionScopeKey !== null && saved?.scope === connectionScopeKey ? saved.value : null;

/**
 * The surface a new Session opens with, or `null` when the Agent has no Chat and the surface choice is hidden. An
 * explicit pick wins; otherwise the Mac's `session.openAgentsInChat` setting decides, matching Desktop's menus.
 */
export const newSessionSurface = (
    preferred: TerminalSurface | null,
    agent: TerminalKind | null,
    isChatDefault: boolean,
): TerminalSurface | null => {
    if (!agent || !canUseAgentChat(agent)) return null;
    return preferred ?? (isChatDefault ? 'chat' : 'pty');
};

/**
 * The surface `Open as` starts on before any pick here: the computer's `session.openAgentsInChat` setting, or `null`
 * while that setting has not been read.
 */
export const newSessionDefaultSurface = (
    openAgentsInChat: boolean | undefined,
): TerminalSurface | null =>
    openAgentsInChat === undefined ? null : openAgentsInChat ? 'chat' : 'pty';

/**
 * The one-line subtitle under an `Open as` choice: what the surface is, and whether it is the computer's default.
 */
export const newSessionSurfaceDescription = (
    surface: TerminalSurface,
    defaultSurface: TerminalSurface | null,
    t: Translate = translate,
): string => {
    const description = t(
        surface === 'chat' ? 'sessions.new.chatDescription' : 'sessions.new.terminalDescription',
    );
    return surface === defaultSurface
        ? t('sessions.new.defaultSuffix', { description })
        : description;
};

/**
 * The Project a new Session goes to: a pick made on the New Session screen, else the Project the Session list is
 * filtered to (`activeProjectFilter`), else the most recently active one. Without the filter step, + under a Project
 * chip created the Session somewhere the filtered list then hid.
 */
export const selectedNewSessionProject = (
    preferred: string | null,
    projects: NewSessionProject[],
    filterProjectId: string | null,
): string | null => {
    const isGranted = (id: string | null): id is string =>
        id !== null && projects.some((project) => project.id === id);
    if (isGranted(preferred)) return preferred;
    if (isGranted(filterProjectId)) return filterProjectId;
    return projects[0]?.id ?? null;
};

/**
 * The New Session choices after the reader picks another Project chip: the earlier Project pick is forgotten, so the
 * next New Session starts in the chip's Project rather than one the reader has since filtered away from. Returns the
 * same object when there was no pick.
 */
export const forgetNewSessionProject = (selection: NewSessionSelection): NewSessionSelection =>
    selection.projectId === null ? selection : { ...selection, projectId: null };

/**
 * The Session list's Project chip after a Session was created in `createdProjectId`: All stays All, and a chip for
 * another Project follows the new Session, so going back to the list shows it instead of filtering it out.
 */
export const projectFilterAfterCreate = (
    activeFilterProjectId: string | null,
    createdProjectId: string,
): string | null => (activeFilterProjectId === null ? null : createdProjectId);

export const canCreateNewSession = ({
    agent,
    createState,
    dashboardError,
    hasDashboard,
    isAvailabilityError,
    isAvailabilityLoading,
    isForeground,
    projectId,
    role,
    status,
}: {
    agent: TerminalKind | null;
    createState: NewSessionCreateState;
    dashboardError: string | null;
    hasDashboard: boolean;
    isAvailabilityError: boolean;
    isAvailabilityLoading: boolean;
    isForeground: boolean;
    projectId: string | null;
    role: 'view' | 'reply' | 'control' | null;
    status: MobileConnectionStatus;
}): boolean =>
    projectId !== null &&
    agent !== null &&
    role === 'control' &&
    status === 'connected' &&
    isForeground &&
    hasDashboard &&
    dashboardError === null &&
    !isAvailabilityLoading &&
    !isAvailabilityError &&
    !['partial', 'uncertain', 'creating'].includes(createState.kind);

/**
 * Whether the screen shows the availability read as loading: the Agent cards and Create both take it. Switching Project
 * starts a new read keyed by that Project; the previous Project's answer stays on screen as placeholder data until it
 * settles, so the cards, the surface choice, and an enabled Create do not flicker for one round trip. A placeholder
 * answer never launches a Session by itself: a Create pressed meanwhile waits for the new Project's answer and
 * re-checks it with {@link confirmNewSessionLaunch}.
 */
export const isNewSessionAvailabilityLoading = ({
    isFetching,
    isPending,
    isPlaceholderData,
}: {
    isFetching: boolean;
    isPending: boolean;
    isPlaceholderData: boolean;
}): boolean => isPending || (isFetching && !isPlaceholderData);

/**
 * The Agent and surface a Create pressed during a Project switch launches with, once the new Project's availability
 * answer arrived, or `null` when that answer no longer offers the chosen Agent. The Agent is never swapped for another
 * one the reader did not see selected; the cards re-render from the new answer and Create is pressed again.
 */
export const confirmNewSessionLaunch = ({
    agent,
    agents,
    openAgentsInChat,
    surfacePreference,
}: {
    agent: TerminalKind;
    agents: NewSessionAgent[];
    openAgentsInChat: boolean | undefined;
    surfacePreference: TerminalSurface | null;
}): { agent: TerminalKind; surface: TerminalSurface | null } | null =>
    agents.some((candidate) => candidate.kind === agent && candidate.available)
        ? { agent, surface: newSessionSurface(surfacePreference, agent, openAgentsInChat === true) }
        : null;

/**
 * What the Agent cards show while the selected Project's availability read is in flight: the previous Project's answer
 * when switching Project, else the answer this pairing saved last time, so opening New Session shows the Agents as they
 * were instead of dimming every card for one round trip. Only a read that is actually running on the same paired
 * connection may borrow either: offline, the read is held back, and a borrowed answer would show stale Agents as
 * available instead of the reconnect hint. Like any placeholder, a saved answer never launches a Session by itself;
 * Create re-checks the live answer with {@link confirmNewSessionLaunch}.
 */
export const newSessionAvailabilityPlaceholder = <T>({
    connectionScopeKey,
    isReadEnabled,
    previous,
    previousScopeKey,
    saved,
}: {
    connectionScopeKey: string | null;
    isReadEnabled: boolean;
    previous: T | undefined;
    previousScopeKey: unknown;
    saved?: { scope: string; value: T } | null;
}): T | undefined => {
    if (!isReadEnabled || connectionScopeKey === null) return undefined;
    if (previous !== undefined && previousScopeKey === connectionScopeKey) return previous;
    return saved?.scope === connectionScopeKey ? saved.value : undefined;
};

/**
 * Availability is read only while connected. Offline, before any answer arrived, the read is held back rather than in
 * flight, so "Checking availability…" would never resolve; say what the reader has to do instead.
 */
export const newSessionAgentReason = (
    {
        agent,
        isConnected,
        isDefault = false,
        isError,
        isLoading,
    }: {
        agent: { available: boolean; reason?: string } | undefined;
        isConnected: boolean;
        isDefault?: boolean;
        isError: boolean;
        isLoading: boolean;
    },
    t: Translate = translate,
): string | undefined => {
    if (isError) return t('sessions.new.availabilityUnknown');
    if (!agent && !isConnected) return t('sessions.new.availabilityReconnect');
    if (isLoading) return t('sessions.new.availabilityChecking');
    if (agent?.available) return isDefault ? t('sessions.new.defaultLabel') : undefined;
    return agent?.reason ?? t('sessions.new.unavailable');
};

/**
 * Whether the whole Agent list is waiting on a reconnect: offline with no availability answer for the Agent, so every
 * card would repeat the same "Reconnect to check availability." line. The screen shows it once above the cards and
 * leaves the cards bare. A load error keeps its own per-card wording.
 */
export const isNewSessionAvailabilityOffline = ({
    agent,
    isConnected,
    isError,
}: {
    agent: { available: boolean } | undefined;
    isConnected: boolean;
    isError: boolean;
}): boolean => !isError && !agent && !isConnected;

/**
 * Plain wording for a Session create the Server explicitly refused, by error code. The Server's own message is
 * diagnostic text written for logs, so it never reaches this screen.
 */
const NEW_SESSION_REJECTION_MESSAGES: Readonly<Partial<Record<string, TranslationKey>>> = {
    CAPACITY: 'sessions.new.rejectedCapacity',
    CONFLICT: 'sessions.new.rejectedConflict',
    FORBIDDEN: 'sessions.new.rejectedForbidden',
    NOT_FOUND: 'sessions.new.rejectedNotFound',
    VALIDATION: 'sessions.new.rejectedValidation',
};

/**
 * The create state after `mobile.session.create` failed, from {@link MobileWriteFailure}: an explicit refusal or no
 * connection can be retried at once, while any other failure may already have created the Session.
 */
export const newSessionCreateFailure = (
    failure: MobileWriteFailure,
    t: Translate = translate,
): NewSessionCreateState => {
    switch (failure.kind) {
        case 'rejected': {
            const key = NEW_SESSION_REJECTION_MESSAGES[failure.code];
            return { kind: 'failed', message: t(key ?? 'sessions.new.rejectedGeneric') };
        }
        case 'offline':
            return { kind: 'failed', message: t('sessions.new.createOffline') };
        case 'unknown':
            return {
                kind: 'uncertain',
                checkedSessions: false,
                message: t('sessions.new.createUncertain'),
            };
    }
};
