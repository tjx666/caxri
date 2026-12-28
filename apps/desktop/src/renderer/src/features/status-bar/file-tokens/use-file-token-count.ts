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

export interface FileTokenReading {
    counts: FileTokenCounts;
    metrics: FileTextMetrics;
    selectedCharacters: number;
    selectedCounts: FileTokenCounts | undefined;
}

function parseSelectionRange(range: string, contentLength: number): [number, number] | undefined {
    if (range === '') return undefined;
    const separator = range.indexOf(':');
    if (separator === -1) return undefined;
    const start = Number(range.slice(0, separator));
    const end = Number(range.slice(separator + 1));
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start) {
        return undefined;
    }
    if (end > contentLength) return undefined;
    return [start, end];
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

function resolveSelectedCounts(
    documentKey: string,
    selectionKey: string | undefined,
    content: string,
    selectionState: SelectionCountState | undefined,
): FileTokenCounts | undefined {
    if (
        selectionKey === undefined ||
        selectionState?.documentKey !== documentKey ||
        selectionState.selectionKey !== selectionKey ||
        selectionState.content !== content
    ) {
        return undefined;
    }
    return selectionState.counts;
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
    selectionRange: string,
    selectionKey: string | undefined,
    isEligible: boolean,
): SelectionCountState | undefined {
    const [selectionState, setSelectionState] = useState<SelectionCountState | undefined>();

    useEffect(() => {
        if (!isEligible || content === undefined || selectionKey === undefined) return;
        const range = parseSelectionRange(selectionRange, content.length);
        if (!range) return;
        const selectedText = content.slice(range[0], range[1]);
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
    }, [content, documentKey, isEligible, selectionKey, selectionRange]);

    return selectionState;
}

/**
 * Tracks exact offline Claude and OpenAI token counts for the active editor document and its current selection inside a
 * lazy Web Worker.
 *
 * Subscribes only to the primitive document content and a serialized selection offset pair so moving a collapsed cursor
 * never re-renders this chip.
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
    const selectionRange = useEditorStatusStore((state) => {
        const status = state.statuses[documentKey];
        if (!status || status.selectedCharacters <= 0) return '';
        return `${status.selectionStartOffset}:${status.selectionEndOffset}`;
    });

    const isEligible = content !== undefined && content.length <= MAX_TOKEN_COUNT_CHARS;
    const parsedSelection = isEligible
        ? parseSelectionRange(selectionRange, content.length)
        : undefined;
    const selectionKey =
        isEligible && parsedSelection ? `${selectionRange}:${content.length}` : undefined;

    const documentState = useDocumentTokenState(documentKey, content, isEligible);
    const selectionState = useSelectionTokenState(
        documentKey,
        content,
        selectionRange,
        selectionKey,
        isEligible,
    );
    const metrics = useMemo(
        () => (isEligible ? measureTextMetrics(content) : undefined),
        [content, isEligible],
    );

    if (!isEligible || !metrics) return undefined;
    const counts = resolveDocumentCounts(documentKey, content, documentState);
    if (!counts) return undefined;
    const selectedCounts = resolveSelectedCounts(
        documentKey,
        selectionKey,
        content,
        selectionState,
    );
    const selectedCharacters = parsedSelection ? parsedSelection[1] - parsedSelection[0] : 0;
    return { counts, metrics, selectedCharacters, selectedCounts };
}
