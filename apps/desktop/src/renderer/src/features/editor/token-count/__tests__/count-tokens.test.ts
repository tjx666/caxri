import { describe, expect, it } from 'vitest';

import { countClaudeV48Tokens } from '../claude-codec';
import { countAllTokens } from '../count-tokens';
import { measureTextMetrics } from '../file-token-metrics';
import fixture from './claude-count-tokens.fixture.json';

describe('claude_v4_8 parity fixture', () => {
    const frame = fixture.encodings.claude_v4_8.frame;

    it('matches every claude_v4_8 case in the ctok reference fixture exactly', () => {
        const mismatches: string[] = [];
        for (const testCase of fixture.cases) {
            const actual = countClaudeV48Tokens(testCase.text);
            const expected = testCase.input_tokens.claude_v4_8 - frame;
            if (actual !== expected) {
                mismatches.push(`${testCase.name}: actual=${actual} expected=${expected}`);
            }
        }
        expect(mismatches).toEqual([]);
    });
});

describe('countAllTokens', () => {
    it('returns zero for empty text', () => {
        expect(countAllTokens('')).toEqual({ claude: 0, openai: 0 });
    });

    it('counts English, code, Markdown, CJK, emoji, and CRLF text accurately', () => {
        const samples = [
            'Hello, world!',
            'const answer: number = 42;\nexport default answer;\n',
            '# Heading\n\n- item one\n- item two\n',
            '你好，世界！这是精确的离线 Token 计数。',
            'Ship it 🚀👨‍👩‍👧‍👦🎉',
            'line one\r\nline two\r\n',
        ];
        for (const sample of samples) {
            const counts = countAllTokens(sample);
            expect(Number.isSafeInteger(counts.claude)).toBe(true);
            expect(Number.isSafeInteger(counts.openai)).toBe(true);
            expect(counts.claude).toBeGreaterThan(0);
            expect(counts.openai).toBeGreaterThan(0);
        }
    });

    it('treats model special token literals as ordinary text without throwing', () => {
        const specialLiterals = [
            '<|endoftext|>',
            '<|endofprompt|>',
            '<|fim_prefix|>abc<|fim_middle|>def<|fim_suffix|>',
            '<|im_start|>system\nhello<|im_end|>',
            '<antml:thinking>note</antml:thinking>',
        ];
        for (const literal of specialLiterals) {
            const counts = countAllTokens(literal);
            expect(counts.claude).toBeGreaterThan(0);
            expect(counts.openai).toBeGreaterThan(0);
        }
    });

    it('preserves trailing newlines for raw file counting', () => {
        const base = countAllTokens('hello');
        const withNewlines = countAllTokens('hello\n\n\n');
        expect(withNewlines.claude).toBeGreaterThanOrEqual(base.claude);
        expect(withNewlines.openai).toBeGreaterThan(base.openai);
    });

    it('matches the known reference counts used by statusbar-file-tokens E2E', () => {
        expect(
            countAllTokens(
                'Hello Caxri status bar token counter.\nLiteral marker: <|endoftext|>\n',
            ),
        ).toEqual({ claude: 29, openai: 19 });
        expect(countAllTokens('Hello Caxri status bar token counter.')).toEqual({
            claude: 14,
            openai: 9,
        });
        expect(
            countAllTokens(
                'Hello Caxri status bar token counter. extra words\nLiteral marker: <|endoftext|>\n',
            ),
        ).toEqual({ claude: 32, openai: 22 });
    });
});

describe('measureTextMetrics', () => {
    const encoder = new TextEncoder();

    it('handles empty text matching Monaco line count', () => {
        expect(measureTextMetrics('')).toEqual({ characters: 0, lines: 1, utf8Bytes: 0 });
    });

    it('matches TextEncoder byte lengths across ASCII, CJK, CRLF, and surrogate pairs', () => {
        const cases: Array<{ text: string; lines: number }> = [
            { text: 'single line', lines: 1 },
            { text: 'line 1\n', lines: 2 },
            { text: 'line 1\r\nline 2\rline 3\n', lines: 4 },
            { text: '中文测试\n第二行', lines: 2 },
            { text: 'emoji 🚀 and bmp ✓', lines: 1 },
            { text: 'café résumé', lines: 1 },
        ];
        for (const { text, lines } of cases) {
            expect(measureTextMetrics(text)).toEqual({
                characters: text.length,
                lines,
                utf8Bytes: encoder.encode(text).byteLength,
            });
        }
    });
});
