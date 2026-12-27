import { useEffect, useState } from 'react';

import { translate } from '../../../i18n';
import { describeFailureKey } from '../../../stores/toasts';
import { areTerminalFontsLoaded, loadTerminalFonts } from '../terminal-fonts';
import { onError } from '../terminal-pane-support';

/**
 * Ensures bundled Terminal fonts are loaded before xterm measures cells, starting already-ready on subsequent mounts
 * once the first load completed.
 */
export function useTerminalFonts(): { fontsReady: boolean } {
    const [fontsReady, setFontsReady] = useState(areTerminalFontsLoaded);

    useEffect(() => {
        if (areTerminalFontsLoaded()) return;
        let isCanceled = false;
        const load = async (): Promise<void> => {
            try {
                await loadTerminalFonts();
            } catch (error) {
                onError(describeFailureKey(error, 'terminal.errors.fontsFailed', translate));
            }
            /**
             * A corrupt font must degrade to the system monospace stack instead of blocking the PTY. After the
             * try/catch rather than in a `finally`, which React Compiler cannot lower; the catch never rethrows.
             */
            if (!isCanceled) setFontsReady(true);
        };
        // Effects cannot be async themselves; the failure path above already reports the error.
        void load();
        return () => {
            isCanceled = true;
        };
    }, []);

    return { fontsReady };
}
