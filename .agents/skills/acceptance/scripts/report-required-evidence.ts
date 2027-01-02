import { lstat, readFile, realpath } from 'node:fs/promises';
import { extname, isAbsolute, join, resolve } from 'node:path';

import { z } from 'zod';

import { isInside } from './report-paths';
import type { REQUIRED_EVIDENCE_TYPES } from './report-plan-schema';

const TERMINAL_EVIDENCE_SOURCES = ['captured', 'imported', 'authored'] as const;
export type TerminalEvidenceSource = (typeof TERMINAL_EVIDENCE_SOURCES)[number];
type RequiredEvidenceType = (typeof REQUIRED_EVIDENCE_TYPES)[number];

export interface ValidatedEvidenceEntry {
    terminalSource?: TerminalEvidenceSource;
    type: RequiredEvidenceType;
}

interface EvidenceRequirement {
    provenance?: 'execution';
    source?: string;
    type: string;
}

interface CitedEvidence {
    path: string;
    source?: string;
    terminalSource?: TerminalEvidenceSource;
    type: string;
}

const terminalArtifactSchema = z.object({
    path: z.string().min(1),
});

const terminalBundleSchema = z.looseObject({
    artifacts: z
        .looseObject({
            cast: terminalArtifactSchema.nullable().optional(),
            output: terminalArtifactSchema.nullable().optional(),
            stderr: terminalArtifactSchema.nullable().optional(),
            stdout: terminalArtifactSchema.nullable().optional(),
        })
        .optional(),
    source: z.looseObject({
        kind: z.enum(TERMINAL_EVIDENCE_SOURCES),
    }),
    version: z.literal(1),
});

function evidenceTypeForPath(path: string): RequiredEvidenceType {
    const extension = extname(path).toLowerCase();
    if (extension === '.gif') return 'gif';
    if (['.png', '.jpg', '.jpeg', '.webp', '.svg', '.bmp'].includes(extension)) {
        return 'screenshot';
    }
    if (['.mp4', '.webm', '.mov', '.m4v'].includes(extension)) return 'video';
    if (['.html', '.htm'].includes(extension)) return 'dom_snapshot';
    if (['.md', '.markdown'].includes(extension)) return 'markdown';
    return 'text';
}

async function assertBundleRegularFile(
    canonicalBundleDirectory: string,
    relativePath: string,
    evidence: string,
): Promise<string> {
    if (isAbsolute(relativePath)) {
        throw new Error(
            `Terminal evidence bundle ${evidence} has absolute artifact path: ${relativePath}`,
        );
    }
    const candidate = resolve(canonicalBundleDirectory, relativePath);
    let canonicalFile: string;
    try {
        canonicalFile = await realpath(candidate);
    } catch {
        throw new Error(`Terminal evidence bundle ${evidence} is missing ${relativePath}`);
    }
    if (!isInside(canonicalBundleDirectory, canonicalFile)) {
        throw new Error(
            `Terminal evidence bundle ${evidence} escapes its directory: ${relativePath}`,
        );
    }
    const metadata = await lstat(canonicalFile);
    if (!metadata.isFile()) {
        throw new Error(
            `Terminal evidence bundle ${evidence} artifact is not a regular file: ${relativePath}`,
        );
    }
    return canonicalFile;
}

async function validateTerminalEvidenceBundle(
    canonicalBundleDirectory: string,
    evidence: string,
): Promise<TerminalEvidenceSource> {
    const metadataPath = await assertBundleRegularFile(
        canonicalBundleDirectory,
        'terminal.json',
        evidence,
    );
    let parsedRaw: unknown;
    try {
        parsedRaw = JSON.parse(await readFile(metadataPath, 'utf8'));
    } catch (error: unknown) {
        throw new Error(`Terminal evidence bundle ${evidence} has invalid terminal.json`, {
            cause: error,
        });
    }
    const bundle = terminalBundleSchema.parse(parsedRaw);
    const artifactPaths = [
        bundle.artifacts?.stdout?.path,
        bundle.artifacts?.stderr?.path,
        bundle.artifacts?.output?.path,
        bundle.artifacts?.cast?.path,
    ].filter((path): path is string => typeof path === 'string');

    for (const artifactPath of artifactPaths) {
        // Sequential validation keeps missing-artifact error reporting deterministic.
        // eslint-disable-next-line no-await-in-loop
        await assertBundleRegularFile(canonicalBundleDirectory, artifactPath, evidence);
    }

    const transcriptCandidate = join(canonicalBundleDirectory, 'transcript.txt');
    try {
        const transcriptStats = await lstat(transcriptCandidate);
        if (transcriptStats.isSymbolicLink()) {
            await assertBundleRegularFile(canonicalBundleDirectory, 'transcript.txt', evidence);
        }
    } catch (error: unknown) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (code !== 'ENOENT') throw error;
    }

    return bundle.source.kind;
}

/**
 * Validates an evidence entry path inside `assets/`, supporting both regular files and `terminal` evidence bundle
 * directories produced by `lh acceptance run evidence capture|import`.
 */
export async function validateEvidenceEntry(
    directory: string,
    evidence: string,
): Promise<ValidatedEvidenceEntry> {
    if (isAbsolute(evidence)) throw new Error(`Evidence path must be relative: ${evidence}`);
    const normalized = evidence.replaceAll('\\', '/');
    if (normalized !== 'assets' && !normalized.startsWith('assets/')) {
        throw new Error(`Evidence path must stay under assets/: ${evidence}`);
    }
    const canonicalAssets = await realpath(join(directory, 'assets'));
    let canonicalEvidence: string;
    try {
        canonicalEvidence = await realpath(resolve(directory, evidence));
    } catch {
        throw new Error(`Evidence file does not exist: ${evidence}`);
    }
    if (!isInside(canonicalAssets, canonicalEvidence)) {
        throw new Error(`Evidence path must stay under assets/: ${evidence}`);
    }
    const metadata = await lstat(canonicalEvidence);
    if (metadata.isDirectory()) {
        return {
            terminalSource: await validateTerminalEvidenceBundle(canonicalEvidence, evidence),
            type: 'terminal',
        };
    }
    if (!metadata.isFile()) throw new Error(`Evidence path is not a file: ${evidence}`);
    return { type: evidenceTypeForPath(evidence) };
}

function hasExecutionProvenance(cited: CitedEvidence): boolean {
    return (
        cited.type === 'terminal' &&
        (cited.terminalSource === 'captured' || cited.terminalSource === 'imported')
    );
}

function isSatisfiedBy(cited: CitedEvidence, required: EvidenceRequirement): boolean {
    const isTypeMatches =
        cited.type === required.type || (required.type === 'text' && cited.type === 'terminal');
    if (!isTypeMatches) return false;
    if (required.source && cited.source !== required.source) return false;
    if (required.provenance === 'execution') return hasExecutionProvenance(cited);
    return true;
}

/**
 * A cited file of the right medium whose evidence entry names no or another `source` reads, in the bare "missing"
 * message, as if the capture never happened, although the device receipt already records its framebuffer source. Name
 * the entry and the field to set instead.
 */
function requirementHint(required: EvidenceRequirement, cited: readonly CitedEvidence[]): string {
    if (required.provenance === 'execution') {
        const authored = cited.find(
            ({ terminalSource, type }) => type === 'terminal' && terminalSource === 'authored',
        );
        if (authored) {
            return ` (terminal bundle ${authored.path} has source.kind "authored"; provenance "execution" requires a "captured" or "imported" bundle)`;
        }
        return ' (requires a captured or imported terminal bundle)';
    }
    const candidate = required.source && cited.find(({ type }) => type === required.type);
    if (!candidate) return '';
    const declared = candidate.source
        ? `declares "source": "${candidate.source}"`
        : 'has no "source"';
    return ` (the evidence entry for ${candidate.path} ${declared}; set "source": "${required.source}" on it)`;
}

/**
 * Fails a non-blocked case whose cited evidence lacks a medium the frozen plan requires.
 */
export function assertRequiredEvidence(
    caseId: string,
    requirements: readonly EvidenceRequirement[],
    cited: readonly CitedEvidence[],
): void {
    const missing = requirements.filter((required) =>
        cited.every((item) => !isSatisfiedBy(item, required)),
    );
    if (missing.length === 0) return;
    const labels = missing.map((required) => {
        const base = required.source ? `${required.type}:${required.source}` : required.type;
        const suffix = required.provenance ? `[provenance=${required.provenance}]` : '';
        return `${base}${suffix}${requirementHint(required, cited)}`;
    });
    throw new Error(`Case ${caseId} is missing required evidence: ${labels.join(', ')}`);
}
