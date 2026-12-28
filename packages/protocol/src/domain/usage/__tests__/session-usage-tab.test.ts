import { describe, expect, it } from 'vitest';

import { isVirtualEditorTabPath, virtualEditorTabScheme } from '../../virtual-tabs.js';
import {
    isSessionUsageTabPath,
    parseSessionUsageTab,
    sessionUsageTabPath,
} from '../session-usage-tab.js';

describe('sessionUsageTab', () => {
    it('round-trips ordinary and URL-unsafe session IDs', () => {
        for (const sessionId of ['session-1', 'abc:123?x=1#y', '会话 ID']) {
            const path = sessionUsageTabPath(sessionId);
            expect(isSessionUsageTabPath(path)).toBe(true);
            expect(parseSessionUsageTab(path)).toEqual({ sessionId });
            expect(virtualEditorTabScheme(path)).toBe('sessionUsage');
            expect(isVirtualEditorTabPath(path)).toBe(true);
        }
    });

    it('rejects empty, malformed, multi-segment, and unrelated paths', () => {
        for (const path of [
            'caxri-session-usage://',
            'caxri-session-usage://a/b',
            'caxri-session-usage://%E0%A4%A',
            'caxri-usage://workbench',
            '/repo/src/index.ts',
        ]) {
            expect(parseSessionUsageTab(path)).toBeUndefined();
            expect(isSessionUsageTabPath(path)).toBe(false);
        }
    });
});
