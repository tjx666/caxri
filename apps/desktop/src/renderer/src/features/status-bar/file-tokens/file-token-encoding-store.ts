import type { TerminalKind } from '@caxri/protocol';

import { createStore } from '../../../lib/store';
import type { FileTokenEncoding } from '../../editor/token-count/file-token-metrics';

interface FileTokenEncodingState {
    /**
     * Explicit user override set by clicking the status-bar token count chip. `null` follows the active Session's
     * primary Agent provider automatically.
     */
    preferredEncoding: FileTokenEncoding | null;
    toggleEncoding(current: FileTokenEncoding, sessionDefault: FileTokenEncoding): void;
}

/**
 * Default tokenizer for a Session's primary Agent provider: Claude uses `claude_v4_8`; Codex and every other provider
 * (or a Session with no Agent) use OpenAI `o200k_base`.
 */
export function defaultFileTokenEncoding(
    primaryAgentKind: TerminalKind | undefined,
): FileTokenEncoding {
    return primaryAgentKind === 'claude' ? 'claude' : 'openai';
}

/**
 * Resolves the active display encoding from an optional manual override and the Session default.
 */
export function resolveFileTokenEncoding(
    preferred: FileTokenEncoding | null,
    primaryAgentKind: TerminalKind | undefined,
): FileTokenEncoding {
    return preferred ?? defaultFileTokenEncoding(primaryAgentKind);
}

/**
 * Next encoding when toggling, returning `null` (auto-follow) whenever the toggle lands back on the active Session's
 * default encoding.
 */
export function nextPreferredEncoding(
    current: FileTokenEncoding,
    sessionDefault: FileTokenEncoding,
): FileTokenEncoding | null {
    const next: FileTokenEncoding = current === 'claude' ? 'openai' : 'claude';
    return next === sessionDefault ? null : next;
}

export const useFileTokenEncodingStore = createStore<FileTokenEncodingState>(
    'file-token-encoding',
    (set) => ({
        preferredEncoding: null,
        toggleEncoding(current, sessionDefault) {
            set({ preferredEncoding: nextPreferredEncoding(current, sessionDefault) });
        },
    }),
);
