/**
 * Matches an `op` (1Password CLI) word in command position: at the start, after a shell separator (`;`, `&`, `|`,
 * newline, `(`, `$(`, a backtick) or an opening quote (`zsh -lc 'op read ...'`, the form Codex reports), optionally
 * behind variable assignments, a wrapper such as `env` or `exec`, and a directory (`/opt/homebrew/bin/op`). Anything
 * else named `op` (an argument, `shop`, `op-cli`) is not a call.
 */
const ONE_PASSWORD_CALL =
    /(?:^|[\n"&'(;`|]|\$\()\s*(?:(?:[A-Z_a-z]\w*=\S*|builtin|command|env|exec|nohup|sudo|time)\s+)*(?:\S*\/)?op(?=[\s"')`;|&]|$)/;

/**
 * Whether a shell command an Agent runs invokes the 1Password CLI itself, so 1Password may raise its authorization
 * prompt while it runs. Only a direct call counts: a script that calls `op` internally is indistinguishable from any
 * other script here.
 */
export function isOnePasswordCliCall(command: string): boolean {
    return ONE_PASSWORD_CALL.test(command);
}
