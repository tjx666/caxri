import { router } from 'expo-router';

import { DUPLICATE_LINK_TAP_COOLDOWN_MS, linkTarget } from '../features/browser/browser-url';
import { openExternalLink } from './open-external-link';

const navigationGuard: { last?: { at: number; url: string } } = {};

const defaultNavigate = (target: string): void => {
    const now = Date.now();
    const previous = navigationGuard.last;
    if (previous?.url === target && now - previous.at < DUPLICATE_LINK_TAP_COOLDOWN_MS) return;
    navigationGuard.last = { at: now, url: target };
    router.push({ params: { url: target }, pathname: '/browser' });
};

/**
 * Opens a link the way the reader expects in Caxri: a web page in the in-app browser, which slides over the current
 * screen and returns to the same place when closed, and any other scheme in the app the system assigns. Every link the
 * phone renders goes through here so the two never diverge. `navigate` and `openExternal` exist for tests.
 */
export const openLink = (
    url: string,
    {
        navigate = defaultNavigate,
        openExternal = openExternalLink,
    }: {
        navigate?: (target: string) => void;
        openExternal?: (target: string) => Promise<void>;
    } = {},
): void => {
    if (linkTarget(url) === 'inApp') {
        navigate(url);
        return;
    }
    void openExternal(url);
};
