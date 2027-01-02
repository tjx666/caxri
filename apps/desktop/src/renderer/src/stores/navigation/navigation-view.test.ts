import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    isPrimaryWorkbenchWindow,
    resetNavigationFocusMemoryForTests,
    useNavigationViewStore,
} from './navigation-view';

describe('isPrimaryWorkbenchWindow', () => {
    it('treats the main window key and unset bootstrap key as primary', () => {
        expect(isPrimaryWorkbenchWindow('main')).toBe(true);
        expect(isPrimaryWorkbenchWindow(undefined)).toBe(true);
    });

    it('excludes tear-off secondary window keys from hosting the Navigation Rail', () => {
        expect(isPrimaryWorkbenchWindow('win-1')).toBe(false);
        expect(isPrimaryWorkbenchWindow('win-abc-123')).toBe(false);
    });
});

describe('useNavigationViewStore', () => {
    beforeEach(() => {
        resetNavigationFocusMemoryForTests();
        useNavigationViewStore.setState({ activeView: 'chat', previousView: 'chat' });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('tracks transitions between Chat, Bot, and Settings and remembers the previous non-Settings view', () => {
        useNavigationViewStore.getState().activateView('bot');
        expect(useNavigationViewStore.getState()).toMatchObject({
            activeView: 'bot',
            previousView: 'chat',
        });

        useNavigationViewStore.getState().activateView('settings');
        expect(useNavigationViewStore.getState()).toMatchObject({
            activeView: 'settings',
            previousView: 'bot',
        });

        useNavigationViewStore.getState().returnFromSettings();
        expect(useNavigationViewStore.getState()).toMatchObject({
            activeView: 'bot',
            previousView: 'bot',
        });

        useNavigationViewStore.getState().activateView('accounts');
        useNavigationViewStore.getState().activateView('settings');
        useNavigationViewStore.getState().returnFromSettings();
        expect(useNavigationViewStore.getState()).toMatchObject({
            activeView: 'accounts',
            previousView: 'accounts',
        });
    });

    it('is a no-op when activating the already-active view or returning while outside Settings', () => {
        const before = useNavigationViewStore.getState();
        before.activateView('chat');
        before.returnFromSettings();

        expect(useNavigationViewStore.getState().activeView).toBe('chat');
    });

    it('blurs a focused element inside a keep-alive view on leave and restores it on return', () => {
        class FakeHTMLElement {
            isConnected = true;
            blurred = false;
            focused = false;

            constructor(private readonly view: string) {}

            closest(selector: string): this | null {
                if (selector.includes('[hidden]')) return null;
                if (selector.includes(`[data-navigation-view="${this.view}"]`)) return this;
                return null;
            }

            blur(): void {
                this.blurred = true;
            }

            focus(): void {
                this.focused = true;
            }
        }

        const chatInput = new FakeHTMLElement('chat');
        const fakeDocument = {
            body: {},
            activeElement: chatInput as unknown,
        };
        const frames: Array<() => void> = [];
        vi.stubGlobal('HTMLElement', FakeHTMLElement);
        vi.stubGlobal('document', fakeDocument);
        vi.stubGlobal('requestAnimationFrame', (callback: () => void) => {
            frames.push(callback);
            return frames.length;
        });

        useNavigationViewStore.getState().activateView('settings');
        expect(chatInput.blurred).toBe(true);

        // Simulate focus cleared to body when leaving Settings back to Chat.
        fakeDocument.activeElement = fakeDocument.body;
        useNavigationViewStore.getState().returnFromSettings({ restoreFocus: true });
        expect(frames).toHaveLength(1);
        frames[0]();
        expect(chatInput.focused).toBe(true);
    });
});
