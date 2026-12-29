import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from './support/fixtures.ts';
import { launchCaxri } from './support/helpers.ts';

interface ContainerVisibilityProbeResult {
    gone: { exitCode: number; reason: string } | null;
    scriptError: string | null;
}

const NON_A11Y_CHECK_VISIBILITY_HTML = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      .item {
        container-type: inline-size;
        display: inline-block;
        content-visibility: auto;
      }
    </style>
  </head>
  <body>
    <span class="item"><span>a</span></span>
    <span class="item"><span>b</span></span>
    <span class="item"><span>c</span></span>
  </body>
</html>
`;

const NON_A11Y_CHECK_VISIBILITY_SCRIPT = `(() => {
  const spans = [...document.querySelectorAll('span')];
  for (const el of spans) el.checkVisibility();
  document.body.style.fontSize = '14px';
  for (const el of spans) el.checkVisibility();
  return 'ok';
})()`;

const A11Y_NESTED_CONTAINER_HTML = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      .spacer {
        height: 5000px;
      }
      .row {
        content-visibility: auto;
        contain-intrinsic-size: auto 80px;
      }
      .fold {
        container-type: inline-size;
      }
    </style>
  </head>
  <body>
    <div class="spacer"></div>
    <div id="row" class="row">
      <div class="fold">
        <span id="child">a</span>
        <p id="text">b</p>
      </div>
    </div>
  </body>
</html>
`;

const A11Y_NESTED_CONTAINER_SCRIPT = `(async () => {
  const row = document.getElementById('row');
  const child = document.getElementById('child');
  const text = document.getElementById('text');
  void row.offsetTop;
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  void child.offsetTop;
  text.firstChild.data = 'updated';
  void row.offsetTop;
  child.style.color = 'red';
  document.body.style.outlineOffset = '1px';
  getComputedStyle(document.body).outlineOffset;
  return 'ok';
})()`;

async function runProbe(options: {
    html: string;
    script: string;
    enableScreenReader?: boolean;
}): Promise<ContainerVisibilityProbeResult> {
    const testDirectory = await mkdtemp(join(tmpdir(), 'caxri-renderer-cv-e2e-'));
    const userData = join(testDirectory, 'user-data');
    const root = join(testDirectory, 'project');
    const htmlPath = join(testDirectory, 'probe.html');
    await mkdir(root, { recursive: true });
    await writeFile(htmlPath, options.html, 'utf8');

    const running = await launchCaxri({
        userDataDir: userData,
        testRootPath: root,
    });
    try {
        return await running.app.evaluate(
            async ({ app, BrowserWindow }, probe) => {
                if (probe.enableScreenReader) {
                    app.setAccessibilitySupportFeatures([
                        'nativeAPIs',
                        'webContents',
                        'inlineTextBoxes',
                        'extendedProperties',
                        'screenReader',
                    ]);
                }
                const probeWindow = new BrowserWindow({
                    show: false,
                    width: 800,
                    height: 600,
                    webPreferences: {
                        backgroundThrottling: false,
                        contextIsolation: true,
                        nodeIntegration: false,
                        sandbox: true,
                    },
                });
                let gone: { exitCode: number; reason: string } | null = null;
                let scriptError: string | null = null;
                probeWindow.webContents.on('render-process-gone', (_event, details) => {
                    gone = { reason: details.reason, exitCode: details.exitCode };
                });
                try {
                    await probeWindow.loadFile(probe.htmlPath);
                    try {
                        await probeWindow.webContents.executeJavaScript(probe.script);
                    } catch (error) {
                        scriptError = error instanceof Error ? error.message : String(error);
                    }
                    // Allow render-process-gone IPC to settle when the trap crashes mid-call.
                    await new Promise((resolve) => setTimeout(resolve, 200));
                    return { gone, scriptError };
                } finally {
                    if (!probeWindow.isDestroyed()) probeWindow.destroy();
                    if (probe.enableScreenReader) app.setAccessibilitySupportFeatures([]);
                }
            },
            {
                htmlPath,
                script: options.script,
                enableScreenReader: options.enableScreenReader ?? false,
            },
        );
    } finally {
        try {
            await running.app.close();
        } catch {
            // Ignore close failures during cleanup.
        }
        await rm(testDirectory, { recursive: true, force: true });
    }
}

/**
 * Regression guard for Electron 45.8.1+/45.8.2 crashing Blink on content-visibility: auto combined with container-type:
 * inline-size (electron/electron#56405, Chromium CL 8868871).
 */
test('renderer survives content-visibility: auto with container-type: inline-size under checkVisibility()', async () => {
    const result = await runProbe({
        html: NON_A11Y_CHECK_VISIBILITY_HTML,
        script: NON_A11Y_CHECK_VISIBILITY_SCRIPT,
    });
    expect(result.gone).toBeNull();
    expect(result.scriptError).toBeNull();
});

test('renderer survives content-visibility: auto parent over @container child with accessibility enabled', async () => {
    const result = await runProbe({
        html: A11Y_NESTED_CONTAINER_HTML,
        script: A11Y_NESTED_CONTAINER_SCRIPT,
        enableScreenReader: true,
    });
    expect(result.gone).toBeNull();
    expect(result.scriptError).toBeNull();
});
