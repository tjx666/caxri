import { useEffect, useMemo, useRef, useState } from 'react';

import {
    readSessionDocument,
    sessionViewScope,
    useSessionViewStore,
} from '../../../stores/session-view';
import { editorStatusKey, useEditorStatusStore } from '../../editor/editor-status';
import {
    peekCachedFileTokenCounts,
    peekLastFileTokenCounts,
    requestFileTokenCounts,
} from '../../editor/token-count/file-token-count-client';
import type { FileTextMetrics, FileTokenCounts } from '../../editor/token-count/file-token-metrics';
import {
    MAX_TOKEN_COUNT_CHARS,
    measureTextMetrics,
} from '../../editor/token-count/file-token-metrics';

const EDIT_DEBOUNCE_MS = 250;
const SELECTION_DEBOUNCE_MS = 120;
const ZERO_COUNTS: FileTokenCounts = { claude: 0, openai: 0 };

interface DocumentCountState {
    documentKey: string;
    counts: FileTokenCounts;
}

interface SelectionCountState {
    documentKey: string;
    selectionKey: string;
    content: string;
    counts: FileTokenCounts;
}

export interface ParsedSelectionSnapshot {
    startOffset: number;
    endOffset: number;
    selectedCharacters: number;
    selectedLines: number | undefined;
}

interface FileTokenCountedReading {
    status: 'ready';
    counts: FileTokenCounts;
    isSelectionPending: boolean;
    metrics: FileTextMetrics;
    selectedCharacters: number;
    selectedCounts: FileTokenCounts | undefined;
    selectedLines: number | undefined;
}

interface FileTokenSkippedReading {
    status: 'skipped';
    skippedReason: 'too-large';
    metrics: FileTextMetrics;
    selectedCharacters: number;
    selectedLines: number | undefined;
}

export type FileTokenReading = FileTokenCountedReading | FileTokenSkippedReading;

/**
 * Parses the serialized `startOffset:endOffset:startLine:endLine` selection string, validating bounds against the
 * current document length and deriving inclusive selected line count.
 */
export function parseSelectionSnapshot(
    snapshot: string,
    contentLength: number,
): ParsedSelectionSnapshot | undefined {
    if (snapshot === '') return undefined;
    const parts = snapshot.split(':');
    if (parts.length !== 4) return undefined;
    const [startOffset, endOffset, startLine, endLine] = parts.map(Number);
    if (
        !Number.isSafeInteger(startOffset) ||
        !Number.isSafeInteger(endOffset) ||
        startOffset < 0 ||
        endOffset <= startOffset ||
        endOffset > contentLength
    ) {
        return undefined;
    }
    const selectedLines =
        Number.isSafeInteger(startLine) &&
        Number.isSafeInteger(endLine) &&
        startLine >= 1 &&
        endLine >= startLine
            ? endLine - startLine + 1
            : undefined;
    return {
        startOffset,
        endOffset,
        selectedCharacters: endOffset - startOffset,
        selectedLines,
    };
}

function resolveDocumentCounts(
    documentKey: string,
    content: string,
    documentState: DocumentCountState | undefined,
): FileTokenCounts | undefined {
    if (content.length === 0) return ZERO_COUNTS;
    const cached = peekCachedFileTokenCounts(documentKey, content);
    if (cached) return cached;
    if (documentState?.documentKey === documentKey) return documentState.counts;
    return peekLastFileTokenCounts(documentKey);
}

/**
 * Resolves the exact selection token counts only when the cached Worker result matches the exact current document,
 * selection span, and text. When a selection is active but still debouncing or tokenizing, returns `isSelectionPending`
 * instead of reusing a stale count from an earlier range.
 */
export function resolveSelectedTokenState(
    documentKey: string,
    selectionKey: string | undefined,
    content: string,
    selectionState: SelectionCountState | undefined,
): { isSelectionPending: boolean; selectedCounts: FileTokenCounts | undefined } {
    if (selectionKey === undefined) {
        return { isSelectionPending: false, selectedCounts: undefined };
    }
    if (
        selectionState?.documentKey === documentKey &&
        selectionState.selectionKey === selectionKey &&
        selectionState.content === content
    ) {
        return { isSelectionPending: false, selectedCounts: selectionState.counts };
    }
    return { isSelectionPending: true, selectedCounts: undefined };
}

function useDocumentTokenState(
    documentKey: string,
    content: string | undefined,
    isEligible: boolean,
): DocumentCountState | undefined {
    const [documentState, setDocumentState] = useState<DocumentCountState | undefined>();
    const lastDocumentKeyReference = useRef<string | undefined>(undefined);

    useEffect(() => {
        const isTabSwitch = lastDocumentKeyReference.current !== documentKey;
        lastDocumentKeyReference.current = documentKey;
        if (!isEligible || content === undefined || content.length === 0) return;
        if (peekCachedFileTokenCounts(documentKey, content) !== undefined) return;
        let isCancelled = false;
        const timer = setTimeout(
            () => {
                void requestFileTokenCounts(content, documentKey).then((counts) => {
                    if (isCancelled || !counts) return;
                    setDocumentState({ documentKey, counts });
                });
            },
            isTabSwitch ? 0 : EDIT_DEBOUNCE_MS,
        );
        return () => {
            isCancelled = true;
            clearTimeout(timer);
        };
    }, [content, documentKey, isEligible]);

    return documentState;
}

function useSelectionTokenState(
    documentKey: string,
    content: string | undefined,
    parsedSelection: ParsedSelectionSnapshot | undefined,
    selectionKey: string | undefined,
    isEligible: boolean,
): SelectionCountState | undefined {
    const [selectionState, setSelectionState] = useState<SelectionCountState | undefined>();
    const startOffset = parsedSelection?.startOffset;
    const endOffset = parsedSelection?.endOffset;

    useEffect(() => {
        if (
            !isEligible ||
            content === undefined ||
            selectionKey === undefined ||
            startOffset === undefined ||
            endOffset === undefined
        ) {
            return;
        }
        const selectedText = content.slice(startOffset, endOffset);
        if (selectedText.length === 0 || selectedText.length > MAX_TOKEN_COUNT_CHARS) return;
        let isCancelled = false;
        const timer = setTimeout(() => {
            void requestFileTokenCounts(selectedText).then((counts) => {
                if (isCancelled || !counts) return;
                setSelectionState({ documentKey, selectionKey, content, counts });
            });
        }, SELECTION_DEBOUNCE_MS);
        return () => {
            isCancelled = true;
            clearTimeout(timer);
        };
    }, [content, documentKey, endOffset, isEligible, selectionKey, startOffset]);

    return selectionState;
}

/**
 * Tracks exact offline Claude and OpenAI token counts for the active editor document and its current selection inside a
 * lazy Web Worker, or reports a `skipped` reading when the file exceeds `MAX_TOKEN_COUNT_CHARS`.
 *
 * Subscribes only to the primitive document content and a serialized selection offset/line tuple so moving a collapsed
 * cursor never re-renders this chip.
 */
export function useFileTokenCount(
    sessionId: string,
    path: string,
    workbenchRootProjectId: string,
): FileTokenReading | undefined {
    const scope = sessionViewScope(sessionId, workbenchRootProjectId);
    const documentKey = editorStatusKey(scope, path);
    const content = useSessionViewStore(
        (state): string | undefined => readSessionDocument(state.documents, scope, path)?.content,
    );
    const selectionSnapshot = useEditorStatusStore((state) => {
        const status = state.statuses[documentKey];
        if (!status || status.selectedCharacters <= 0) return '';
        return `${status.selectionStartOffset}:${status.selectionEndOffset}:${status.selectionStartLine}:${status.selectionEndLine}`;
    });

    const isTooLarge = content !== undefined && content.length > MAX_TOKEN_COUNT_CHARS;
    const isEligible = content !== undefined && !isTooLarge;
    const parsedSelection =
        content === undefined
            ? undefined
            : parseSelectionSnapshot(selectionSnapshot, content.length);
    const selectionKey =
        isEligible && parsedSelection
            ? `${parsedSelection.startOffset}:${parsedSelection.endOffset}:${content.length}`
            : undefined;

    const documentState = useDocumentTokenState(documentKey, content, isEligible);
    const selectionState = useSelectionTokenState(
        documentKey,
        content,
        parsedSelection,
        selectionKey,
        isEligible,
    );
    const metrics = useMemo(
        () => (content === undefined ? undefined : measureTextMetrics(content)),
        [content],
    );

    if (content === undefined || !metrics) return undefined;
    const selectedCharacters = parsedSelection?.selectedCharacters ?? 0;
    const selectedLines = parsedSelection?.selectedLines;
    if (isTooLarge) {
        return {
            status: 'skipped',
            skippedReason: 'too-large',
            metrics,
            selectedCharacters,
            selectedLines,
        };
    }
    const counts = resolveDocumentCounts(documentKey, content, documentState);
    if (!counts) return undefined;
    const { isSelectionPending, selectedCounts } = resolveSelectedTokenState(
        documentKey,
        selectionKey,
        content,
        selectionState,
    );
    return {
        status: 'ready',
        counts,
        isSelectionPending,
        metrics,
        selectedCharacters,
        selectedCounts,
        selectedLines,
    };
}
