import type { MobileAndroidCaseHandler } from '../mobile-android-case-registry';
import { executeMobileConnectionStatusScenario } from '../mobile-connection-status-scenario';
import { executeMobileSettingsRouteScenario } from '../mobile-settings-route-scenario';

export const handlers = {
    'MOB-CONNECTION-STATUS-ZH-01': executeMobileConnectionStatusScenario,
    'MOB-SETTINGS-ROUTE-01': executeMobileSettingsRouteScenario,
} satisfies Record<string, MobileAndroidCaseHandler>;
