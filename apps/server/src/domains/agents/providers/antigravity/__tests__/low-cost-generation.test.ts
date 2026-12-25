import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';

import { readAntigravityScratchConversations } from '../conversation-database';
import { parseAntigravityResponse } from '../low-cost-generation';
import { antigravityProvider } from '../provider';

const directories: string[] = [];
afterEach(async () => {
    await Promise.all(
        directories.map((directory) => rm(directory, { recursive: true, force: true })),
    );
    directories.length = 0;
});

const LEFTOVER_ID = '0b3f6c1e-2d4a-4f8e-9a1b-5c6d7e8f9a0b';
const USER_ID = '7d1e2f3a-4b5c-4d6e-8f9a-0b1c2d3e4f5a';
const IN_FLIGHT_ID = '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b';

async function fixture() {
    const created = await mkdtemp(join(tmpdir(), 'caxri-antigravity-title-'));
    const directory = await realpath(created);
    directories.push(directory);
    const state = join(directory, '.gemini', 'antigravity-cli');
    const project = join(directory, 'project');
    await Promise.all([mkdir(state, { recursive: true }), mkdir(project)]);
    const database = new Database(join(state, 'conversation_summaries.db'));
    database.exec(
        'CREATE TABLE conversation_summaries (conversation_id text PRIMARY KEY, title text NOT NULL DEFAULT "", workspace_uris text NOT NULL)',
    );
    const insert = database.prepare(
        'INSERT INTO conversation_summaries (conversation_id, workspace_uris) VALUES (?, ?)',
    );
    // A run whose folder is already gone, a concurrent run still holding its folder, and the user's own conversation.
    const leftoverFolder = join(tmpdir(), 'caxri-antigravity-text-AbC123');
    const inFlightFolder = await mkdtemp(join(tmpdir(), 'caxri-antigravity-text-'));
    directories.push(inFlightFolder);
    insert.run(LEFTOVER_ID, JSON.stringify([pathToFileURL(leftoverFolder).href]));
    insert.run(IN_FLIGHT_ID, JSON.stringify([pathToFileURL(inFlightFolder).href]));
    insert.run(USER_ID, JSON.stringify([pathToFileURL(project).href]));
    database.close();
    return {
        directory,
        inFlightFolder,
        leftoverFolder,
        project,
        environment: { homeDirectory: directory, variables: {} },
    };
}

describe('Antigravity title generation', () => {
    it('reads only throwaway runs by their folder, never the user conversations', async () => {
        const { environment, inFlightFolder, leftoverFolder } = await fixture();
        expect(readAntigravityScratchConversations(environment, 'caxri-antigravity-text-')).toEqual(
            [
                { conversationId: LEFTOVER_ID, folder: leftoverFolder },
                { conversationId: IN_FLIGHT_ID, folder: inFlightFolder },
            ],
        );
    });

    it('sends the prompt over stdin from an isolated folder and deletes finished throwaway conversations only', async () => {
        const { directory, project, environment } = await fixture();
        const projectMarker = join(project, 'private-source.txt');
        const instructions = join(directory, '.gemini', 'GEMINI.md');
        const hooks = join(directory, '.gemini', 'config', 'hooks.json');
        await mkdir(join(directory, '.gemini', 'config'));
        await Promise.all([
            writeFile(projectMarker, 'PROJECT_SOURCE_MARKER'),
            writeFile(instructions, 'GLOBAL_INSTRUCTION_MARKER'),
            writeFile(hooks, 'HOOKS_MARKER'),
        ]);
        const record = join(directory, 'record.json');
        const cleaned = join(directory, 'cleaned.json');
        const executable = join(directory, 'agy.cjs');
        await writeFile(
            executable,
            String.raw`#!${process.execPath}
const { readFileSync, writeFileSync } = require('node:fs');
const argv = process.argv.slice(2);
if (argv[0] === 'conversations') {
    writeFileSync(${JSON.stringify(cleaned)}, JSON.stringify(argv));
    process.exit(0);
}
const readMarker = (path) => { try { return readFileSync(path, 'utf8'); } catch { return 'blocked'; } };
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
    writeFileSync(${JSON.stringify(record)}, JSON.stringify({
        argv,
        cwd: process.cwd(),
        input,
        hooks: readMarker(${JSON.stringify(hooks)}),
        instructions: readMarker(${JSON.stringify(instructions)}),
        project: readMarker(${JSON.stringify(projectMarker)}),
    }));
    const id = 'c3b66b04-872b-4fbe-a3a4-058a026ef20a';
    process.stdout.write(JSON.stringify({ event: 'init', conversation_id: id, init: {} }) + '\n');
    process.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: id, status: 'SUCCESS', response: '会话标题生成\n' } }) + '\n');
});
`,
            'utf8',
        );
        await chmod(executable, 0o700);

        await expect(
            antigravityProvider.generateTitle?.({
                cwd: project,
                environment,
                executable,
                prompt: 'session title fixture',
                version: '1.5.24',
            }),
        ).resolves.toBe('会话标题生成');

        const run = JSON.parse(await readFile(record, 'utf8')) as {
            argv: string[];
            cwd: string;
            hooks: string;
            input: string;
            instructions: string;
            project: string;
        };
        expect(run.argv).toEqual(
            expect.arrayContaining([
                '--input-format',
                'stream-json',
                '--model',
                'gemini-helium-low',
            ]),
        );
        expect(run.argv).not.toContain('--no-server');
        expect(run.argv[run.argv.indexOf('--model') + 1]).toBe('gemini-helium-low');
        expect(run.argv.join(' ')).not.toContain('session title fixture');
        const message = JSON.parse(run.input) as { event: string; message: { content: string } };
        expect(message.event).toBe('user');
        expect(message.message.content).toContain('session title fixture');
        expect(message.message.content).toContain(
            'Generate a concise coding-session title from the conversation below.',
        );
        expect(run.cwd).toContain('caxri-antigravity-text-');
        expect(run.instructions).toBe('blocked');
        expect(run.hooks).toBe('blocked');
        expect(run.project).toBe('blocked');
        expect(JSON.parse(await readFile(cleaned, 'utf8'))).toEqual([
            'conversations',
            'clean',
            '--yes',
            LEFTOVER_ID,
        ]);

        // agy 1.6.0+ passes --no-server so a user's Shared Server setting cannot host a sandboxed title run.
        await expect(
            antigravityProvider.generateTitle?.({
                cwd: project,
                environment,
                executable,
                prompt: 'session title fixture',
                version: '1.6.0',
            }),
        ).resolves.toBe('会话标题生成');
        const modernRun = JSON.parse(await readFile(record, 'utf8')) as { argv: string[] };
        expect(modernRun.argv).toContain('--no-server');
        expect(modernRun.argv.indexOf('--no-server')).toBeLessThan(
            modernRun.argv.indexOf('--input-format'),
        );
    });

    it('refuses an agy that cannot report or delete its headless conversation', async () => {
        await expect(
            antigravityProvider.generateTitle?.({
                cwd: '/project',
                environment: { homeDirectory: '/missing', variables: {} },
                executable: '/missing/agy',
                prompt: 'session title fixture',
                version: '1.5.23',
            }),
        ).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    });

    it('fails a run that did not finish rather than naming the Session from a partial reply', () => {
        expect(
            parseAntigravityResponse(
                '{"event":"result","result":{"response":" 标题 \\n","status":"SUCCESS"}}\n',
            ),
        ).toBe('标题');
        expect(() =>
            parseAntigravityResponse('{"event":"result","result":{"status":"ERROR","error":"x"}}'),
        ).toThrow('did not finish');
        expect(() => parseAntigravityResponse('{"event":"init"}\n')).toThrow('did not finish');
    });
});
