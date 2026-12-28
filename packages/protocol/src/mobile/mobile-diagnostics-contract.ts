import { z } from 'zod';

import type { MethodSpec } from '../transport/method-spec.js';
import { commandPolicy } from '../transport/method-spec.js';

/**
 * Why the app's previous process ended abnormally, from Android's `ApplicationExitInfo` reason. A user swipe, an
 * update, or an ordinary background kill is never reported, so every value names a failure.
 */
const mobileExitReasonSchema = z.enum([
    'crash',
    'crash-native',
    'anr',
    'low-memory',
    'initialization-failure',
    'excessive-resource-usage',
]);

/**
 * A fully qualified Java class name, such as `java.lang.OutOfMemoryError`. The exception message and stack never leave
 * the phone, since either may quote Session or file content.
 */
const javaClassNameSchema = z
    .string()
    .max(256)
    .regex(/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/u);

const mobileAppVersionSchema = z
    .string()
    .regex(/^\d{1,4}\.\d{1,3}\.\d{1,3}$/u)
    .max(16);

/**
 * Android's `versionCode` of the reporting build.
 */
const mobileBuildNumberSchema = z.number().int().positive().max(2_100_000_000);

export const mobileReportExitParametersSchema = z.strictObject({
    reason: mobileExitReasonSchema,
    /**
     * When the process ended, in epoch milliseconds; together with the device it identifies one exit.
     */
    exitedAt: z.number().int().positive(),
    exceptionClass: javaClassNameSchema.optional(),
    appVersion: mobileAppVersionSchema,
    /**
     * Android's `versionCode` of the build that exited.
     */
    buildNumber: mobileBuildNumberSchema,
});

/**
 * Closed set of Session home notice slots, plus `'none'` when no notice is drawn or selected.
 */
const mobileHomeNoticeKindSchema = z.enum([
    'none',
    'connection-stale',
    'connection-unverified',
    'list-error',
    'saved-copy',
    'update-available',
    'update-mismatch',
    'update-required',
]);

const mobileHomeNoticeEventSchema = z.enum([
    'shown',
    'layout',
    'layout-collapsed',
    'dismiss-pressed',
    'hidden',
    'banner-unmounted',
    'notice-unmounted',
    'settled',
]);

const mobileHomeNoticeConnectionSchema = z.enum(['none', 'stale', 'unverified']);

const mobileHomeNoticeConnectionStatusSchema = z.enum([
    'booting',
    'connected',
    'connecting',
    'revoked',
    'stale',
    'storage-error',
    'unpaired',
    'unverified',
    'version-mismatch',
]);

const mobileHomeNoticeRouteSchema = z.enum(['none', 'direct', 'relay']);

const mobileHomeNoticeUpdateCheckStatusSchema = z.enum([
    'available',
    'checking',
    'failed',
    'idle',
    'unsupported',
    'upToDate',
]);

const mobileHomeNoticeUpdatePhaseSchema = z.enum(['idle', 'downloading', 'installing', 'failed']);

const boundedDpSchema = z.number().int().min(-10_000).max(20_000);

/**
 * Content-free diagnostic transition for the Session home update banner (`mobile_gateway.home_notice`). Carries only
 * closed enums, booleans, integer timestamps/counters, and integer dp layout bounds.
 */
export const mobileReportHomeNoticeParametersSchema = z.strictObject({
    bootedAt: z.number().int().positive(),
    seq: z.number().int().positive().max(32),
    event: mobileHomeNoticeEventSchema,
    elapsedMs: z.number().int().nonnegative().max(86_400_000),
    sinceShownMs: z.number().int().nonnegative().max(86_400_000),
    fromKind: mobileHomeNoticeKindSchema,
    toKind: mobileHomeNoticeKindSchema,
    topCandidate: mobileHomeNoticeKindSchema,
    connection: mobileHomeNoticeConnectionSchema,
    connectionStatus: mobileHomeNoticeConnectionStatusSchema,
    connectionEpoch: z.number().int().nonnegative().max(1_000_000),
    route: mobileHomeNoticeRouteSchema,
    isFresh: z.boolean(),
    isForeground: z.boolean(),
    isListVisible: z.boolean(),
    isListErrorShown: z.boolean(),
    isSavedCopy: z.boolean(),
    hasLoaded: z.boolean(),
    updateCheckStatus: mobileHomeNoticeUpdateCheckStatusSchema,
    updatePhase: mobileHomeNoticeUpdatePhaseSchema,
    hasUpdate: z.boolean(),
    updateVersionCode: mobileBuildNumberSchema.nullable(),
    isDismissed: z.boolean(),
    dismissedByPress: z.boolean(),
    isBannerMounted: z.boolean(),
    layoutHeightDp: boundedDpSchema.nullable(),
    layoutWidthDp: boundedDpSchema.nullable(),
    layoutYDp: boundedDpSchema.nullable(),
    measuredHeightDp: boundedDpSchema.nullable(),
    measuredWidthDp: boundedDpSchema.nullable(),
    measuredYDp: boundedDpSchema.nullable(),
    noticeMountCount: z.number().int().positive().max(10_000),
    appVersion: mobileAppVersionSchema,
    buildNumber: mobileBuildNumberSchema,
    androidApiLevel: z.number().int().positive().max(1_000).optional(),
});

/**
 * Diagnostics a paired phone reports about itself; see `docs/mobile/diagnostics.md`. Every role may report, since the
 * report reads no Desktop data.
 */
export const mobileDiagnosticsMethods = {
    'mobile.diagnostics.reportExit': {
        ...commandPolicy('server', 'control', ['sessions.read']),
        params: mobileReportExitParametersSchema,
        result: z.null(),
    },
    'mobile.diagnostics.reportHomeNotice': {
        ...commandPolicy('server', 'control', ['sessions.read']),
        params: mobileReportHomeNoticeParametersSchema,
        result: z.null(),
    },
} as const satisfies Record<string, MethodSpec>;

export type MobileExitReason = z.infer<typeof mobileExitReasonSchema>;
export type MobileHomeNoticeKind = z.infer<typeof mobileHomeNoticeKindSchema>;
export type MobileReportExitParameters = z.infer<typeof mobileReportExitParametersSchema>;
export type MobileReportHomeNoticeParameters = z.infer<
    typeof mobileReportHomeNoticeParametersSchema
>;
