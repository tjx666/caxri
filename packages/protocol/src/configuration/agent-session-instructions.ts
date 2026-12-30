import type { AppLocale } from './language-settings-spec.js';
import type { AppSettings } from './settings-schema.js';

/**
 * Caxri's built-in Session instructions: what an ordinary Agent needs to know to start work in another Session, added
 * to its context at launch: through the `UserPromptSubmit` hook in a Terminal, and through the system or developer
 * instructions in an Agent Chat.
 *
 * Without it an Agent only learns about the Caxri CLI when the `caxri-cli` skill happens to be installed, so asking it
 * to "open a new Session for this" ends in a background process the user cannot see (issue #2061). It also limits
 * Sessions to an explicit request: "batch these issues" once read as "parallelize" and filled the sidebar with Sessions
 * the user never asked for (issue #2612). Changes to another repository are the exception: they go to a Session in that
 * repository's Project, since only there do its own agent files and skills load (issue #3572). The last sentence names
 * the typed asks, so an Agent reaches for them without a separate dispatcher installed; `computer-use` and `x-search`
 * are opt-in through {@link COMPUTER_USE_DELEGATION_INSTRUCTION} and {@link X_SEARCH_DELEGATION_INSTRUCTION}. It stays a
 * short pointer: the version-matched guide behind `skills get` owns the commands, so this text never drifts from them.
 * It is never stored in settings, so every profile follows the installed version's text (issue #4058). Caxri Bot gets
 * its own workspace instructions instead.
 */
export const BUILT_IN_AGENT_SESSION_INSTRUCTIONS = `You are running inside Caxri, a desktop workbench that lists every Agent Session in the user's sidebar. Work in this repository stays in this Session: batching, parallelizing, or delegating it means subagents and workflows, not new Sessions. Create another Session for this repository only when the user asks for one; for an unrelated new task you may suggest one. Changes to another repository belong to a Session in that repository's Project, where its own agent files and skills apply; reading it for reference needs no Session. When another Session contributes to your current task, keep responsibility for following its result, even when you continue other work in parallel. Start and manage Sessions with the Caxri CLI, never a background process: run \`"$CAXRI_CLI" skills get caxri-cli --full\` and follow its "Start work in another Session" section. For a second opinion or a code review by another Agent, run \`"$CAXRI_CLI" agent delegate create --type second-opinion|review\` as its "Ask another Agent" section describes. Each Session owns its own branch, PRs, and user questions: never edit another Session's branch, adopt its PRs, or answer or relay its questions; route changes to it through Caxri.`;

/**
 * Chat-only guidance for publishing standalone `.html` visual cards instead of pasting raw HTML into reply prose. Kept
 * separate from {@link BUILT_IN_AGENT_SESSION_INSTRUCTIONS} so PTY hooks never receive instructions for a surface that
 * cannot mount inline cards.
 */
export const BUILT_IN_AGENT_CHAT_HTML_RENDER_INSTRUCTION = `When the user requests a visual report, chart, architecture diagram, or interactive prototype, or when one materially clarifies a complex result, write a standalone .html file and publish it with \`"$CAXRI_CLI" html render\` as described in the "Render HTML cards in Chat" section of \`"$CAXRI_CLI" skills get caxri-cli --full\`. Keep ordinary answers in Markdown and never paste HTML into the reply.`;

/**
 * Points an Agent at the `computer-use` delegate, added only when `agents.sessionInstructions.computerUse` is on. It is
 * off by default because an Agent cannot reliably tell whether a CLI it already has (such as `agent-desktop`) counts as
 * "computer-use tools of your own": naming the delegate made it hand signed-in browser or desktop work to another Agent
 * instead of driving it itself (issue #4238). The delegate type still works for an explicit ask either way. The
 * sentence is self-contained so it also reads correctly with the built-in instructions off.
 */
export const COMPUTER_USE_DELEGATION_INSTRUCTION = `To operate a signed-in browser or desktop app when you have no computer-use tools of your own, run \`"$CAXRI_CLI" agent delegate create --type computer-use\` as the "Ask another Agent" section of \`"$CAXRI_CLI" skills get caxri-cli --full\` describes.`;

/**
 * Points an Agent at the `x-search` delegate, added only when `agents.sessionInstructions.xSearch` is on. It is off by
 * default because an Agent told about it reached for X even when its own web search would answer. The delegate type
 * still works for an explicit ask either way, and the sentence reads correctly with the built-in instructions off.
 */
export const X_SEARCH_DELEGATION_INSTRUCTION = `For a live X (Twitter) search of posts, threads, accounts, or what people say about a topic, run \`"$CAXRI_CLI" agent delegate create --type x-search\` as the "Ask another Agent" section of \`"$CAXRI_CLI" skills get caxri-cli --full\` describes.`;

/**
 * Upper bound for `agents.sessionInstructions.custom`. Every launch pays for this text in context, and Codex reads hook
 * `additionalContext` as one entry, so a page of text is plenty.
 */
export const MAX_AGENT_SESSION_INSTRUCTIONS_LENGTH = 4_000;

/**
 * What the user chose to add to each Agent's context: Caxri's built-in instructions, the opt-in `computer-use` and
 * `x-search` pointers, and their own text appended after them, in any combination.
 */
export interface AgentSessionInstructionSettings {
    includeBuiltIn: boolean;
    /**
     * Adds {@link COMPUTER_USE_DELEGATION_INSTRUCTION}; off by default.
     */
    includeComputerUse: boolean;
    /**
     * Adds {@link X_SEARCH_DELEGATION_INSTRUCTION}; off by default.
     */
    includeXSearch: boolean;
    custom: string | null;
}

export function agentSessionInstructionSettings(
    settings: Pick<
        AppSettings,
        | 'agents.sessionInstructions.includeBuiltIn'
        | 'agents.sessionInstructions.computerUse'
        | 'agents.sessionInstructions.xSearch'
        | 'agents.sessionInstructions.custom'
    >,
): AgentSessionInstructionSettings {
    return {
        includeBuiltIn: settings['agents.sessionInstructions.includeBuiltIn'],
        includeComputerUse: settings['agents.sessionInstructions.computerUse'],
        includeXSearch: settings['agents.sessionInstructions.xSearch'],
        custom: settings['agents.sessionInstructions.custom'],
    };
}

/**
 * English names of each {@link AppLocale}, for an Agent that reads its instructions in English.
 */
const AGENT_LOCALE_NAMES: Record<AppLocale, string> = {
    'en': 'English',
    'zh-CN': 'Simplified Chinese',
};

/**
 * Names Caxri's interface language for the text an Agent writes for the user to read in Caxri. A delegated task file is
 * the new Session's first message, shown in the user's Chat; without this line an Agent wrote it in English, the
 * language of its code and agent files, while the rest of the page spoke the user's language.
 */
export function agentDisplayLanguageInstruction(locale: AppLocale): string {
    const name = AGENT_LOCALE_NAMES[locale];
    return `Caxri's interface language is ${name}. Write the task file and title of every Session you create in ${name}, since the new Session shows the task file as its first message; keep code, identifiers, paths, and commands as they are.`;
}

/**
 * The instructions to add to an Agent's context: the built-in text with {@link agentDisplayLanguageInstruction} for
 * `locale` when `includeBuiltIn` is on, the `computer-use` pointer when `includeComputerUse` is on, the `x-search`
 * pointer when `includeXSearch` is on, then the user's own text. The language line follows only the built-in text,
 * since it only matters to an Agent told how to start Sessions. `undefined` means there is nothing to add.
 */
export function agentSessionInstructions(
    settings: AgentSessionInstructionSettings,
    locale?: AppLocale,
    options?: { surface?: 'chat' | 'pty' },
): string | undefined {
    const parts: string[] = [];
    if (settings.includeBuiltIn) {
        parts.push(BUILT_IN_AGENT_SESSION_INSTRUCTIONS);
        if (options?.surface === 'chat') {
            parts.push(BUILT_IN_AGENT_CHAT_HTML_RENDER_INSTRUCTION);
        }
        if (locale) parts.push(agentDisplayLanguageInstruction(locale));
    }
    if (settings.includeComputerUse) parts.push(COMPUTER_USE_DELEGATION_INSTRUCTION);
    if (settings.includeXSearch) parts.push(X_SEARCH_DELEGATION_INSTRUCTION);
    const custom = settings.custom?.trim();
    if (custom) parts.push(custom);
    return parts.length > 0 ? parts.join('\n\n') : undefined;
}
