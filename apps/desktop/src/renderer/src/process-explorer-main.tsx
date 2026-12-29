import './styles/process-explorer.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { ProcessExplorerRoot } from './features/process-explorer/process-explorer-root';
import { applyLanguagePreference, windowLocaleFromSearch } from './i18n';
import { applyCssTheme } from './lib/theme-css';
import { observeWindowActive } from './lib/window-active';
import { installRendererErrorReporter } from './renderer-error-reporter';
import { RendererRoot } from './renderer-root';

installRendererErrorReporter((kind) => globalThis.processExplorer.reportError(kind));
observeWindowActive();
// Before the first render, so the window opens in the Workbench's `workbench.language` instead of the system language.
applyLanguagePreference(windowLocaleFromSearch(location.search));

/**
 * This window loads no Workbench snapshot, so the `workbench.language` setting comes over its own bridge: read once
 * before the first render, so the window never paints in the system language first, then on every settings change Main
 * relays. A failed read leaves the system language the locale store started from.
 */
async function applyInitialLanguage(): Promise<void> {
    try {
        applyLanguagePreference(await globalThis.processExplorer.language());
    } catch {
        // Keep the system language.
    }
}

/**
 * Loads the active theme tokens before the first paint so the window never flashes default colors first. A failed read
 * leaves the stylesheet's fallbacks.
 */
async function applyInitialTheme(): Promise<void> {
    try {
        applyCssTheme(await globalThis.processExplorer.theme());
    } catch {
        // Keep the fallbacks.
    }
}

globalThis.processExplorer.onLanguageChanged(applyLanguagePreference);
globalThis.processExplorer.onThemeChanged(applyCssTheme);
void Promise.all([applyInitialLanguage(), applyInitialTheme()]).then(render);

function render(): void {
    createRoot(document.querySelector('#root')!).render(
        <StrictMode>
            <RendererRoot
                withQuery={false}
                boundary={{
                    titleKey: 'core.errorBoundary.processExplorer.title',
                    descriptionKey: 'core.errorBoundary.processExplorer.description',
                    reloadLabelKey: 'core.errorBoundary.processExplorer.reload',
                    logScope: 'Process Explorer',
                }}
            >
                <ProcessExplorerRoot />
            </RendererRoot>
        </StrictMode>,
    );
}
