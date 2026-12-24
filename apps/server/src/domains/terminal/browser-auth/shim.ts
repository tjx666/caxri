import { chmod, mkdir } from 'node:fs/promises';
import { delimiter, join } from 'node:path';

import { atomicWriteFile } from '@caxri/system';

/**
 * POSIX `/bin/sh` shim placed in `<userDataPath>/shims/open` and prepended to `PATH` (plus exported as `BROWSER` when
 * unset) for managed Agents and Session shells on macOS.
 *
 * Non-HTTP(S) invocations (files, apps, `-R` reveal) immediately `exec /usr/bin/open "$@"`. For HTTP(S) URLs, it
 * dispatches a detached, bounded `/usr/bin/curl` POST over the local Unix socket (passing the shared token on stdin via
 * `--config -` so it never appears in `ps` argv) and immediately `exec /usr/bin/open "$@"` without blocking or altering
 * browser launch behavior.
 */
const BROWSER_OPEN_SHIM_SCRIPT = `#!/bin/sh
caxri_url=""
for caxri_arg in "$@"; do
  case "$caxri_arg" in
    -R)
      caxri_url=""
      break
      ;;
    http://*|https://*)
      if [ -z "$caxri_url" ]; then
        caxri_url="$caxri_arg"
      fi
      ;;
  esac
done

if [ -n "$caxri_url" ] && [ -n "\${CAXRI_BROWSER_OPEN_SOCKET-}" ] && [ -S "$CAXRI_BROWSER_OPEN_SOCKET" ] && [ -n "\${CAXRI_BROWSER_OPEN_TOKEN-}" ]; then
  caxri_parent_cmd=$(/bin/ps -o command= -p "$PPID" 2>/dev/null || true)
  caxri_parent_first=$(printf '%s' "$caxri_parent_cmd" | /usr/bin/awk '{print $1}')
  caxri_parent_base=\${caxri_parent_first##*/}
  case "$caxri_parent_base" in
    sh|zsh|bash|-sh|-zsh|-bash|dash)
      caxri_grandparent_pid=$(/bin/ps -o ppid= -p "$PPID" 2>/dev/null | /usr/bin/tr -d ' ')
      if [ -n "$caxri_grandparent_pid" ] && [ "$caxri_grandparent_pid" -gt 1 ] 2>/dev/null; then
        caxri_grandparent_cmd=$(/bin/ps -o command= -p "$caxri_grandparent_pid" 2>/dev/null || true)
        if [ -n "$caxri_grandparent_cmd" ]; then
          caxri_parent_cmd="$caxri_grandparent_cmd"
        fi
      fi
      ;;
  esac
  (
    printf 'header = "X-Caxri-Token: %s"\\n' "$CAXRI_BROWSER_OPEN_TOKEN" | \\
      /usr/bin/curl --silent --output /dev/null --max-time 0.5 \\
        --unix-socket "$CAXRI_BROWSER_OPEN_SOCKET" \\
        --config - \\
        -X POST \\
        --data-urlencode "sessionId=\${CAXRI_BROWSER_OPEN_SESSION_ID-}" \\
        --data-urlencode "terminalId=\${CAXRI_BROWSER_OPEN_TERMINAL_ID-}" \\
        --data-urlencode "provider=\${CAXRI_BROWSER_OPEN_PROVIDER-}" \\
        --data-urlencode "url=$caxri_url" \\
        --data-urlencode "pid=$PPID" \\
        --data-urlencode "command=$caxri_parent_cmd" \\
        --data-urlencode "cwd=$PWD" \\
        http://localhost/open
  ) </dev/null >/dev/null 2>&1 &
fi

exec /usr/bin/open "$@"
`;

export interface BrowserOpenShimPaths {
    shimsDir: string;
    openPath: string;
}

export interface BrowserOpenEnvironmentContext {
    shimsDir: string;
    openPath: string;
    socketPath: string;
    token: string;
    sessionId: string;
    terminalId: string;
    provider?: string;
}

/**
 * Deterministic shim paths under the profile's private `userDataPath`. Keeping `open` as the sole file in `shims/`
 * guarantees prepending `shimsDir` to `PATH` never shadows any other command.
 */
export function browserOpenShimPaths(userDataPath: string): BrowserOpenShimPaths {
    const shimsDirectory = join(userDataPath, 'shims');
    return { shimsDir: shimsDirectory, openPath: join(shimsDirectory, 'open') };
}

/**
 * Writes `<userDataPath>/shims/open` atomically on Server startup.
 */
export async function writeBrowserOpenShim({
    userDataPath,
}: {
    userDataPath: string;
}): Promise<BrowserOpenShimPaths> {
    const paths = browserOpenShimPaths(userDataPath);
    await mkdir(paths.shimsDir, { recursive: true, mode: 0o700 });
    await chmod(paths.shimsDir, 0o700);
    await atomicWriteFile(paths.openPath, BROWSER_OPEN_SHIM_SCRIPT, {
        durability: 'file',
        exactMode: true,
        mode: 0o755,
    });
    return paths;
}

/**
 * Prepends `directory` to a PATH string idempotently so it always sits ahead of `/usr/bin`.
 */
export function prependPathEntry(pathValue: string | undefined, directory: string): string {
    const parts = (pathValue ?? '')
        .split(delimiter)
        .filter((entry) => entry.length > 0 && entry !== directory);
    return [directory, ...parts].join(delimiter);
}

/**
 * Adds the browser-open attribution shim variables and PATH override to a launched Agent or Shell environment.
 * Preserves an explicit user-configured `BROWSER`.
 */
export function applyBrowserOpenEnvironment(
    base: NodeJS.ProcessEnv,
    context: BrowserOpenEnvironmentContext,
): NodeJS.ProcessEnv {
    const existingBrowser = base.BROWSER?.trim();
    return {
        ...base,
        PATH: prependPathEntry(base.PATH, context.shimsDir),
        ...(!existingBrowser && { BROWSER: context.openPath }),
        CAXRI_BROWSER_OPEN_SHIMS_DIR: context.shimsDir,
        CAXRI_BROWSER_OPEN_SOCKET: context.socketPath,
        CAXRI_BROWSER_OPEN_TOKEN: context.token,
        CAXRI_BROWSER_OPEN_SESSION_ID: context.sessionId,
        CAXRI_BROWSER_OPEN_TERMINAL_ID: context.terminalId,
        ...(context.provider && { CAXRI_BROWSER_OPEN_PROVIDER: context.provider }),
    };
}
