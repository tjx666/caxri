import { isAgentContextTabPath } from './agent-tabs/context-tab.js';
import { isAgentDelegationTabPath } from './agent-tabs/delegation-tab.js';
import { isAgentSideChatTabPath } from './agent-tabs/side-chat-tab.js';
import { isAgentStatusTabPath } from './agent-tabs/status-tab.js';
import { isAgentTaskTabPath } from './agent-tabs/task-tab.js';
import { isAgentTurnReviewTabPath } from './agent-tabs/turn-review-tab.js';
import { isAgentTranscriptTabPath } from './agent-transcript.js';
import { isUntitledEditorTabPath } from './editor/untitled.js';
import { isExternalEditorTabPath } from './external-editor-tab.js';
import { isFilePreviewTabPath } from './file-preview.js';
import { isGitDiffTabPath } from './git-diff.js';
import { isSessionUsageTabPath } from './usage/session-usage-tab.js';
import { isUsageTabPath } from './usage-tab.js';

const ENVIRONMENT_TAB_PATH = 'caxri-environment://workbench';

/**
 * Stable virtual path for the global Environment page.
 */
export function environmentTabPath(): string {
    return ENVIRONMENT_TAB_PATH;
}

function isEnvironmentTabPath(path: string): boolean {
    return path === ENVIRONMENT_TAB_PATH;
}

/**
 * Predicate per virtual editor tab scheme, keyed by scheme. The `Record` type is the exhaustiveness check: adding a
 * name to `VirtualEditorTabScheme` without a predicate here fails typecheck, and so does a Renderer descriptor table
 * keyed by the same union. Schemes are mutually exclusive, so lookup order does not matter.
 */
const virtualEditorTabMatchers = {
    gitDiff: isGitDiffTabPath,
    agentTranscript: isAgentTranscriptTabPath,
    agentTask: isAgentTaskTabPath,
    agentTurnReview: isAgentTurnReviewTabPath,
    agentStatus: isAgentStatusTabPath,
    agentContext: isAgentContextTabPath,
    agentSideChat: isAgentSideChatTabPath,
    agentDelegation: isAgentDelegationTabPath,
    environment: isEnvironmentTabPath,
    external: isExternalEditorTabPath,
    filePreview: isFilePreviewTabPath,
    untitled: isUntitledEditorTabPath,
    usage: isUsageTabPath,
    sessionUsage: isSessionUsageTabPath,
} as const satisfies Record<string, (path: string) => boolean>;

/**
 * Every editor tab scheme that names a virtual surface instead of a Project file.
 */
export type VirtualEditorTabScheme = keyof typeof virtualEditorTabMatchers;

/**
 * All virtual tab schemes, for tests and tables that must enumerate them.
 */
export const virtualEditorTabSchemes = Object.keys(
    virtualEditorTabMatchers,
) as readonly VirtualEditorTabScheme[];

/**
 * The virtual scheme a tab path belongs to, or `undefined` for a Project file path.
 */
export function virtualEditorTabScheme(path: string): VirtualEditorTabScheme | undefined {
    return virtualEditorTabSchemes.find((scheme) => virtualEditorTabMatchers[scheme](path));
}

/**
 * Editor tab paths that name a virtual surface instead of a Project file. Virtual tabs are never read or written
 * through `files.*` and keep their encoded path across file renames. Save and dirty-close confirmation skip them,
 * except an external document, which saves through Main's `externalDocument.write` instead, and an untitled buffer,
 * which saves through Main's `editor.saveUntitled` Save As dialog. Every new virtual tab scheme is registered in
 * `virtualEditorTabMatchers` so all of those guards stay in one place.
 */
export function isVirtualEditorTabPath(path: string): boolean {
    return virtualEditorTabScheme(path) !== undefined;
}
