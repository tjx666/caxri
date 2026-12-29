import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * `index.ts` files that must stay thin public barrels (see the `source-layout` skill): every top-level statement is a
 * re-export from a named module, so implementation never accumulates in an entry point that neighbours copy.
 * `import.meta.glob` with `query: '?raw'` keeps `check --test` and `vitest related` wired to every guarded barrel
 * without crossing `caxri/architecture-boundaries` package-export imports. Add a barrel here when its implementation
 * moves out; do not exempt one by removing it.
 */
const THIN_BARREL_PATHS = [
    'apps/server/src/domains/git/index.ts',
    'apps/server/src/domains/config/index.ts',
    'apps/server/src/domains/project-status/index.ts',
    'apps/server/src/domains/theme/index.ts',
    'apps/server/src/domains/agents/providers/claude/index.ts',
    'apps/server/src/domains/agents/providers/codex/index.ts',
    'packages/extension-api/src/index.ts',
] as const;

const thinBarrelSources = import.meta.glob<string>(
    [
        '../../apps/server/src/domains/git/index.ts',
        '../../apps/server/src/domains/config/index.ts',
        '../../apps/server/src/domains/project-status/index.ts',
        '../../apps/server/src/domains/theme/index.ts',
        '../../apps/server/src/domains/agents/providers/claude/index.ts',
        '../../apps/server/src/domains/agents/providers/codex/index.ts',
        '../../packages/extension-api/src/index.ts',
    ],
    {
        eager: true,
        import: 'default',
        query: '?raw',
    },
);

/**
 * Describes each top-level statement that is not `export ... from '<module>'`.
 */
function findNonReExportStatements(path: string, source: string): string[] {
    const sourceFile = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
    return sourceFile.statements
        .filter(
            (statement) =>
                !ts.isExportDeclaration(statement) || statement.moduleSpecifier === undefined,
        )
        .map((statement) => {
            const { line } = sourceFile.getLineAndCharacterOfPosition(statement.getStart());
            return `${path}:${line + 1} ${statement.getText().split('\n', 1)[0]}`;
        });
}

describe('thin barrel index files', () => {
    it('detects implementation and local exports in a barrel', () => {
        const source = [
            "import { a } from './a';",
            "export { b } from './b';",
            'export const c = 1;',
            'export { a };',
            'function d() {}',
        ].join('\n');
        expect(findNonReExportStatements('x.ts', source)).toEqual([
            "x.ts:1 import { a } from './a';",
            'x.ts:3 export const c = 1;',
            'x.ts:4 export { a };',
            'x.ts:5 function d() {}',
        ]);
    });

    it.each(THIN_BARREL_PATHS)('%s contains only re-exports', (relativePath) => {
        const source = thinBarrelSources[`../../${relativePath}`];
        expect(source, relativePath).toBeTypeOf('string');
        expect(findNonReExportStatements(relativePath, source)).toEqual([]);
    });
});
