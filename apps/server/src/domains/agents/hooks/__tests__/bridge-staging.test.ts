import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { stageAgentHookBridge } from '../bridge';

const temporaryDirectories: string[] = [];

afterEach(async () => {
    const pendingCleanup = [...temporaryDirectories];
    temporaryDirectories.length = 0;
    await Promise.all(pendingCleanup.map((path) => rm(path, { recursive: true, force: true })));
});

async function sharedDirectory(): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), 'caxri-agent-hook-bridge-staging-'));
    temporaryDirectories.push(directory);
    return directory;
}

describe('stageAgentHookBridge staging', () => {
    it('stages an executable bridge wrapper, its script, and a manifest on first run', async () => {
        const sharedPath = await sharedDirectory();

        const bridgePath = await stageAgentHookBridge(sharedPath);

        expect(bridgePath).toBe(join(sharedPath, 'bin', 'caxri-agent-hook-bridge'));
        const [wrapperSource, bridgeScript, manifestSource, wrapperStats] = await Promise.all([
            readFile(bridgePath, 'utf8'),
            readFile(join(sharedPath, 'bin', 'bridge.cjs'), 'utf8'),
            readFile(join(sharedPath, 'bin', 'manifest.json'), 'utf8'),
            stat(bridgePath),
        ]);
        expect(wrapperSource).toContain('#!/bin/sh');
        expect(bridgeScript).toContain("require('node:net')");
        expect(JSON.parse(manifestSource)).toEqual({ bridgeVersion: 29 });
        expect(wrapperStats.mode & 0o777).toBe(0o700);
    });

    /**
     * Same-version builds that stage different content keep rewriting each other's shared copy, so whichever build
     * staged last decides how every Agent's hooks behave. Two script changes once shipped without a bump. When this
     * fails after a deliberate script or wrapper change, bump `BRIDGE_VERSION` and pin the new version to the printed
     * digest; never re-pin the old version.
     */
    it('pins the staged content to the bridge version', async () => {
        const sharedPath = await sharedDirectory();
        const bridgePath = await stageAgentHookBridge(sharedPath);
        const binDirectory = join(sharedPath, 'bin');
        const [wrapper, script, manifestSource] = await Promise.all([
            readFile(bridgePath),
            readFile(join(binDirectory, 'bridge.cjs')),
            readFile(join(binDirectory, 'manifest.json'), 'utf8'),
        ]);
        const digest = createHash('sha256').update(wrapper).update(script).digest('hex');

        expect({ manifest: JSON.parse(manifestSource) as unknown, digest }).toEqual({
            manifest: { bridgeVersion: 29 },
            digest: '57e32920f5c7d2e2679ed64f5ab93f21fc5161f036fd02899d851675339b3994',
        });
    });

    it('is idempotent when re-staged with the same version', async () => {
        const sharedPath = await sharedDirectory();
        const bridgePath = await stageAgentHookBridge(sharedPath);
        const bridgeScriptPath = join(sharedPath, 'bin', 'bridge.cjs');
        const manifestPath = join(sharedPath, 'bin', 'manifest.json');
        const [wrapperBefore, scriptBefore, manifestBefore] = await Promise.all([
            stat(bridgePath),
            stat(bridgeScriptPath),
            stat(manifestPath),
        ]);

        const restagedPath = await stageAgentHookBridge(sharedPath);

        expect(restagedPath).toBe(bridgePath);
        const [wrapperAfter, scriptAfter, manifestAfter] = await Promise.all([
            stat(bridgePath),
            stat(bridgeScriptPath),
            stat(manifestPath),
        ]);
        // An unchanged staged bridge is never rewritten, so the inode identity of every file survives.
        expect(wrapperAfter.ino).toBe(wrapperBefore.ino);
        expect(scriptAfter.ino).toBe(scriptBefore.ino);
        expect(manifestAfter.ino).toBe(manifestBefore.ino);
    });

    it('never downgrades a bridge already staged by a newer Caxri build', async () => {
        const sharedPath = await sharedDirectory();
        const binDirectory = join(sharedPath, 'bin');
        await mkdir(binDirectory, { recursive: true });
        const bridgePath = join(binDirectory, 'caxri-agent-hook-bridge');
        const futureWrapper = '#!/bin/sh\necho "from-the-future"\n';
        const futureScript = "'use strict';\nconsole.log('from-the-future');\n";
        await Promise.all([
            writeFile(bridgePath, futureWrapper, { mode: 0o700 }),
            writeFile(join(binDirectory, 'bridge.cjs'), futureScript, { mode: 0o600 }),
            writeFile(
                join(binDirectory, 'manifest.json'),
                `${JSON.stringify({ bridgeVersion: 999 }, null, 2)}\n`,
                'utf8',
            ),
        ]);

        const returnedPath = await stageAgentHookBridge(sharedPath);

        expect(returnedPath).toBe(bridgePath);
        const [wrapperSource, scriptSource, manifestSource] = await Promise.all([
            readFile(bridgePath, 'utf8'),
            readFile(join(binDirectory, 'bridge.cjs'), 'utf8'),
            readFile(join(binDirectory, 'manifest.json'), 'utf8'),
        ]);
        expect(wrapperSource).toBe(futureWrapper);
        expect(scriptSource).toBe(futureScript);
        expect(JSON.parse(manifestSource)).toEqual({ bridgeVersion: 999 });
    });

    it('repairs staging when the manifest is corrupt or unparsable', async () => {
        const sharedPath = await sharedDirectory();
        const binDirectory = join(sharedPath, 'bin');
        await mkdir(binDirectory, { recursive: true });
        await writeFile(join(binDirectory, 'manifest.json'), '{ not valid json', 'utf8');

        const bridgePath = await stageAgentHookBridge(sharedPath);

        const [manifestSource, wrapperSource, scriptSource] = await Promise.all([
            readFile(join(binDirectory, 'manifest.json'), 'utf8'),
            readFile(bridgePath, 'utf8'),
            readFile(join(binDirectory, 'bridge.cjs'), 'utf8'),
        ]);
        expect(JSON.parse(manifestSource)).toEqual({ bridgeVersion: 29 });
        expect(wrapperSource).toContain('#!/bin/sh');
        expect(scriptSource).toContain("require('node:net')");
    });
});
