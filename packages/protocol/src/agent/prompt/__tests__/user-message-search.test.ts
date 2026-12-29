import { describe, expect, it } from 'vitest';

import { snippetSegments } from '../../../domain/session-search.js';
import {
    filterUserMessageMarks,
    MAX_USER_MESSAGE_SEARCH_TEXT_LENGTH,
    normalizeUserMessageSearchText,
    tokenizeUserMessageQuery,
    userMessageSearchSnippet,
} from '../user-message-search.js';

describe('tokenizeUserMessageQuery', () => {
    it('splits whitespace-separated terms and deduplicates case-insensitively', () => {
        expect(tokenizeUserMessageQuery('  Alpha   BETA alpha  部署 ')).toEqual([
            'Alpha',
            'BETA',
            '部署',
        ]);
        expect(tokenizeUserMessageQuery(' '.repeat(3))).toEqual([]);
    });
});

describe('normalizeUserMessageSearchText', () => {
    it('collapses newlines and repeated spaces and caps oversized pastes', () => {
        expect(normalizeUserMessageSearchText('  line one\n\t line   two  ')).toBe(
            'line one line two',
        );
        const huge = 'a'.repeat(MAX_USER_MESSAGE_SEARCH_TEXT_LENGTH + 500);
        expect(normalizeUserMessageSearchText(huge)).toHaveLength(
            MAX_USER_MESSAGE_SEARCH_TEXT_LENGTH,
        );
    });
});

describe('userMessageSearchSnippet', () => {
    it('matches all space-separated terms in any order, case-insensitively, and highlights them', () => {
        const snippet = userMessageSearchSnippet(
            'Fix the flaky CI build on macOS runners',
            'macos FLAKY',
            120,
        );
        expect(snippet).not.toBeNull();
        expect(snippetSegments(snippet!)).toEqual([
            { text: 'Fix the ', isMatch: false },
            { text: 'flaky', isMatch: true },
            { text: ' CI build on ', isMatch: false },
            { text: 'macOS', isMatch: true },
            { text: ' runners', isMatch: false },
        ]);
    });

    it('returns null when any term is missing', () => {
        expect(userMessageSearchSnippet('Fix the flaky build', 'flaky mobile', 120)).toBeNull();
    });

    it('treats regex metacharacters in the query as literal text', () => {
        const snippet = userMessageSearchSnippet(
            'Call foo(bar) [v1.2] now',
            'foo(bar) [v1.2]',
            120,
        );
        expect(snippet).not.toBeNull();
        expect(snippetSegments(snippet!).filter((segment) => segment.isMatch)).toEqual([
            { text: 'foo(bar)', isMatch: true },
            { text: '[v1.2]', isMatch: true },
        ]);
    });

    it('centers the snippet around a late match beyond the preview cutoff', () => {
        const longMessage = `${'intro '.repeat(35)}targetKeyword appears deep in the prompt ${'tail '.repeat(25)}`;
        const snippet = userMessageSearchSnippet(longMessage, 'targetKeyword', 80);
        expect(snippet).not.toBeNull();
        expect(snippet!.text.startsWith('…')).toBe(true);
        expect(snippet!.text.endsWith('…')).toBe(true);
        expect(snippet!.text.length).toBeLessThanOrEqual(80);
        const matched = snippetSegments(snippet!).filter((segment) => segment.isMatch);
        expect(matched).toEqual([{ text: 'targetKeyword', isMatch: true }]);
    });

    it('merges overlapping token highlights cleanly', () => {
        const snippet = userMessageSearchSnippet('abcdef', 'abcd cdef', 80);
        expect(snippet).toEqual({ text: 'abcdef', highlights: [[0, 6]] });
    });

    it('supports CJK text and never splits surrogate pairs when truncating', () => {
        const text = `${'前文'.repeat(30)}🚀关键字测试${'后文'.repeat(30)}`;
        const snippet = userMessageSearchSnippet(text, '关键字', 40);
        expect(snippet).not.toBeNull();
        expect(snippet!.text).toContain('关键字');
        // No lone surrogate code units in the truncated snippet.
        expect(/[\uD800-\uDFFF]/u.test(snippet!.text)).toBe(false);
    });
});

describe('filterUserMessageMarks', () => {
    const marks = [
        {
            id: 'u1',
            preview: 'Short start…',
            searchText: 'Short start followed by hidden tail keyword',
        },
        { id: 'u2', preview: 'Another message', searchText: 'Another message about tests' },
        { id: 'u3', preview: '', searchText: '' },
    ];

    it('searches full searchText beyond preview and uses fallbackLabel for attachment-only marks', () => {
        const tailHits = filterUserMessageMarks(marks, 'hidden tail', { maxLength: 60 });
        expect(tailHits.map((hit) => hit.mark.id)).toEqual(['u1']);
        expect(tailHits[0].snippet.text).toContain('hidden tail');

        const attachmentHits = filterUserMessageMarks(marks, '附件', {
            fallbackLabel: '附件',
            maxLength: 60,
        });
        expect(attachmentHits.map((hit) => hit.mark.id)).toEqual(['u3']);
        expect(attachmentHits[0].snippet).toEqual({ text: '附件', highlights: [[0, 2]] });
    });

    it('returns all marks without highlights when query is blank', () => {
        const all = filterUserMessageMarks(marks, ' '.repeat(3), { fallbackLabel: 'Attachments' });
        expect(all.map((item) => item.mark.id)).toEqual(['u1', 'u2', 'u3']);
        expect(all[2].snippet).toEqual({ text: 'Attachments', highlights: [] });
    });
});
