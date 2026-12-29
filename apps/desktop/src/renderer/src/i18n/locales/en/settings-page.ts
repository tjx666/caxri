/**
 * Settings page chrome and the registry's own rows (rows that are not a protocol catalog entry, such as the Agent
 * provider rows and the argv-backed switches).
 */
export const settingsPage = {
    'settings.page.heading': 'Settings',
    'settings.page.back': 'Back',
    'settings.page.backTooltip': 'Close Settings',
    'settings.page.unsavedSource':
        '{{file}} was not saved because it has an error. Reopen Settings to fix or revert it.',
    'settings.page.intro': 'Changes apply immediately and are stored as editable files.',
    'settings.page.tab.keybindings': 'Keybindings',
    'settings.page.tab.theme': 'Theme',
    'settings.page.viewToggle': 'Settings view',
    'settings.page.view.ui': 'UI',
    'settings.page.view.source': 'Source',
    'settings.page.view.sourceLabel': 'Edit as File',
    'settings.page.view.sourceHint': 'Edit as File: view and edit the settings file directly',
    'settings.page.categoriesNav': 'Settings categories',
    'settings.page.search': 'Search settings',
    'settings.page.clearSearch': 'Clear Search',
    'settings.page.clearSearchLabel': 'Clear settings search',
    'settings.page.searchCount': '{{visible}} of {{total}} settings',
    'settings.page.showAdvanced': 'Show advanced settings',
    'settings.page.advancedTag': 'Advanced',
    'settings.page.advancedHiddenOne': '1 hidden',
    'settings.page.advancedHiddenOther': '{{count}} hidden',
    'settings.page.clearSearchAction': 'Clear search',
    'settings.page.modified': 'Modified',
    'settings.page.noMatchesPages': 'Keybindings and Theme have their own pages:',
    'settings.page.noMatches': 'No settings match “{{query}}”',
    'settings.page.accessibleTitle': '{{category}} {{title}}',
    'settings.page.resetToDefault': 'Reset to default',
    'settings.page.resetRowToDefault': 'Reset {{title}} to default',
    'settings.page.moreAbout': 'More about {{title}}',
    'settings.page.loadFailed': 'Unable to load configuration',
    'settings.page.skillHealthFailed': 'Unable to inspect Caxri CLI skills',
    'settings.subcategory.general.workspace': 'Workspace',
    'settings.subcategory.general.sessions': 'Sessions',
    'settings.subcategory.general.background': 'Background',
    'settings.subcategory.general.appearance': 'Appearance',
    'settings.subcategory.general.sidebar': 'Sidebar',

    'settings.source.editorLabel': '{{fileName}} source',
    'settings.source.goToLine': 'Go to line {{line}}',
    'settings.source.revert': 'Revert changes',
    'settings.source.parseLocation': '{{description}} on line {{line}}, column {{column}}',
    'settings.source.invalidConfiguration': 'Invalid configuration',
    'settings.source.parseError.invalidSymbol': 'An invalid symbol was found',
    'settings.source.parseError.invalidNumberFormat': 'This number is not valid',
    'settings.source.parseError.propertyNameExpected': 'A property name is missing',
    'settings.source.parseError.valueExpected': 'A value is missing',
    'settings.source.parseError.colonExpected': 'A colon : is missing',
    'settings.source.parseError.commaExpected': 'A comma , is missing',
    'settings.source.parseError.closeBraceExpected': 'A closing brace } is missing',
    'settings.source.parseError.closeBracketExpected': 'A closing bracket ] is missing',
    'settings.source.parseError.endOfFileExpected': 'Extra content appears after the JSON value',
    'settings.source.parseError.invalidCommentToken': 'This comment is not valid',
    'settings.source.parseError.unexpectedEndOfComment': 'This comment is not closed',
    'settings.source.parseError.unexpectedEndOfString': 'This string is not closed',
    'settings.source.parseError.unexpectedEndOfNumber': 'This number is incomplete',
    'settings.source.parseError.invalidUnicode': 'This Unicode escape is not valid',
    'settings.source.parseError.invalidEscapeCharacter': 'This escape character is not valid',
    'settings.source.parseError.invalidCharacter': 'An invalid character was found',
    'settings.source.parseError.unknown': 'Invalid JSON syntax',

    'settings.integerControl.range': 'Enter a number between {{lower}} and {{upper}}.',
    'settings.integerControl.rangeWithUnit':
        'Enter a number between {{lower}} and {{upper}} {{unit}}.',
    'settings.integerControl.wholeNumber': 'Enter a whole number between {{lower}} and {{upper}}.',
    'settings.integerControl.wholeNumberWithUnit':
        'Enter a whole number between {{lower}} and {{upper}} {{unit}}.',

    'settings.argvRestart.prefix': 'Restart Caxri to apply the new ',
    'settings.argvRestart.namedOne': '{{titles}} setting.',
    'settings.argvRestart.namedOther': '{{titles}} settings.',
    'settings.argvRestart.unnamedOne': 'setting.',
    'settings.argvRestart.unnamedOther': 'settings.',
    'settings.argvRestart.listSeparator': ', ',
    'settings.argvRestart.listFinalSeparator': ' and ',

    'settings.row.skippedVersion.current': 'Currently skipping {{version}}.',
    'settings.row.skippedVersion.none': 'No version currently skipped.',
    'settings.row.archivedSessions.title': 'Archived Sessions',
    'settings.row.archivedSessions.description': 'Restore or permanently delete archived Sessions',
    'settings.row.archivedSessions.manage': 'Manage…',
    'settings.row.hosts.title': 'SSH Hosts',
    'settings.row.hosts.description':
        'Every machine this window reaches. Auto shows the detected system; a chosen icon replaces the name in the sidebar.',
    'settings.row.hostNames.title': 'Show Host Names Next to Icons',
    'settings.row.hostNames.description':
        'Off keeps the sidebar narrow: Session rows, and a Host with a chosen icon, show the icon alone, with the name in the tooltip.',
    'settings.row.mobileAccess.title': 'Mobile access',
    'settings.row.mobileAccess.description':
        'Pair Android phones on this local network to review scoped Agent Sessions and send short replies',
    'settings.row.hardwareAcceleration.title': 'Hardware acceleration',
    'settings.row.hardwareAcceleration.description':
        'Controls whether the whole app draws with your graphics hardware, including Terminal hardware acceleration below. Off, Caxri uses software rendering, which is slower but keeps working when graphics fail. Caxri only changes this after you confirm it, and a change takes effect after a restart.',
    'settings.row.hardwareAcceleration.offStatus':
        'Caxri starts with software rendering until this is turned back on.',
    'settings.row.remoteDebugging.title': 'Debugging port',
    'settings.row.remoteDebugging.description':
        'On, Caxri listens on 127.0.0.1:9224 and any program running on this Mac can attach to it over the Chrome DevTools Protocol. Whatever attaches can read every window, run code in it, and act as you. Nothing on another machine can reach that address. Off, nothing is listening. Applies to the installed app the next time it starts; a Caxri started from source always listens, on 127.0.0.1:9223.',
    'settings.row.delegationDepth.title': 'Delegation depth',
    'settings.row.delegationDepth.description':
        'How many times in a row an Agent may hand part of its job to another Agent.',
    'settings.row.delegationDepth.detail':
        '1 lets the Agent you started bring in one helper, which then finishes alone; 2 lets that helper bring in one more. Which Agents may be brought in is set by the delegation presets above.',
    'settings.row.delegationApproval.title': 'Let delegating Agents approve requests',
    'settings.row.delegationApproval.description':
        'Let the Agent that delegated a task approve the requests that fall within its own permission. Anything beyond it asks you.',
    'settings.row.delegationReadChildChat.title': 'Let Agents read delegated Chats',
    'settings.row.delegationReadChildChat.description':
        'An Agent that hands a task to another Agent in Chat can read what that Agent did so far, to check its progress without interrupting it.',
    'settings.row.delegationAutoHandBack.title': 'Hand back Sessions you leave',
    'settings.row.delegationAutoHandBack.description':
        'When you take over a delegated Session and then leave it alone for 30 minutes with its Agent idle, give it back to the Agent that delegated it so that Agent can continue.',
    'settings.row.agentSecrets.title': 'Secrets',
    'settings.row.agentSecrets.description':
        'API keys and tokens Agents can use in the commands they run. Values never appear in the conversation.',

    'settings.row.providerActions.title': 'Agent commands & skills',
    'settings.row.providerActions.description':
        'Customize slash commands and skill invocations shown in the Agent Commands & Skills picker. Project and user skills are discovered automatically.',
    'settings.row.providerActions.unavailable':
        'Actions and skills are unavailable for {{provider}}.',
    'settings.row.providerHooks.title': 'Lifecycle hooks',
    'settings.row.providerHooks.description.claude':
        'Agents running in Terminals use them to keep background Session state, unread marks, and notifications accurate; Chats never use them. Caxri adds only its own marked entries to ~/.claude/settings.json, and turning this off removes them. It only receives lifecycle phases, never prompt or response content. Restart Agent Terminals opened before lifecycle hooks were enabled.',
    'settings.row.providerHooks.description.codex':
        'Agents running in Terminals use them to keep background Session state, unread marks, and notifications accurate; Chats never use them. Caxri adds only its own marked entries to ~/.codex/hooks.json, and turning this off removes them. It only receives lifecycle phases, never prompt or response content. Restart Agent Terminals opened before lifecycle hooks were enabled.',
    'settings.row.providerHooks.description.grok':
        'Grok Build needs them to run in a Terminal, and also uses them to keep background Session state, unread marks, and notifications accurate; Chats never use them. Caxri adds only its own marked entry to ~/.grok/hooks/caxri.json, and turning this off removes it. It only receives lifecycle phases, never prompt or response content. Restart Agent Terminals opened before lifecycle hooks were enabled.',
    'settings.row.providerHooks.description.antigravity':
        'Antigravity needs them to run in a Terminal, and also uses them to keep background Session state, unread marks, and notifications accurate; Chats never use them. Caxri adds only its own marked entry to ~/.gemini/config/hooks.json, and turning this off removes it. It only receives lifecycle phases, never prompt or response content. Restart Agent Terminals opened before lifecycle hooks were enabled.',
    'settings.row.providerHooks.label': '{{provider}} lifecycle hooks',
    'settings.row.providerMessaging.title': 'Peer messaging',
    'settings.row.providerMessaging.description':
        'Lets this Agent send and receive short messages with other Agents through the Peer Inbox. Messages are never typed into the Terminal. Turning this off takes effect immediately; restart the Terminal only if messaging stays unavailable.',
    'settings.row.providerMessaging.label': '{{provider}} peer messaging',
    'settings.row.providerMessaging.unavailable': 'Unavailable for {{provider}}.',
    'settings.row.providerRecovery.title': 'Network error recovery',
    'settings.row.providerRecovery.description':
        'When the Agent stops on a network error Caxri recognizes, or on one of your extra patterns, Caxri waits, presses Esc, waits again, and sends “continue”. Off by default.',
    'settings.row.providerRecovery.label': '{{provider}} network error recovery',
    'settings.row.providerUsageGuard.title': 'Max usage limits',
    'settings.row.providerUsageGuard.description':
        'Pause new requests when a 5-hour or weekly window reaches your cap so remaining quota stays reserved for manual use. Changes take effect immediately.',
    'settings.row.claudeWindows.title': '5-hour windows',
    'settings.row.claudeWindows.description':
        'Start Claude subscription windows on a schedule so the first one of the day resets when your workday begins.',
    'settings.row.providerSkill.title': 'Caxri CLI skill',
    'settings.row.providerSkill.description':
        'Installation health of the bundled Caxri skill for this provider',
    'settings.row.providerExecutable.title': 'Executable',
    'settings.row.providerExecutable.description':
        'Command used to launch this Agent in new Terminals',
    'settings.row.providerExecutable.label': '{{provider}} executable',
    'settings.row.providerAutonomy.title': 'Let the Agent act without asking each time',
    'settings.row.providerAutonomy.description':
        'On, this Agent edits files and runs commands in its Terminal without stopping for your approval each time. Off, it asks before each action. Applies to Terminals started from now on, not ones already running.',
    'settings.row.providerAutonomy.label': 'Let {{provider}} act without asking each time',
    'settings.row.providerArgs.title': 'Initial arguments',
    'settings.row.providerArgs.description':
        'Passed on every launch. Write flags the way you would on the command line; a flag and its value can share a line.',
    'settings.row.providerArgs.label': '{{provider}} initial arguments',
    'settings.row.chatDefaults.title': 'Default model',
    'settings.row.chatDefaults.description':
        "The model and reasoning effort new Chats start with, and what a Chat's Reset to default goes back to. Switching in a Chat's picker changes only that Chat.",
} as const;
