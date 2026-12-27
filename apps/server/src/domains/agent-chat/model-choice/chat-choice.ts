import type { AgentChatModelRequest, AgentProvider } from '@caxri/protocol';
import { agentChatDefaultsProviders, resolveAgentChatModelChange } from '@caxri/protocol';
import { logEventCatalog } from '@caxri/system';

import { requireChatTerminal } from '../chat-launch';
import type { AgentChatProviderSession } from '../chat-provider';
import { chatStateStore } from '../chat-state-store';
import type { ChatState, ChatStates } from '../chat-states';
import type { AgentChatServiceOptions } from '../service-options';
import type { AgentChatDefaultChoice } from './stored-choice';
import {
    defaultChatChoiceRequest,
    hasChatChoice,
    nextChatChoice,
    restorableChatChoice,
} from './stored-choice';

/**
 * What applying a Chat's model choice needs from the service that owns the Chat.
 */
export interface ChatChoiceHost {
    options: Pick<AgentChatServiceOptions, 'database' | 'defaults' | 'logger'>;
    states: Pick<ChatStates, 'apply'>;
}

type ChatChoiceSession = Pick<AgentChatProviderSession, 'configure'>;

/**
 * The global default of an Agent whose config file Caxri reads; empty for one without such a default.
 */
async function resolveDefaults(
    options: ChatChoiceHost['options'],
    provider: AgentProvider,
): Promise<AgentChatDefaultChoice> {
    const defaultsProvider = agentChatDefaultsProviders.find((candidate) => candidate === provider);
    return defaultsProvider ? ((await options.defaults?.resolve(defaultsProvider)) ?? {}) : {};
}

/**
 * Agents that ignore their own config file's default when a Chat opens, so the Chat applies it itself: `agy acp` starts
 * every session on Antigravity's built-in model whatever `settings.json` names.
 */
const appliesDefaultAtStart = new Set<AgentProvider>(['antigravity']);

const choiceKeys = (request: AgentChatModelRequest): string =>
    Object.keys(request)
        .toSorted((left, right) => left.localeCompare(right))
        .join(',');

/**
 * Applies a model picker switch to the running provider and remembers it as the Chat's own choice, so the Chat comes
 * back on it after a restart, an idle suspension, or a crash. Only the Chat changes: the Agent's global default lives
 * in its config file and is edited from Settings.
 */
export async function switchChatChoice(
    { options, states }: ChatChoiceHost,
    terminalId: string,
    session: ChatChoiceSession,
    state: ChatState,
    request: AgentChatModelRequest,
): Promise<void> {
    const config = resolveAgentChatModelChange(state.projection.snapshot, request);
    if (Object.keys(config).length === 0 || !session.configure) return;
    await session.configure(config);
    const store = chatStateStore(options.database);
    store.setChoice(terminalId, nextChatChoice(store.choice(terminalId), request, config));
    states.apply(terminalId, [{ op: 'state', state: { customChoice: true } }]);
}

/**
 * Puts the Chat back on its Agent's global default (the picker's ↺) and forgets its own choice. The choice is cleared
 * only once the provider took the default, so a failed reset leaves the Chat as it was.
 */
export async function resetChatChoice(
    { options, states }: ChatChoiceHost,
    terminalId: string,
    session: ChatChoiceSession,
    state: ChatState,
): Promise<void> {
    const { logger } = options;
    const { provider } = requireChatTerminal(options.database, terminalId);
    let keys = '';
    try {
        const defaults = await resolveDefaults(options, provider);
        const request = defaultChatChoiceRequest(state.projection.snapshot, defaults);
        keys = choiceKeys(request);
        if (hasChatChoice(request) && session.configure)
            await session.configure(
                resolveAgentChatModelChange(state.projection.snapshot, request),
            );
    } catch (error) {
        logger.write('warn', logEventCatalog.agentChat.choiceApplied, {
            fields: {
                terminalId,
                provider,
                trigger: 'reset',
                outcome: 'failed',
                keys,
                dropped: '',
            },
        });
        throw error;
    }
    chatStateStore(options.database).setChoice(terminalId, {});
    states.apply(terminalId, [{ op: 'state', state: { customChoice: null } }]);
    logger.write('info', logEventCatalog.agentChat.choiceApplied, {
        fields: {
            terminalId,
            provider,
            trigger: 'reset',
            outcome: keys ? 'applied' : 'unchanged',
            keys,
            dropped: '',
        },
    });
}

/**
 * Re-applies a Chat's own choice once its provider started, before the Chat reports ready, so the first turn after a
 * restart already runs on it. Each key is checked against what the provider offers now; a key it no longer accepts is
 * skipped but kept, so a model that is only briefly unlisted comes back on a later start. Never fails the start: the
 * worst case is a Chat on the global default, which the picker shows. An Agent that ignores its config file's default
 * gets that default applied first, with `launchChoice` (the model and effort this launch named, such as an Agent
 * delegation binding's selection) layered over it.
 */
export async function restoreChatChoice(
    { options, states }: ChatChoiceHost,
    terminalId: string,
    provider: AgentProvider,
    session: ChatChoiceSession,
    state: ChatState,
    launchChoice: AgentChatDefaultChoice = {},
): Promise<void> {
    const { logger } = options;
    options.defaults?.observeModels(provider, state.projection.snapshot.models);
    const stored = chatStateStore(options.database).choice(terminalId);
    const log = (outcome: string, keys: string, dropped: string) =>
        logger.write(
            outcome === 'failed' ? 'warn' : 'info',
            logEventCatalog.agentChat.choiceApplied,
            {
                fields: { terminalId, provider, trigger: 'start', outcome, keys, dropped },
            },
        );
    // The Chat's own choice is layered over the default, as over a config file the provider read itself. For
    // providers that ignore their config file at start, merge both into one `configure` call so startup pays one
    // round trip instead of two.
    if (appliesDefaultAtStart.has(provider)) {
        if (!hasChatChoice(stored)) {
            await applyStartDefault(options, terminalId, provider, session, state, launchChoice);
            return;
        }
        states.apply(terminalId, [{ op: 'state', state: { customChoice: true } }]);
        if (!session.configure) return;
        const { snapshot } = state.projection;
        const restorable = restorableChatChoice(snapshot, stored);
        if (!restorable) {
            log('deferred', '', '');
            await applyStartDefault(options, terminalId, provider, session, state, launchChoice);
            return;
        }
        const droppedSet = new Set(restorable.dropped);
        const dropped = restorable.dropped
            .toSorted((left, right) => left.localeCompare(right))
            .join(',');
        let defaults: AgentChatDefaultChoice = {};
        try {
            defaults = startDefaultChoice(
                await resolveStartDefaults(options, provider, launchChoice),
                launchChoice,
            );
        } catch {
            // Keep applying the Chat's own choice even when reading the global default file fails.
        }
        const hasValidStoredModel = stored.model !== undefined && !droppedSet.has('model');
        const hasValidStoredEffort = stored.effort !== undefined && !droppedSet.has('effort');
        const merged: AgentChatDefaultChoice = {
            model: hasValidStoredModel ? stored.model : defaults.model,
            // Layer the Chat's choice over the global default just like the two-step path; `defaultChatChoiceRequest`
            // falls back to the target model's `defaultEffort` when `defaults.effort` is unsupported.
            effort: hasValidStoredEffort ? stored.effort : defaults.effort,
            ultracode:
                stored.ultracode !== undefined && !droppedSet.has('ultracode')
                    ? stored.ultracode
                    : defaults.ultracode,
            fast:
                stored.fast !== undefined && !droppedSet.has('fast') ? stored.fast : defaults.fast,
        };
        const mergedRequest = defaultChatChoiceRequest(snapshot, merged);
        const keys = choiceKeys(mergedRequest);
        if (!hasChatChoice(mergedRequest)) {
            log('unchanged', '', dropped);
            return;
        }
        try {
            await session.configure(resolveAgentChatModelChange(snapshot, mergedRequest));
            log('applied', keys, dropped);
        } catch {
            log('failed', keys, dropped);
            await applyStartDefault(options, terminalId, provider, session, state, launchChoice);
        }
        return;
    }
    const { snapshot } = state.projection;
    if (!hasChatChoice(stored)) return;
    states.apply(terminalId, [{ op: 'state', state: { customChoice: true } }]);
    if (!session.configure) return;
    const restorable = restorableChatChoice(snapshot, stored);
    if (!restorable) {
        log('deferred', '', '');
        return;
    }
    const keys = choiceKeys(restorable.request);
    const dropped = restorable.dropped
        .toSorted((left, right) => left.localeCompare(right))
        .join(',');
    if (!hasChatChoice(restorable.request)) {
        log('unchanged', '', dropped);
        return;
    }
    try {
        await session.configure(resolveAgentChatModelChange(snapshot, restorable.request));
        log('applied', keys, dropped);
    } catch {
        log('failed', keys, dropped);
    }
}

/**
 * The default a starting Chat applies: the launch's own model and effort over the global default. A launch that names a
 * model replaces the default's effort too, since that effort was chosen for another model.
 */
function startDefaultChoice(
    defaults: AgentChatDefaultChoice,
    launchChoice: AgentChatDefaultChoice,
): AgentChatDefaultChoice {
    const base = launchChoice.model === undefined ? defaults : { ...defaults, effort: undefined };
    return { ...base, ...launchChoice };
}

/**
 * The global default, or none when the launch named its own choice and the config file cannot be read: a broken config
 * file must not cost the Chat the model its launch named.
 */
async function resolveStartDefaults(
    options: ChatChoiceHost['options'],
    provider: AgentProvider,
    launchChoice: AgentChatDefaultChoice,
): Promise<AgentChatDefaultChoice> {
    try {
        return await resolveDefaults(options, provider);
    } catch (error) {
        if (hasChatChoice(launchChoice)) return {};
        throw error;
    }
}

/**
 * Puts a Chat with no choice of its own on its Agent's global default once it started, for an Agent that starts on its
 * built-in model whatever its config file names, or on the model and effort its launch named (`launchChoice`): `agy
 * acp` takes neither as a flag, so a delegation bound to a model would otherwise run on the global default. Never fails
 * the start: a Chat left on the built-in model is what the picker shows.
 */
async function applyStartDefault(
    options: ChatChoiceHost['options'],
    terminalId: string,
    provider: AgentProvider,
    session: ChatChoiceSession,
    state: ChatState,
    launchChoice: AgentChatDefaultChoice,
): Promise<void> {
    if (!session.configure) return;
    const { snapshot } = state.projection;
    let keys = '';
    let outcome = 'unchanged';
    try {
        const request = defaultChatChoiceRequest(
            snapshot,
            startDefaultChoice(
                await resolveStartDefaults(options, provider, launchChoice),
                launchChoice,
            ),
        );
        keys = choiceKeys(request);
        if (hasChatChoice(request)) {
            await session.configure(resolveAgentChatModelChange(snapshot, request));
            outcome = 'applied';
        }
    } catch {
        outcome = 'failed';
    }
    options.logger.write(
        outcome === 'failed' ? 'warn' : 'info',
        logEventCatalog.agentChat.choiceApplied,
        {
            fields: {
                terminalId,
                provider,
                trigger: hasChatChoice(launchChoice) ? 'launch' : 'default',
                outcome,
                keys,
                dropped: '',
            },
        },
    );
}
