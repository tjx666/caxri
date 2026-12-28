import { chmod, mkdir } from 'node:fs/promises';
import { delimiter, join } from 'node:path';

import { atomicWriteFile } from '@caxri/system';

const DEFAULT_OPEN_EXECUTABLE = '/usr/bin/open';

function shellQuote(value: string): string {
    return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

/**
 * Builds the POSIX `/bin/sh` shim placed in `<userDataPath>/shims/open` and prepended to `PATH` (plus exported as
 * `BROWSER` when unset) for managed Agents and Session shells on macOS.
 *
 * For HTTP(S) URLs (excluding `-R` reveal), it dispatches a detached, bounded `/usr/bin/curl` POST over the local Unix
 * socket (passing the shared token on stdin via `--config -` so it never appears in `ps` argv) before scrubbing the
 * injected environment.
 *
 * Before `exec /usr/bin/open "$@"` runs for any invocation, the shim strips its own directory from `PATH`, unsets
 * `BROWSER` when it points to the shim, restores `ZDOTDIR` when it still points to Caxri's shell-integration directory,
 * and unsets session-scoped `CAXRI_*` variables. On macOS, LaunchServices propagates `/usr/bin/open`'s environment into
 * cold-started GUI apps (such as a browser router or browser); without scrubbing, a router that invokes `open` from
 * `PATH` would re-enter this shim with a stale Session's ID for every subsequent URL opened on the machine.
 */
function buildBrowserOpenShimScript(openExecutable = DEFAULT_OPEN_EXECUTABLE): string {
    const execTarget =
        openExecutable === DEFAULT_OPEN_EXECUTABLE
            ? DEFAULT_OPEN_EXECUTABLE
            : shellQuote(openExecutable);
    return `#!/bin/sh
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
  caxri_grandparent_pid=$(/bin/ps -o ppid= -p "$PPID" 2>/dev/null | /usr/bin/tr -d '[:space:]' || true)
  caxri_parent_cmd=$(/bin/ps -o command= -p "$PPID" 2>/dev/null || true)
  caxri_parent_first=$(printf '%s' "$caxri_parent_cmd" | /usr/bin/awk '{print $1}')
  caxri_parent_base=\${caxri_parent_first##*/}
  case "$caxri_parent_base" in
    sh|zsh|bash|-sh|-zsh|-bash|dash)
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
        --data-urlencode "parentPid=$caxri_grandparent_pid" \\
        --data-urlencode "command=$caxri_parent_cmd" \\
        --data-urlencode "cwd=$PWD" \\
        http://localhost/open
  ) </dev/null >/dev/null 2>&1 &
fi

# Strip Caxri's shim PATH and session-scoped variables before exec so macOS LaunchServices cannot propagate them to
# cold-started GUI apps (for example browser routers or browsers). Runs after the background reporting subshell forks
# so curl keeps its copied CAXRI_BROWSER_OPEN_* environment.
caxri_strip_path_entry() {
  caxri_remove="\${1%/}"
  [ -n "$caxri_remove" ] || return 0
  caxri_remaining="\${PATH-}"
  caxri_next_path=""
  while [ -n "$caxri_remaining" ]; do
    case "$caxri_remaining" in
      *:*)
        caxri_entry="\${caxri_remaining%%:*}"
        caxri_remaining="\${caxri_remaining#*:}"
        ;;
      *)
        caxri_entry="$caxri_remaining"
        caxri_remaining=""
        ;;
    esac
    if [ -n "$caxri_entry" ] && [ "\${caxri_entry%/}" != "$caxri_remove" ]; then
      caxri_next_path="\${caxri_next_path:+\${caxri_next_path}:}\${caxri_entry}"
    fi
  done
  PATH="$caxri_next_path"
  export PATH
}

case "$0" in
  */*) caxri_self_dir="\${0%/*}" ;;
  *) caxri_self_dir="" ;;
esac
caxri_strip_path_entry "\${CAXRI_BROWSER_OPEN_SHIMS_DIR-}"
caxri_strip_path_entry "$caxri_self_dir"

caxri_shim_browser=""
if [ -n "\${CAXRI_BROWSER_OPEN_SHIMS_DIR-}" ]; then
  caxri_shim_browser="\${CAXRI_BROWSER_OPEN_SHIMS_DIR%/}/open"
fi
caxri_self_browser=""
if [ -n "$caxri_self_dir" ]; then
  caxri_self_browser="\${caxri_self_dir%/}/open"
fi
if [ -n "\${BROWSER-}" ]; then
  if [ "$BROWSER" = "$0" ] || { [ -n "$caxri_shim_browser" ] && [ "$BROWSER" = "$caxri_shim_browser" ]; } || { [ -n "$caxri_self_browser" ] && [ "$BROWSER" = "$caxri_self_browser" ]; }; then
    unset BROWSER
  fi
fi

if [ -n "\${CAXRI_SHELL_INTEGRATION_DIR-}" ] && [ "\${ZDOTDIR-}" = "$CAXRI_SHELL_INTEGRATION_DIR" ]; then
  if [ -n "\${CAXRI_USER_ZDOTDIR-}" ]; then
    ZDOTDIR="$CAXRI_USER_ZDOTDIR"
    export ZDOTDIR
  else
    unset ZDOTDIR
  fi
fi

unset CAXRI_BROWSER_OPEN_SHIMS_DIR CAXRI_BROWSER_OPEN_SOCKET CAXRI_BROWSER_OPEN_TOKEN CAXRI_BROWSER_OPEN_SESSION_ID CAXRI_BROWSER_OPEN_TERMINAL_ID CAXRI_BROWSER_OPEN_PROVIDER
unset CAXRI_MANAGED_AGENT CAXRI_AGENT_ENDPOINT_HOST_ID CAXRI_AGENT_ENDPOINT_ID CAXRI_AGENT_ENDPOINT_GENERATION CAXRI_AGENT_ENDPOINT_TOKEN CAXRI_CLI CAXRI_CLI_PATH CAXRI_USER_DATA_DIR
unset CAXRI_HOOK_LAUNCH_ID CAXRI_HOOK_RECEIPTS CAXRI_HOOK_RUNTIME CAXRI_HOOK_SOCKET CAXRI_HOOK_TERMINAL_ID CAXRI_HOOK_TOKEN CAXRI_HOOK_DIGEST CAXRI_HOOK_SCHEMA_CLAUDE CAXRI_HOOK_SCHEMA_CODEX CAXRI_HOOK_SCHEMA_GROK CAXRI_HOOK_SCHEMA_ANTIGRAVITY
unset CAXRI_SHELL_INTEGRATION_DIR CAXRI_USER_ZDOTDIR CAXRI_AGENT_LAUNCHER_RUNTIME CAXRI_AGENT_LAUNCHER_ENTRY CAXRI_AGENT_LAUNCHER_SOCKET CAXRI_AGENT_LAUNCHER_ID CAXRI_AGENT_LAUNCHER_TOKEN

exec ${execTarget} "$@"
`;
}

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
    openExecutable = DEFAULT_OPEN_EXECUTABLE,
}: {
    userDataPath: string;
    openExecutable?: string;
}): Promise<BrowserOpenShimPaths> {
    const paths = browserOpenShimPaths(userDataPath);
    await mkdir(paths.shimsDir, { recursive: true, mode: 0o700 });
    await chmod(paths.shimsDir, 0o700);
    await atomicWriteFile(paths.openPath, buildBrowserOpenShimScript(openExecutable), {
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
