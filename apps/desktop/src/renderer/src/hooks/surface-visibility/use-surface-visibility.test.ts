import { describe, expect, it } from 'vitest';

import { nextVisibilityGeneration } from './use-surface-visibility';

describe('nextVisibilityGeneration', () => {
    it('increments only on hidden-to-visible transitions', () => {
        const visible = { wasVisible: true, generation: 0 };
        expect(nextVisibilityGeneration(visible, true)).toBe(visible);

        const hidden = nextVisibilityGeneration(visible, false);
        expect(hidden).toEqual({ wasVisible: false, generation: 0 });
        expect(nextVisibilityGeneration(hidden, false)).toBe(hidden);

        const returned = nextVisibilityGeneration(hidden, true);
        expect(returned).toEqual({ wasVisible: true, generation: 1 });
    });
});
