import { describe, expect, it } from 'vitest';

import { isTurnEnded } from '../../../chat-provider';
import { claudeExactTurnRefusal } from '../prompt-queue';

describe('claudeExactTurnRefusal', () => {
    it('lets a redirect into the running turn go out', () => {
        expect(
            claudeExactTurnRefusal({ activeTurnId: 'turn-1' }, { exactTurnId: 'turn-1' }),
        ).toBeUndefined();
        expect(claudeExactTurnRefusal({ activeTurnId: 'turn-1' }, undefined)).toBeUndefined();
    });

    it('reports a finished or replaced turn as ended', () => {
        expect(isTurnEnded(claudeExactTurnRefusal({}, { exactTurnId: 'turn-1' }))).toBe(true);
        expect(
            isTurnEnded(
                claudeExactTurnRefusal({ activeTurnId: 'turn-2' }, { exactTurnId: 'turn-1' }),
            ),
        ).toBe(true);
    });
});
