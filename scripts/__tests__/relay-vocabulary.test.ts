import { describe, expect, it } from 'vitest';

/**
 * GLOSSARY.md names the rendezvous service "Relay" and lists "relay server" among its aliases to avoid. This guard
 * keeps that alias out of the English product copy a user reads: Desktop and Mobile English locales, the protocol's
 * setting titles and descriptions, and CLI help. It is a narrow denylist on that copy only; contributor research notes
 * about other products' relay servers are out of scope.
 */
const productCopy = {
    ...import.meta.glob<string>('../../apps/desktop/src/renderer/src/i18n/locales/en/**/*.ts', {
        eager: true,
        import: 'default',
        query: '?raw',
    }),
    ...import.meta.glob<string>('../../apps/mobile/src/i18n/locales/en/**/*.ts', {
        eager: true,
        import: 'default',
        query: '?raw',
    }),
    ...import.meta.glob<string>('../../packages/protocol/src/configuration/*.ts', {
        eager: true,
        import: 'default',
        query: '?raw',
    }),
    ...import.meta.glob<string>(['../../apps/cli/src/**/*.ts', '!**/__tests__/**'], {
        eager: true,
        import: 'default',
        query: '?raw',
    }),
};

describe('Relay vocabulary', () => {
    it('scans the English product copy it guards', () => {
        const paths = Object.keys(productCopy);
        expect(paths.some((path) => path.includes('/locales/en/settings-catalog.ts'))).toBe(true);
        expect(paths.some((path) => path.endsWith('/configuration/settings-spec.ts'))).toBe(true);
        expect(paths.some((path) => path.includes('/apps/cli/src/'))).toBe(true);
    });

    it('never calls the Relay a "relay server" in product copy', () => {
        const offenders = Object.entries(productCopy)
            .filter(([, source]) => /\brelay servers?\b/iu.test(source))
            .map(([path]) => path);
        expect(offenders, 'GLOSSARY.md: say "Relay", not "relay server"').toEqual([]);
    });
});
