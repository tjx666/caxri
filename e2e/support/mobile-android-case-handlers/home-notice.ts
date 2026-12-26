import type { MobileAndroidCaseHandler } from '../mobile-android-case-registry';
import { executeMobileHomeNoticeSettleScenario } from '../mobile-home-notice-scenario';
import { executeMobileHomeReconnectNoticeScenario } from '../mobile-home-reconnect-notice-scenario';
import {
    executeMobileSessionIslandHeaderScenario,
    executeMobileUpdateLaterAfterFailureScenario,
    executeMobileUpdateNoticeColdStartScenario,
} from '../mobile-update-notice-scenarios';

export const handlers = {
    'MOB-SESSION-NOTICE-SETTLE-01': executeMobileHomeNoticeSettleScenario,
    'MOB-SESSION-NOTICE-RECONNECT-01': executeMobileHomeReconnectNoticeScenario,
    'MOB-UPDATE-NOTICE-01': executeMobileUpdateNoticeColdStartScenario,
    'MOB-UPDATE-LATER-01': executeMobileUpdateLaterAfterFailureScenario,
    'MOB-SESSION-ISLAND-HEADER-01': executeMobileSessionIslandHeaderScenario,
} satisfies Record<string, MobileAndroidCaseHandler>;
