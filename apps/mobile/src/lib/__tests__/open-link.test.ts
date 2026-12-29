import { router } from 'expo-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DUPLICATE_LINK_TAP_COOLDOWN_MS } from '../../features/browser/browser-url';
import { openLink } from '../open-link';

vi.mock('expo-router', () => ({ router: { push: vi.fn() } }));
vi.mock('react-native', () => ({ Alert: { alert: vi.fn() }, Linking: { openURL: vi.fn() } }));

afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
});

describe('openLink', () => {
    it('shows a web page in the in-app browser', () => {
        const navigate = vi.fn();
        const openExternal = vi.fn(() => Promise.resolve());
        openLink('https://example.com/pull/1', { navigate, openExternal });
        expect(navigate).toHaveBeenCalledWith('https://example.com/pull/1');
        expect(openExternal).not.toHaveBeenCalled();
    });

    it('suppresses duplicate rapid taps on the same URL while allowing distinct URLs', () => {
        let now = 10_000;
        vi.spyOn(Date, 'now').mockImplementation(() => now);

        openLink('https://example.com/docs');
        openLink('https://example.com/docs');
        expect(router.push).toHaveBeenCalledTimes(1);

        openLink('https://example.com/other');
        expect(router.push).toHaveBeenCalledTimes(2);

        now += DUPLICATE_LINK_TAP_COOLDOWN_MS;
        openLink('https://example.com/other');
        expect(router.push).toHaveBeenCalledTimes(3);
    });

    it('hands any other scheme to the system', () => {
        const navigate = vi.fn();
        const openExternal = vi.fn(() => Promise.resolve());
        openLink('mailto:someone@example.com', { navigate, openExternal });
        expect(openExternal).toHaveBeenCalledWith('mailto:someone@example.com');
        expect(navigate).not.toHaveBeenCalled();
    });
});
