/**
 * The toast system: failure sentences built by `describeFailure`, follow-up buttons, and the notification center.
 */
export const toasts = {
    // stores/toasts.ts: describeFailure
    'toasts.failure.withReason': '{{label}}. {{reason}}',
    'toasts.failure.notReady': 'Caxri is not ready yet.',
    'toasts.failure.timedOut': 'Caxri did not respond in time.',
    'toasts.failure.serverBusy': 'Caxri is busy. Try again in a moment.',
    'toasts.failure.couldNotComplete': 'The operation could not be completed.',
    'toasts.failure.code.VALIDATION': 'The request was not valid.',
    'toasts.failure.code.NOT_FOUND': 'It no longer exists.',
    'toasts.failure.code.PATH_DENIED': 'Access to that location is not allowed.',
    'toasts.failure.code.CAPACITY': 'A limit was reached.',
    'toasts.failure.terminalLimit.global':
        '{{limit}} Agents and Terminals are already running. Stop or archive some, then try again.',
    'toasts.failure.terminalLimit.session':
        'This Session already runs {{limit}} Agents and Terminals. Close some, then try again.',
    'toasts.failure.code.CANCELLED': 'The operation was cancelled.',
    'toasts.failure.code.CONFLICT': 'It conflicts with a newer change. Refresh and try again.',
    'toasts.failure.code.FORBIDDEN': 'This action is not allowed.',
    'toasts.failure.code.IO': 'A file could not be read or written.',
    'toasts.failure.code.GIT': 'The Git operation failed.',
    'toasts.failure.code.USAGE_LIMITED':
        'This Agent account reached 99% of its weekly usage; new requests are paused to keep budget for a hand-off.',
    'toasts.failure.code.INTERNAL': 'An internal error occurred.',
    'toasts.failure.errno.ENOENT': 'The file no longer exists.',
    'toasts.failure.errno.ENOTDIR': 'The path is not a directory.',
    'toasts.failure.errno.EISDIR': 'The path is a directory, not a file.',
    'toasts.failure.errno.EACCES': 'Permission was denied.',
    'toasts.failure.errno.EPERM': 'Permission was denied.',
    'toasts.failure.errno.ENOSPC': 'The disk is full.',
    'toasts.failure.errno.EEXIST': 'A file with that name already exists.',
    'toasts.failure.errno.EPIPE': 'The connection was interrupted.',
    'toasts.failure.errno.ECONNREFUSED': 'The service refused the connection.',
    'toasts.failure.binaryFile': "Binary files can't be opened in the editor.",
    'toasts.failure.pullRequestHeadMoved':
        'The pull request has new commits. Review them, then merge again.',
    'toasts.failure.githubMergeRefused': 'GitHub refused the merge: {{reason}}.',
    'toasts.failure.githubUnreachable': "Couldn't reach GitHub. Check the network, then try again.",
    'toasts.failure.githubRateLimited':
        'The GitHub API rate limit was reached. Try again after it resets.',
    'toasts.failure.githubSignedOut':
        'GitHub CLI is not signed in. Run gh auth login, then try again.',
    'toasts.failure.githubCliMissing': 'GitHub CLI (gh) is not installed or not on PATH.',
    'toasts.failure.titleNeedsConversation':
        'There is not enough conversation to name it from yet.',
    'toasts.failure.titleNoAgent': 'It has no Agent conversation to name it from.',
    'toasts.failure.titleAgentNamesItself': 'This Agent names its own conversations.',
    'toasts.muteFailed': 'Unable to mute notifications',

    // stores/toast-actions.ts: follow-up buttons
    'toasts.action.copyDetails': 'Copy details',
    'toasts.action.copyCommand': 'Copy command',
    'toasts.action.restoreDiscardedChanges': 'Restore My Changes',
    'toasts.action.restore': 'Restore',
    'toasts.action.revealInFinder': 'Reveal in Finder',
    'toasts.action.openOnGitHub': 'Open on GitHub',
    'toasts.action.viewDetails': 'View details',
    'toasts.action.undo': 'Undo',
    'toasts.action.redo': 'Redo',
    'toasts.action.openSettings': 'Open Settings',
    'toasts.action.openSettingsFile': 'Open Settings File',
    'toasts.action.turnOffHardwareAcceleration': 'Turn off hardware acceleration…',
    'toasts.action.stop': 'Stop',
    'toasts.action.turnOff': 'Turn off',
    'toasts.action.showUpdate': 'Show Update',
    'toasts.action.openCaxriBot': 'Open Caxri Bot',

    // stores/toast-actions.ts, commands/toast-actions.ts: why a follow-up can no longer run
    'toasts.actionUnavailable.unknown': 'Caxri could not run this action.',
    'toasts.actionUnavailable.missingSession': 'That Session no longer exists.',

    // stores/notifications.ts: mutable notification types
    'toasts.type.worktreeFallback': 'Worktree fallback',
    'toasts.type.agentRecovery': 'Automatic Agent recovery',

    // features/toasts/toast-outlet.tsx
    'toasts.outlet.label': 'Notifications',
    'toasts.outlet.dismiss': 'Dismiss notification',

    // features/toasts/notification-options.tsx
    'toasts.options.label': 'Notification options',
    'toasts.options.mute': "Don't show this type again",
    'toasts.options.muteHint': 'Applies to all Projects. Restore in {{path}}.',

    // features/toasts/notification-center.tsx
    'toasts.center.title': 'Notifications',
    'toasts.center.titleUnread': 'Notifications ({{count}} unread)',
    'toasts.center.occurrences': '{{count}} occurrences',
    'toasts.center.muted': 'Muted',
    'toasts.center.remove': 'Remove notification',
    'toasts.center.clearAll': 'Clear all notifications',
    'toasts.center.settings': 'Notification settings',
    'toasts.center.close': 'Close notifications',
    'toasts.center.empty': 'No recent notifications',
    'toasts.center.list': 'Recent notifications',
    'toasts.center.footer': 'Recent activity from this window. Cleared when the window reloads.',
    'closedItems.nothingToReopen': 'Nothing to reopen',
} as const;
