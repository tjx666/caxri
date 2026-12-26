import type { MobileAndroidCaseDefinition } from '../mobile-android-cases';

/**
 * The notices that float over the top of the phone screen (`MOB-SESSION-NOTICE-*`, the update offer, and the
 * Reconnecting notice over an open Session). Handlers live in
 * `e2e/support/mobile-android-case-handlers/home-notice.ts`.
 */
export const cases = {
    'MOB-SESSION-NOTICE-SETTLE-01': {
        desktopProfile: 'managed-by-isolated-e2e',
        media: ['screenshot', 'video'],
        recordingOwner: 'scenario',
        scenario: 'session-home-notice-settle',
    },
    'MOB-SESSION-NOTICE-RECONNECT-01': {
        desktopProfile: 'managed-by-isolated-e2e',
        media: ['screenshot', 'video'],
        recordingOwner: 'scenario',
        scenario: 'session-home-reconnect-notice',
    },
    'MOB-UPDATE-NOTICE-01': {
        desktopProfile: 'managed-by-isolated-e2e',
        media: ['screenshot', 'video'],
        recordingOwner: 'scenario',
        scenario: 'mobile-update-notice-cold-start',
    },
    'MOB-UPDATE-LATER-01': {
        appLocale: 'zh-CN',
        desktopProfile: 'managed-by-isolated-e2e',
        media: ['screenshot'],
        recordingOwner: 'adapter',
        scenario: 'mobile-update-later-after-failure',
    },
    'MOB-SESSION-ISLAND-HEADER-01': {
        desktopProfile: 'managed-by-isolated-e2e',
        media: ['screenshot'],
        recordingOwner: 'adapter',
        scenario: 'session-island-header',
    },
} as const satisfies Record<string, MobileAndroidCaseDefinition>;
