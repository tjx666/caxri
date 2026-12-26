import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { findCliCommand } from '../../catalog';
import { parseHtmlRenderParameters } from '../commands';

const directories: string[] = [];
function temporaryDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), 'caxri-cli-html-cmd-'));
    directories.push(directory);
    return directory;
}

afterEach(() => {
    while (directories.length > 0) rmSync(directories.pop()!, { recursive: true, force: true });
});

describe('caxri html render', () => {
    it('registers html render as an Agent Endpoint command returning renderId', () => {
        const command = findCliCommand(['html', 'render', 'report.html', '--title', 'Summary']);
        expect(command?.kind).toBe('remote');
        if (command?.kind !== 'remote') return;
        expect(command.method).toBe('agent.htmlRender.create');
        expect(command.requiresAgentEndpoint).toBe(true);
        expect(command.quietIdKey).toBe('renderId');
    });

    it('reads a standalone HTML file, validates flags, and returns sourcePath', () => {
        const directory = temporaryDirectory();
        const filePath = join(directory, 'summary.html');
        const html = '<!doctype html><html><body><h1>Metrics</h1></body></html>';
        writeFileSync(filePath, html, 'utf8');

        const parameters = parseHtmlRenderParameters(
            ['./summary.html', '--title', '  Daily Metrics  ', '--height', '420'],
            directory,
        );
        expect(parameters).toEqual({
            html,
            title: 'Daily Metrics',
            height: 420,
            sourcePath: filePath,
        });

        expect(() => parseHtmlRenderParameters(['./summary.html'], directory)).toThrow(/--title/u);
        expect(() =>
            parseHtmlRenderParameters(
                ['./summary.html', '--title', 'Bad', '--height', '20'],
                directory,
            ),
        ).toThrow(/--height/u);
    });
});
