import '../../styles/browser-auth-hud.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { applyLanguagePreference, windowLocaleFromSearch } from '../../i18n';
import { applyCssTheme } from '../../lib/theme-css';
import { installRendererErrorReporter } from '../../renderer-error-reporter';
import { RendererRoot } from '../../renderer-root';
import { BrowserAuthHudRoot } from './browser-auth-hud-root';

installRendererErrorReporter((kind) => globalThis.browserAuthHud.reportError(kind));
applyLanguagePreference(windowLocaleFromSearch(location.search));
globalThis.browserAuthHud.onLanguageChanged(applyLanguagePreference);
globalThis.browserAuthHud.onThemeChanged(applyCssTheme);

async function applyInitialLanguage(): Promise<void> {
    try {
        applyLanguagePreference(await globalThis.browserAuthHud.language());
    } catch {
        // Keep the locale from the entry query parameter or system language.
    }
}

async function applyInitialTheme(): Promise<void> {
    try {
        applyCssTheme(await globalThis.browserAuthHud.theme());
    } catch {
        // Keep the stylesheet's default theme fallbacks.
    }
}

function render(): void {
    createRoot(document.querySelector('#root')!).render(
        <StrictMode>
            <RendererRoot
                withQuery={false}
                boundary={{
                    titleKey: 'core.errorBoundary.browserAuthHud.title',
                    descriptionKey: 'core.errorBoundary.browserAuthHud.description',
                    reloadLabelKey: 'core.errorBoundary.browserAuthHud.reload',
                    logScope: 'Browser Auth HUD',
                }}
            >
                <BrowserAuthHudRoot />
            </RendererRoot>
        </StrictMode>,
    );
}

void Promise.all([applyInitialLanguage(), applyInitialTheme()]).then(render);
