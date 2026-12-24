import '../../styles/browser-auth-hud.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { applyLanguagePreference } from '../../i18n';
import { installRendererErrorReporter } from '../../renderer-error-reporter';
import { RendererRoot } from '../../renderer-root';
import { processExplorerLocaleFromSearch } from '../process-explorer/process-explorer-locale';
import { BrowserAuthHudRoot } from './browser-auth-hud-root';

installRendererErrorReporter((kind) => globalThis.browserAuthHud.reportError(kind));
applyLanguagePreference(processExplorerLocaleFromSearch(location.search));
globalThis.browserAuthHud.onLanguageChanged(applyLanguagePreference);

async function applyInitialLanguage(): Promise<void> {
    try {
        applyLanguagePreference(await globalThis.browserAuthHud.language());
    } catch {
        // Keep the locale from the entry query parameter or system language.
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

void applyInitialLanguage().then(render);
