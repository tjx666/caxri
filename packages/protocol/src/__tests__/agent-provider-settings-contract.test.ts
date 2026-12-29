import { describe, expect, it } from 'vitest';

import { agentProviderIds, appSettingsSchema, methods } from '../index';

describe('agent provider settings wire contract', () => {
    it('rejects agent provider settings that omit a catalog provider', () => {
        const entry = {
            hooks: { enabled: false },
            launch: { executable: 'claude', args: [] },
            messaging: { enabled: true },
            usageGuard: { fiveHourMaxPercent: null, weeklyMaxPercent: null },
        };
        // The registry types its settings value as `ZodType<AppSettings>` (TS7056), so reach the field through the
        // same schema object it carries.
        expect(methods['settings.get'].result.shape.value).toBe(appSettingsSchema);
        const providersSchema = appSettingsSchema.shape['agents.providers'];
        expect(providersSchema.safeParse({ claude: entry }).success).toBe(false);
        const complete = Object.fromEntries(agentProviderIds.map((provider) => [provider, entry]));
        expect(providersSchema.safeParse(complete).success).toBe(true);
    });
});
