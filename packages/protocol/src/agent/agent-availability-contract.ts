import { z } from 'zod';

import { agentProviderSchema } from './agents.js';

/**
 * Whether each Agent CLI can be found right now, answered without launching any Agent. The Server resolves each
 * provider's configured executable the same way a launch would, so "Not installed" in the New Session and New Terminal
 * menus agrees with what starting that Agent would do. Never carries an executable path or account details.
 */
const providerAvailabilitySchema = z.object({
    kind: agentProviderSchema,
    available: z.boolean(),
    /**
     * True only when the installed CLI's own status command reported that it is signed out (`claude auth status`,
     * `codex login status`). Absent when it is signed in, when the provider has no status command (Grok Build,
     * Antigravity), or when the check failed or timed out: the menus never claim a sign-in problem on no evidence.
     */
    needsSignIn: z.boolean().optional(),
});

export const agentAvailabilitySchema = z.object({
    providers: z.array(providerAvailabilitySchema),
});

export type AgentAvailability = z.infer<typeof agentAvailabilitySchema>;

/**
 * Both flags default to the full, cached read the Agent menus use.
 */
export const agentAvailabilityParametersSchema = z
    .object({
        /**
         * Resolve only whether each CLI is installed. Skips every sign-in probe, so a caller that needs just "is Codex
         * installed" (the always-mounted status bar) never starts a remote account round trip in the background.
         */
        installedOnly: z.boolean().optional(),
        /**
         * Bypass the Server's cached sign-in answers and wait for a fresh one, for a caller that knows the sign-in
         * state just changed. Without it a cached answer is served at once and refreshed in the background.
         */
        refresh: z.boolean().optional(),
    })
    .default({});

export type AgentAvailabilityParameters = z.infer<typeof agentAvailabilityParametersSchema>;
