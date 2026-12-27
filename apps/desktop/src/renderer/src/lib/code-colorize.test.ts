import { describe, expect, it, vi } from 'vitest';

import { codeLanguageName, colorizeCode, peekColorizedCode } from './code-colorize';

const themeState = { key: 'dark' };

const colorize = vi.fn<(code: string, languageId: string) => Promise<string>>((code) =>
    Promise.resolve(`<div><span class="mtk1">${code}</span></div>`),
);

vi.mock('./monaco', () => ({
    monaco: {
        editor: { colorize: (code: string, languageId: string) => colorize(code, languageId) },
        languages: {
            getLanguages: () => [
                { id: 'json', aliases: ['JSON', 'json'], extensions: ['.json'] },
                { id: 'typescript', aliases: ['TypeScript', 'ts'], extensions: ['.ts'] },
            ],
        },
    },
}));

vi.mock('./editor-theme', () => ({
    appliedEditorThemeKey: () => themeState.key,
    applyEditorTheme: vi.fn(),
}));

describe('code fence colorizing', () => {
    it.each(['jsonc', 'JSON5'])('paints a %s fence with the JSON tokenizer', async (fence) => {
        const code = `{ /* ${fence} */ "a": 1 }`;
        await expect(colorizeCode(code, fence, undefined)).resolves.toContain('mtk1');
        expect(colorize).toHaveBeenLastCalledWith(code, 'json');
    });

    it('labels a JSON dialect by its own name, not as plain JSON', async () => {
        await expect(codeLanguageName('jsonc')).resolves.toBe('JSONC');
        await expect(codeLanguageName('json')).resolves.toBe('JSON');
    });

    it('leaves an unknown fence and an inherited object key uncolored', async () => {
        await expect(colorizeCode('x', 'constructor', undefined)).resolves.toBeUndefined();
        await expect(codeLanguageName('constructor')).resolves.toBeUndefined();
    });

    it('returns cached markup synchronously only when the active theme matches', async () => {
        themeState.key = 'dark';
        const code = 'const value = 1;';
        expect(peekColorizedCode(code, 'ts')).toBeUndefined();

        await colorizeCode(code, 'ts', undefined);
        expect(peekColorizedCode(code, 'ts')).toEqual({
            html: `<div><span class="mtk1">${code}</span></div>`,
            languageName: 'TypeScript',
        });

        themeState.key = 'light';
        expect(peekColorizedCode(code, 'ts')).toBeUndefined();
        themeState.key = 'dark';
    });

    it('strips only the trailing line break appended by Monaco colorize', async () => {
        const code = 'const a = 1;\nconst b = 2;';
        colorize.mockResolvedValueOnce(
            '<span><span class="mtk1">const a = 1;</span></span><br/><span><span class="mtk1">const b = 2;</span></span><br/>',
        );

        const expected =
            '<span><span class="mtk1">const a = 1;</span></span><br/><span><span class="mtk1">const b = 2;</span></span>';
        await expect(colorizeCode(code, 'ts', undefined)).resolves.toBe(expected);
        expect(peekColorizedCode(code, 'ts')).toEqual({
            html: expected,
            languageName: 'TypeScript',
        });
    });
});
