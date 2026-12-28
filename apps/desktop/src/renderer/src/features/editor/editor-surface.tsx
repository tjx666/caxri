import type { ReactNode } from 'react';
import {
    createElement,
    lazy,
    Suspense,
    useCallback,
    useEffect,
    useReducer,
    useSyncExternalStore,
} from 'react';

import type { VirtualEditorTabScheme } from '@caxri/protocol';
import {
    isExternalEditorTabPath,
    isUntitledEditorTabPath,
    parseAgentContextTab,
    parseAgentDelegationTab,
    parseAgentSideChatTab,
    parseAgentStatusTab,
    parseAgentTaskTab,
    parseAgentTranscriptTab,
    parseAgentTurnReviewTab,
    parseFilePreviewTab,
    parseGitDiffTab,
    parseSessionUsageTab,
    virtualEditorTabScheme,
} from '@caxri/protocol';
import { editorModelPath } from '@desktop-shared/editor-state';

import { LoadingSkeleton, LoadingSkeletonScope } from '../../components/loading-skeleton';
import { useResourceLoad } from '../../hooks/use-resource-load';
import { translate, useTranslation } from '../../i18n';
import { describeDocumentReadFailure } from '../../lib/document-read-failure';
import { useTheme } from '../../stores/selectors';
import { sessionViewScope, useDocument } from '../../stores/session-view';
import { usePaneViewSession } from '../workbench/pane-view-session';
import type { CodeEditorProperties } from './code-editor';
import { cacheDocument, changeDocument } from './document-commands';
import { documentLoadRecoveryAction, documentReadRecovery } from './document-load-recovery';
import { EditorErrorBoundary } from './editor-error-boundary';
import { EditorLoadFailure } from './editor-load-failure';
import {
    EDITOR_LOAD_FAILURE_REASON_KEY,
    editorLoadReducer,
    initialEditorLoadState,
} from './editor-load-state';
import { getLoadedCodeEditor, loadCodeEditor, subscribeLoadedCodeEditor } from './editor-loader';
import { editorStatusKey } from './editor-status';
import { FileEditorBreadcrumbs } from './file-editor-breadcrumbs';
import { autoSaveDocument } from './unsaved-editor-commands';
import { useUntitledEditor } from './untitled/use-untitled-editor';
import { virtualTabDescriptors } from './virtual-tab-descriptors';

const GitDiffEditor = lazy(async () => {
    const module = await import('./git/git-diff-editor');
    return { default: module.GitDiffEditor };
});

const AgentTranscriptEditor = lazy(async () => {
    const module = await import('./agent-transcript-editor');
    return { default: module.AgentTranscriptEditor };
});

/**
 * Lazy so a Session that never opens a subagent or background shell tab does not load the Chat timeline for it.
 */
const AgentChatTaskTab = lazy(async () => {
    const module = await import('../agent-chat/tasks/tab/agent-chat-task-tab');
    return { default: module.AgentChatTaskTab };
});

/**
 * Lazy for the same reason: only a turn review opened from a Chat needs it.
 */
const AgentChatTurnReviewTab = lazy(async () => {
    const module = await import('../agent-chat/turns/agent-chat-turn-review-tab');
    return { default: module.AgentChatTurnReviewTab };
});

const AgentStatusPage = lazy(async () => {
    const module = await import('../agent-status/agent-status-page');
    return { default: module.AgentStatusPage };
});

const AgentContextPage = lazy(async () => {
    const module = await import('../agent-chat/context/agent-context-page');
    return { default: module.AgentContextPage };
});

const AgentChatDelegationTab = lazy(async () => {
    const module = await import('../agent-chat/delegation/side-view/agent-chat-delegation-tab');
    return { default: module.AgentChatDelegationTab };
});

const AgentChatSideChatTab = lazy(async () => {
    const module = await import('../agent-chat/side-chat/agent-chat-side-chat-tab');
    return { default: module.AgentChatSideChatTab };
});

/**
 * Lazy because a preview pulls in the Markdown engine, the sanitizer, and (on the first diagram) Mermaid. A Session
 * that never opens one must not pay for any of it.
 */
const PreviewSurface = lazy(async () => {
    const module = await import('../preview/preview-surface');
    return { default: module.PreviewSurface };
});

/**
 * Lazy so a Session that never opens the Usage report does not load its charts.
 */
const UsageWorkbenchPage = lazy(async () => {
    const module = await import('../usage/usage-workbench-page');
    return { default: module.UsageWorkbenchPage };
});

const SessionUsagePage = lazy(async () => {
    const module = await import('../usage/session/session-usage-page');
    return { default: module.SessionUsagePage };
});

const EnvironmentWorkbenchPage = lazy(async () => {
    const module = await import('../environment-monitor/environment-workbench-page');
    return { default: module.EnvironmentWorkbenchPage };
});

const emptyWorkClassName =
    'empty-work flex h-full flex-col items-center justify-center gap-3 text-muted';

function LoadedCodeEditor(properties: CodeEditorProperties) {
    const { t } = useTranslation();
    const CodeEditor = useSyncExternalStore(
        subscribeLoadedCodeEditor,
        getLoadedCodeEditor,
        getLoadedCodeEditor,
    );
    const [moduleLoad, dispatchModuleLoad] = useReducer(editorLoadReducer, initialEditorLoadState);
    const attempt = moduleLoad.attempt;
    useEffect(() => {
        let isDisposed = false;
        // Fire-and-forget: the outcome is reported through the reducer rather than awaited. A failed dynamic import
        // leaves `CodeEditor` unset, so without this the "Loading editor…" fallback stayed on screen forever.
        void loadCodeEditor().catch(() => {
            // Only the failure is recorded: success arrives through the `getLoadedCodeEditor` subscription above, which
            // renders the editor before this state is ever consulted.
            if (!isDisposed)
                dispatchModuleLoad({
                    type: 'failed',
                    attempt,
                    reason: translate(EDITOR_LOAD_FAILURE_REASON_KEY),
                    tone: 'failed',
                });
        });
        return () => {
            isDisposed = true;
        };
    }, [attempt]);
    if (CodeEditor) return createElement(CodeEditor, properties);
    if (moduleLoad.status === 'failed')
        return (
            <EditorLoadFailure
                actionLabel={t('editor.load.reloadWindow')}
                reason={moduleLoad.reason}
                onAction={() => {
                    // A missing or stale asset is re-requested by the reload, and nothing is lost: durable workbench
                    // state lives in the Server, which is why `error-boundary.tsx` offers the same recovery.
                    location.reload();
                }}
            />
        );
    return <LoadingSkeleton variant="document" label={t('editor.load.loadingEditor')} />;
}

/**
 * Renders the focused editor tab. A tab whose content is not cached (restored from a previous run, or evicted by the
 * document cache cap) reads it on demand instead of being closed.
 */
function FileEditorSurface({ paneId, path }: { paneId: string; path: string }) {
    const { t } = useTranslation();
    const session = usePaneViewSession();
    const sessionId = session?.id;
    const scope = session
        ? sessionViewScope(session.id, session.workbenchRootProjectId)
        : undefined;
    const theme = useTheme();
    const document = useDocument(sessionId, path, session?.workbenchRootProjectId);
    const isExternal = isExternalEditorTabPath(path);
    const isUntitled = isUntitledEditorTabPath(path);
    const languageCandidates = useUntitledEditor(session, scope, path, document);
    const load = useCallback(
        () => (sessionId ? cacheDocument(sessionId, path) : Promise.resolve(undefined)),
        [path, sessionId],
    );
    const { failure, retry } = useResourceLoad({
        target: `${scope ?? ''}\u{0}${path}`,
        enabled: Boolean(sessionId && !document && !isExternal && !isUntitled),
        load,
    });
    const autoSave = useCallback(() => {
        if (sessionId) autoSaveDocument(sessionId, path);
    }, [path, sessionId]);
    /**
     * Leaving a document without blurring the editor also counts as a focus change: a tab switched by keyboard swaps
     * the model under a focused widget, and a Session switch unmounts the pane. Closing a dirty tab already resolved
     * Save or Don't Save before this runs and evicted a discarded buffer, so this never overrides that choice.
     */
    useEffect(() => autoSave, [autoSave]);

    if (!session || !scope || !theme) return null;
    if (!document) {
        if (isExternal)
            return <div className={emptyWorkClassName}>{t('editor.load.externalUnavailable')}</div>;
        if (failure)
            return (
                <EditorLoadFailure
                    {...describeDocumentReadFailure(failure.error, t)}
                    {...documentLoadRecoveryAction(
                        documentReadRecovery(failure.error),
                        path,
                        retry,
                        t,
                    )}
                />
            );
        return <LoadingSkeleton variant="document" label={t('editor.load.loadingFile')} />;
    }
    return (
        <div className="flex h-full min-h-0 flex-col">
            {!isUntitled && (
                <FileEditorBreadcrumbs
                    paneId={paneId}
                    path={path}
                    displayPath={document.displayPath}
                    isExternal={isExternal}
                    readOnly={document.readOnly}
                />
            )}
            <div className="min-h-0 flex-1">
                <LoadedCodeEditor
                    editorInstanceId={paneId}
                    path={editorModelPath(scope, path)}
                    statusKey={editorStatusKey(scope, path)}
                    value={document.content}
                    theme={theme}
                    readOnly={document.readOnly}
                    languageCandidates={languageCandidates}
                    onChange={(content) =>
                        changeDocument(
                            session.id,
                            session.workbenchRootProjectId,
                            path,
                            content ?? '',
                        )
                    }
                    onBlur={autoSave}
                />
            </div>
        </div>
    );
}

/**
 * One loading scope per pane: opening a file reads it and then waits for the editor module, and those two placeholders
 * must read as one wait rather than a skeleton, a blank frame, and a second skeleton.
 */
export function EditorSurface({ paneId, path }: { paneId: string; path: string }) {
    return (
        <LoadingSkeletonScope>
            <EditorErrorBoundary resetKey={path}>
                <EditorSurfaceContent paneId={paneId} path={path} />
            </EditorErrorBoundary>
        </LoadingSkeletonScope>
    );
}

/**
 * The surface each virtual tab scheme renders. Keyed by the protocol's scheme union, so a scheme without a surface
 * fails typecheck; its Suspense placeholder is declared beside its label and icon in `virtualTabDescriptors`.
 */
const VIRTUAL_TAB_SURFACES: Record<
    VirtualEditorTabScheme,
    (properties: { paneId: string; path: string }) => ReactNode
> = {
    gitDiff: ({ paneId, path }) => {
        const tab = parseGitDiffTab(path);
        /*
         * Keyed per diff resource so switching between two diff tabs in one pane remounts the editor instead
         * of re-pointing a live one. `@monaco-editor/react`'s DiffEditor swaps a changed model path only on
         * the inner editors, but Monaco's `DiffEditorWidget.getModel()` still answers with the pair it was
         * mounted with, so the wrapper's `original` update effect writes the new tab's original text into
         * the previous tab's model and the diff keeps being computed against that stale pair.
         */
        return tab && <GitDiffEditor key={path} paneId={paneId} tab={tab} tabPath={path} />;
    },
    agentTranscript: ({ path }) => {
        const tab = parseAgentTranscriptTab(path);
        return tab && <AgentTranscriptEditor key={tab.terminalId} tab={tab} />;
    },
    agentTask: ({ path }) => {
        const tab = parseAgentTaskTab(path);
        return tab && <AgentChatTaskTab key={path} tab={tab} />;
    },
    agentTurnReview: ({ path }) => {
        const tab = parseAgentTurnReviewTab(path);
        return tab && <AgentChatTurnReviewTab key={path} tab={tab} />;
    },
    agentStatus: ({ path }) => {
        const tab = parseAgentStatusTab(path);
        return tab && <AgentStatusPage key={path} terminalId={tab.terminalId} />;
    },
    agentContext: ({ path }) => {
        const tab = parseAgentContextTab(path);
        return tab && <AgentContextPage key={path} terminalId={tab.terminalId} />;
    },
    agentSideChat: ({ path }) => {
        const tab = parseAgentSideChatTab(path);
        return tab && <AgentChatSideChatTab key={path} tab={tab} />;
    },
    agentDelegation: ({ path }) => {
        const tab = parseAgentDelegationTab(path);
        return tab && <AgentChatDelegationTab key={path} terminalId={tab.terminalId} />;
    },
    environment: () => <EnvironmentWorkbenchPage />,
    external: ({ paneId, path }) => <FileEditorSurface paneId={paneId} path={path} />,
    untitled: ({ paneId, path }) => <FileEditorSurface paneId={paneId} path={path} />,
    filePreview: ({ paneId, path }) => {
        const tab = parseFilePreviewTab(path);
        return tab && <PreviewSurface key={tab.path} paneId={paneId} tab={tab} />;
    },
    usage: () => <UsageWorkbenchPage />,
    sessionUsage: ({ path }) => {
        const tab = parseSessionUsageTab(path);
        return tab && <SessionUsagePage key={tab.sessionId} sessionId={tab.sessionId} />;
    },
};

function EditorSurfaceContent({ paneId, path }: { paneId: string; path: string }) {
    const { t } = useTranslation();
    const scheme = virtualEditorTabScheme(path);
    if (!scheme) return <FileEditorSurface paneId={paneId} path={path} />;
    const surface = VIRTUAL_TAB_SURFACES[scheme]({ paneId, path });
    const loading = virtualTabDescriptors[scheme].loading;
    if (!loading) return surface;
    return (
        <Suspense
            fallback={<LoadingSkeleton variant={loading.variant} label={t(loading.labelKey)} />}
        >
            {surface}
        </Suspense>
    );
}
