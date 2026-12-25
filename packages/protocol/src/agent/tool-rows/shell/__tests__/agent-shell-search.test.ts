import { describe, expect, it } from 'vitest';

import { describeAgentTool } from '../../../agent-tool-presentation';

const describeShell = (summary: string) => describeAgentTool({ name: 'Bash', summary });

describe('shell search recognition', () => {
    it('skips ripgrep value options without shifting the pattern into the path slot', () => {
        expect(
            describeShell('rg -n --max-columns 200 "foo|bar" apps/ packages/ | head -n 50'),
        ).toEqual({
            kind: 'search',
            label: 'Searched',
            subject: 'foo, bar in apps',
            isCodeSubject: true,
        });
        expect(
            describeShell("rg -n --max-depth 2 --iglob '*.ts' --regexp TODO src/"),
        ).toMatchObject({
            kind: 'search',
            label: 'Searched',
            subject: 'TODO in src',
        });
        expect(describeShell('rg -n --regexp=TODO src/')).toMatchObject({
            kind: 'search',
            label: 'Searched',
            subject: 'TODO in src',
        });
    });

    it('keeps benign no-op fallbacks readable while rejecting non-benign ones', () => {
        expect(describeShell('rg -n "foo" src/ 2>&1 || true')).toMatchObject({
            kind: 'search',
            label: 'Searched',
            subject: 'foo in src',
        });
        expect(describeShell('rg -n foo src/ || :')).toMatchObject({
            kind: 'search',
            label: 'Searched',
            subject: 'foo in src',
        });
        expect(describeShell('rg -n "a || true" src/')).toMatchObject({
            kind: 'search',
            label: 'Searched',
            subject: 'a, true in src',
        });
        expect(describeShell('rg -nF "a || true" src/')).toMatchObject({
            kind: 'search',
            label: 'Searched',
            subject: 'a || true in src',
        });
        for (const fallback of ['rg -n foo src/ || echo none', 'rg -n foo src/ || false'])
            expect(describeShell(fallback)).toMatchObject({ kind: 'command', label: 'Ran' });
    });

    it('ignores intermediate cd steps inside exploration chains', () => {
        expect(
            describeShell("rg -n '\"doctor' /work/package.json && cd /work && rg -n foo src/"),
        ).toMatchObject({
            kind: 'search',
            label: 'Searched',
            subject: '"doctor in package.json',
        });
        expect(describeShell('rg -n foo a.ts && cd /work && cat b.ts')).toMatchObject({
            kind: 'search',
            label: 'Explored',
            subject: 'foo in a.ts · b.ts',
        });
        expect(describeShell('cd /work')).toMatchObject({
            kind: 'command',
            label: 'Ran',
            subject: 'cd /work',
        });
        expect(
            describeShell(
                "rg -n '\"doctor' /work/package.json && cd /work && bunx react-doctor --help 2>&1 | head -n 40",
            ),
        ).toMatchObject({ kind: 'command', label: 'Ran' });
    });
});
