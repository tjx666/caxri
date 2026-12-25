import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
    app: { getPath: () => '/tmp', on: vi.fn() },
    BrowserWindow: { getAllWindows: () => [] },
    Menu: { buildFromTemplate: vi.fn() },
    nativeImage: { createEmpty: vi.fn() },
    Tray: class {},
}));

import { isMenuBarTrackedWindow } from '../electron-menu-bar';

describe('isMenuBarTrackedWindow', () => {
    it('tracks live focusable windows and ignores destroyed or non-focusable overlays', () => {
        expect(isMenuBarTrackedWindow({ isDestroyed: () => false, isFocusable: () => true })).toBe(
            true,
        );
        expect(isMenuBarTrackedWindow({ isDestroyed: () => false, isFocusable: () => false })).toBe(
            false,
        );
        expect(isMenuBarTrackedWindow({ isDestroyed: () => true, isFocusable: () => true })).toBe(
            false,
        );
    });
});
