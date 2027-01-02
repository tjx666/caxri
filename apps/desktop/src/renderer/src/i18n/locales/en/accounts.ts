/**
 * The Accounts & Usage Navigation Rail view (`features/accounts`).
 */
export const accounts = {
    'accounts.title': 'Accounts & Usage',
    'accounts.tabs.label': 'Accounts and Usage sections',
    'accounts.tabs.accounts': 'Accounts',
    'accounts.tabs.usage': 'Usage',
    'accounts.refresh': 'Refresh observed status',
    'accounts.refreshTooltip':
        'Refresh Agent CLI availability, Claude 5-hour window status, and observed quota snapshots',
    'accounts.refreshUsageTooltip': 'Refresh usage report',
    'accounts.refreshFailed': 'Could not refresh account status',
    'accounts.status.installed': 'Installed',
    'accounts.status.signedOut': 'Signed out',
    'accounts.quota.noneObserved':
        'No plan limits observed yet. Limits appear after an Agent conversation runs.',
    'accounts.quota.notReported': 'Installed · Plan limits are not reported by {{provider}}.',
    'accounts.quota.resetCreditReadOnlyNote':
        'Redeem reset credits from an active Codex Session status bar.',
    'accounts.signIn.inTerminal': 'Sign in in Terminal',
    'accounts.signIn.copyCommand': 'Copy sign-in command',
    'accounts.signIn.copied': 'Copied “{{command}}”. Run it in your terminal, then click Refresh.',
    'accounts.signIn.copyFailed': 'Could not copy sign-in command',
    'accounts.notInstalled.title': 'Not installed',
    'accounts.notInstalled.caption':
        'Install a CLI or point Caxri at its executable path in Settings.',
    'accounts.notInstalled.configure': 'Configure…',
    'accounts.empty.title': 'No Agent CLIs detected',
    'accounts.empty.description':
        'Install Claude Code, Codex, Antigravity, or Grok Build, or configure an executable path in Settings.',
    'accounts.claudeWindows.title': 'Claude 5-hour windows',
    'accounts.multiAccountNote':
        'Showing the currently signed-in account for each CLI. Multi-account switching is tracked separately.',
} as const;
