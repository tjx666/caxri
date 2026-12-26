import { z } from 'zod';

import { identifierSchema } from '../../domain/identifiers.js';
import type { MethodSpec } from '../../transport/method-spec.js';
import { commandPolicy } from '../../transport/method-spec.js';

/**
 * Matches a canonical HTML render snapshot identifier (`htmlr-` plus 24 lowercase hex digits).
 */
export const HTML_RENDER_ID_PATTERN = /^htmlr-[\da-f]{24}$/u;

/**
 * Finds HTML render identifiers inside command output during replay.
 */
export const HTML_RENDER_ID_SCAN_PATTERN = /\bhtmlr-[\da-f]{24}\b/gu;

export const MAX_HTML_RENDER_BYTES = 4 * 1024 * 1024;
export const MAX_HTML_RENDER_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_HTML_RENDER_IMAGES = 32;
export const MAX_HTML_RENDER_TOTAL_IMAGE_READ_BYTES = 16 * 1024 * 1024;
export const MAX_HTML_RENDER_TITLE_LENGTH = 200;
export const HTML_RENDER_MIN_HEIGHT = 80;
export const HTML_RENDER_MAX_INLINE_HEIGHT = 1200;
export const HTML_RENDER_DEFAULT_HEIGHT = 360;
export const HTML_RENDER_MAX_FIT_HEIGHT = 4000;
export const MAX_HTML_RENDERS_PER_TURN = 10;
export const MAX_HTML_RENDER_PROFILE_BYTES = 256 * 1024 * 1024;
const MAX_HTML_RENDER_SOURCE_PATH_LENGTH = 4096;
export const MOBILE_HTML_RENDER_CHUNK_LENGTH = 45_000;

const utf8Encoder = new TextEncoder();

export const htmlRenderIdSchema = z.string().regex(HTML_RENDER_ID_PATTERN);
const htmlRenderTitleSchema = z.string().trim().min(1).max(MAX_HTML_RENDER_TITLE_LENGTH);
const htmlRenderHeightSchema = z
    .number()
    .int()
    .min(HTML_RENDER_MIN_HEIGHT)
    .max(HTML_RENDER_MAX_INLINE_HEIGHT);

/**
 * Public reference to an immutable HTML card mounted on one Chat turn.
 */
const agentChatHtmlRenderReferenceSchema = z.strictObject({
    renderId: htmlRenderIdSchema,
    title: htmlRenderTitleSchema,
    height: htmlRenderHeightSchema.optional(),
});

/**
 * Bounded list of HTML cards mounted on a single turn.
 */
export const agentChatTurnHtmlRendersSchema = z
    .array(agentChatHtmlRenderReferenceSchema)
    .max(MAX_HTML_RENDERS_PER_TURN);

export type AgentChatHtmlRenderReference = z.infer<typeof agentChatHtmlRenderReferenceSchema>;

const htmlRenderCreateParametersSchema = z.strictObject({
    html: z
        .string()
        .min(1)
        .max(MAX_HTML_RENDER_BYTES)
        .refine(
            (value) => utf8Encoder.encode(value).length <= MAX_HTML_RENDER_BYTES,
            `HTML document exceeds ${MAX_HTML_RENDER_BYTES} bytes`,
        ),
    title: htmlRenderTitleSchema,
    height: htmlRenderHeightSchema.optional(),
    sourcePath: z.string().min(1).max(MAX_HTML_RENDER_SOURCE_PATH_LENGTH).optional(),
    requestId: identifierSchema.optional(),
});

const htmlRenderCreateResultSchema = z.strictObject({
    renderId: htmlRenderIdSchema,
});

const htmlRenderReadResultSchema = z.strictObject({
    renderId: htmlRenderIdSchema,
    title: htmlRenderTitleSchema,
    height: htmlRenderHeightSchema.optional(),
    html: z.string().min(1).max(MAX_HTML_RENDER_BYTES),
    byteSize: z.number().int().positive().max(MAX_HTML_RENDER_BYTES),
    createdAt: z.number().int().nonnegative(),
});

export const mobileHtmlRenderChunkResultSchema = z.strictObject({
    renderId: htmlRenderIdSchema,
    title: htmlRenderTitleSchema,
    height: htmlRenderHeightSchema.optional(),
    totalBytes: z.number().int().positive().max(MAX_HTML_RENDER_BYTES),
    sha256: z.string().regex(/^[\da-f]{64}$/u),
    chunkIndex: z.number().int().nonnegative(),
    chunkCount: z.number().int().positive(),
    data: z
        .string()
        .max(MOBILE_HTML_RENDER_CHUNK_LENGTH)
        .regex(/^[\d+/A-Za-z]*={0,2}$/u),
});

export type HtmlRenderCreateResult = z.infer<typeof htmlRenderCreateResultSchema>;
export type HtmlRenderReadResult = z.infer<typeof htmlRenderReadResultSchema>;
export type MobileHtmlRenderChunkResult = z.infer<typeof mobileHtmlRenderChunkResultSchema>;

/**
 * Public Server methods for publishing and reading Agent Chat HTML render snapshots.
 */
export const agentHtmlRenderMethods = {
    /**
     * Publishes a self-contained HTML snapshot for the calling Agent Chat turn. Requires an Agent Endpoint principal
     * with `agents.render`; Server Core rejects Desktop and human CLI principals even when capability checks pass.
     */
    'agent.htmlRender.create': {
        ...commandPolicy('server', 'write', ['agents.render']),
        params: htmlRenderCreateParametersSchema,
        result: htmlRenderCreateResultSchema,
    },
    /**
     * Reads one immutable HTML snapshot authorized for `terminalId` (or an archived `versionId` belonging to it).
     */
    'agentChat.readHtmlRender': {
        ...commandPolicy('server', 'read'),
        params: z.strictObject({
            terminalId: identifierSchema,
            renderId: htmlRenderIdSchema,
            versionId: z.string().min(1).max(200).optional(),
        }),
        result: htmlRenderReadResultSchema,
    },
} as const satisfies Record<string, MethodSpec>;

const htmlRenderCallerSchema = z.strictObject({
    projectId: identifierSchema,
    sessionId: identifierSchema,
    terminalId: identifierSchema,
    endpointId: identifierSchema,
    generation: z.number().int().nonnegative(),
});

/**
 * Internal Server operation invoked by the authenticated Agent Endpoint bridge after resolving the caller identity.
 */
export const agentHtmlRenderInternalMethods = {
    'agent.htmlRender.createInternal': {
        ...commandPolicy('server', 'write'),
        params: htmlRenderCreateParametersSchema.extend({
            caller: htmlRenderCallerSchema,
        }),
        result: htmlRenderCreateResultSchema,
    },
} as const satisfies Record<string, MethodSpec>;
