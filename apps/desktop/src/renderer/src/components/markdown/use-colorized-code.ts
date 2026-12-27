import { useEffect, useState } from 'react';

import { codeLanguageName, colorizeCode, peekColorizedCode } from '../../lib/code-colorize';
import { useTheme } from '../../stores/selectors';

interface ColorizedCode {
    html?: string;
    /**
     * Monaco's display name for the language, such as `TypeScript` for a `ts` fence.
     */
    languageName?: string;
}

/**
 * The editor-colored markup for a fenced block and its language's display name, each `undefined` until it is ready,
 * while `isEnabled` is false, or when the fence names no language Monaco knows. A block still streaming passes
 * `isEnabled: false`: re-tokenizing a growing block on every delta costs more than it shows, and it is painted once its
 * fence closes.
 */
export function useColorizedCode(
    code: string,
    language: string | undefined,
    isEnabled: boolean,
): ColorizedCode {
    const theme = useTheme();
    const key = `${language ?? ''}\0${code}`;
    const [painted, setPainted] = useState<({ key: string } & ColorizedCode) | undefined>(() => {
        if (!isEnabled || !language) return;
        const cached = peekColorizedCode(code, language);
        return cached ? { key, ...cached } : undefined;
    });
    const synchronousHit =
        isEnabled && language && painted?.key !== key
            ? peekColorizedCode(code, language)
            : undefined;
    useEffect(() => {
        if (!isEnabled || !language) return;
        let isCurrent = true;
        const paint = async (): Promise<void> => {
            try {
                const [html, languageName] = await Promise.all([
                    colorizeCode(code, language, theme),
                    codeLanguageName(language),
                ]);
                if (isCurrent) {
                    setPainted((previous) =>
                        previous?.key === key &&
                        previous.html === html &&
                        previous.languageName === languageName
                            ? previous
                            : { key, html, languageName },
                    );
                }
            } catch {
                // An unpaintable block keeps its plain-text rendering.
            }
        };
        void paint();
        return () => {
            isCurrent = false;
        };
    }, [code, isEnabled, key, language, theme]);
    if (painted?.key === key) return painted;
    return synchronousHit ?? {};
}
