import { lstat, realpath } from 'node:fs/promises';

import { CaxriError, isHtmlPreviewPath } from '@caxri/protocol';

/**
 * The canonical path of the regular HTML file `path` names, following symlinks, for a link's Open in Browser action.
 * Refuses a target that is missing, not a regular file (an `.app` bundle is a directory), or not an HTML page once
 * resolved: a path outside every Project arrives from Server Core unresolved, and a `report.html` symlink to an `.app`
 * or a script would otherwise pass the name check and launch through LaunchServices.
 */
export async function resolvedBrowserPage(path: string): Promise<string> {
    let target: string;
    let isFile: boolean;
    try {
        target = await realpath(path);
        isFile = (await lstat(target)).isFile();
    } catch {
        throw new CaxriError('NOT_FOUND', `${path} no longer exists`);
    }
    if (!isFile || !isHtmlPreviewPath(target))
        throw new CaxriError('VALIDATION', 'Only an HTML page opens in the browser');
    return target;
}
