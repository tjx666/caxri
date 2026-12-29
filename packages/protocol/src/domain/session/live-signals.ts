import { z } from 'zod';

import { identifierSchema } from '../identifiers.js';

/**
 * When a Session counts as running hot: its whole live footprint (every PTY Terminal's process tree plus every Chat
 * provider's) has stayed at or above `cpuPercent` for `sustainMs`. It cools once the reading drops below
 * `coolCpuPercent` for `coolMs`. The gap between the two lines keeps a tree hovering around one core from flickering.
 *
 * One core is far below the resource alert's 300% on purpose: several Sessions each holding a core spin the fans
 * without any single one crossing the alert, and the sidebar marker is how the user finds them. It never notifies; the
 * alert stays the one interrupting signal for a runaway tree.
 */
export const SESSION_HEAT_THRESHOLDS = {
    coolCpuPercent: 70,
    coolMs: 20_000,
    cpuPercent: 100,
    sustainMs: 60_000,
} as const;

const sessionHeatSchema = z.strictObject({
    /**
     * The latest summed `ps` `%cpu` across the Session's process trees; can exceed 100.
     */
    cpuPercent: z.number().nonnegative(),
    /**
     * When the reading first crossed {@link SESSION_HEAT_THRESHOLDS.cpuPercent} in this episode (epoch ms).
     */
    since: z.number().int().nonnegative(),
});

export type SessionHeat = z.infer<typeof sessionHeatSchema>;

/**
 * A macOS Keychain access dialog that a process of this Session raised and the user has not answered yet. Attribution
 * walks the requesting PID's parent chain up to a Terminal or Chat root Caxri started, so a prompt from an Agent's
 * subprocess (a CLI the Agent ran) lands on the Session that ran it. None of the user-specific display fields
 * (`command`, `executable`, `sessionTitle`, `projectTitle`) are ever written to logs; they appear in the floating
 * attribution HUD and sidebar tooltip only.
 */
const sessionKeychainPromptSchema = z.strictObject({
    /**
     * The requesting process's command line, redacted and shortened for display. Shown in the HUD and row tooltip only;
     * never logged.
     */
    command: z.string().max(512),
    /**
     * Requester executable basename parsed from securityd's prompt log (for example `bun` or `node`). Never logged.
     */
    executable: z.string().max(128).optional(),
    pid: z.number().int().positive(),
    projectTitle: z.string().max(200),
    provider: z.string().max(64).optional(),
    sessionTitle: z.string().max(200),
    /**
     * When securityd displayed the dialog (epoch ms).
     */
    since: z.number().int().nonnegative(),
});

export type SessionKeychainPrompt = z.infer<typeof sessionKeychainPromptSchema>;

/**
 * What kind of browser page an Agent or Session shell opened on the user's machine.
 */
const sessionBrowserAuthKindSchema = z.enum(['approval', 'login', 'open']);

export type SessionBrowserAuthKind = z.infer<typeof sessionBrowserAuthKindSchema>;

/**
 * A browser open (OAuth device login, approval page, or external web page) attributed to the Session that triggered it.
 * None of the user-specific display fields (`host`, `userCode`, `command`, `cwd`) are ever written to logs.
 */
const sessionBrowserAuthSchema = z.strictObject({
    id: identifierSchema,
    kind: sessionBrowserAuthKindSchema,
    /**
     * Target host from the parsed HTTP(S) URL. Shown in the HUD and sidebar tooltip only; never logged.
     */
    host: z.string().max(255),
    /**
     * Optional short human verification/device code (for example `ABCD-1234`). Never logged.
     */
    userCode: z.string().max(32).optional(),
    /**
     * Redacted, shortened requester command line for display only; never logged.
     */
    command: z.string().max(512),
    /**
     * Home-folded working directory for display only; never logged.
     */
    cwd: z.string().max(512),
    sessionTitle: z.string().max(200),
    projectTitle: z.string().max(200),
    provider: z.string().max(64).optional(),
    pid: z.number().int().nonnegative(),
    isRequesterAlive: z.boolean(),
    /**
     * When the browser open was observed (epoch ms).
     */
    since: z.number().int().nonnegative(),
});

export type SessionBrowserAuth = z.infer<typeof sessionBrowserAuthSchema>;

/**
 * Live, machine-observed facts about one Session that its record does not carry. Absent fields mean "nothing to show".
 */
const sessionSignalSchema = z.strictObject({
    browserAuth: sessionBrowserAuthSchema.optional(),
    heat: sessionHeatSchema.optional(),
    keychainPrompt: sessionKeychainPromptSchema.optional(),
});

export type SessionSignal = z.infer<typeof sessionSignalSchema>;

/**
 * Every Session with at least one live signal, keyed by Session ID. Small by construction: only hot Sessions, Sessions
 * with an open Keychain dialog, and Sessions with a recent browser open appear.
 */
export const sessionSignalsSchema = z.strictObject({
    sessions: z.record(identifierSchema, sessionSignalSchema),
});

export type SessionSignals = z.infer<typeof sessionSignalsSchema>;
