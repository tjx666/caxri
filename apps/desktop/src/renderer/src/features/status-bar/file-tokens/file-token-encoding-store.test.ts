import { describe, expect, it } from 'vitest';

import {
    defaultFileTokenEncoding,
    nextPreferredEncoding,
    resolveFileTokenEncoding,
} from './file-token-encoding-store';

describe('file-token-encoding-store', () => {
    it('maps Session primary Agent kinds to their default tokenizer', () => {
        expect(defaultFileTokenEncoding('claude')).toBe('claude');
        expect(defaultFileTokenEncoding('codex')).toBe('openai');
        expect(defaultFileTokenEncoding('grok')).toBe('openai');
        expect(defaultFileTokenEncoding('shell')).toBe('openai');
        expect(defaultFileTokenEncoding(undefined)).toBe('openai');
    });

    it('prefers an explicit override over the Session default', () => {
        expect(resolveFileTokenEncoding(null, 'claude')).toBe('claude');
        expect(resolveFileTokenEncoding('openai', 'claude')).toBe('openai');
        expect(resolveFileTokenEncoding('claude', 'codex')).toBe('claude');
        expect(resolveFileTokenEncoding(null, undefined)).toBe('openai');
    });

    it('clears the override when toggling back to the Session default', () => {
        expect(nextPreferredEncoding('claude', 'claude')).toBe('openai');
        expect(nextPreferredEncoding('openai', 'claude')).toBeNull();
        expect(nextPreferredEncoding('openai', 'openai')).toBe('claude');
        expect(nextPreferredEncoding('claude', 'openai')).toBeNull();
    });
});
