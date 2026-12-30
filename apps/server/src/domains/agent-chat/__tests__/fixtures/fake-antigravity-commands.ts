import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';

type EmitUpdate = (payload: Record<string, unknown>, isRecorded?: boolean) => void;

const FAKE_ANTIGRAVITY_COMMANDS = [
    { name: 'logout', description: 'Sign out of Antigravity', input: null },
    { name: 'compact', description: 'Compact conversation', input: null },
    { name: 'review-pr', description: 'Review the open pull request', input: null },
    {
        name: 'goal',
        description: 'Run until the specified goal is completely finished',
        input: { hint: '<objective>' },
    },
];

export async function fakeAntigravityCommandReply(
    text: string,
    update: EmitUpdate,
    isCancelled: () => boolean,
): Promise<string | undefined> {
    if (text.includes('in-band error'))
        return '\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n';
    if (text.includes('in-band quota')) return '\n⚠ You have exhausted your quota on this model.\n';
    if (text.trim() === '/compact noop') return 'Nothing to compact.';
    if (text.trim() === '/compact') {
        update({ sessionUpdate: 'usage_update', used: 950_000, size: 1_000_000 });
        return 'Compacted.';
    }
    if (text.startsWith('/goal ')) {
        for (let index = 0; index < 4 && !isCancelled(); index += 1) {
            // eslint-disable-next-line no-await-in-loop -- brief pause so tests can observe active goal state
            await delay(25);
        }
        return `Goal finished: ${text.slice('/goal '.length).trim()}`;
    }
    return undefined;
}

export function maybeRejectStaleModelOnce(configId: unknown, value: string): void {
    const staleFlagPath = process.env.FAKE_ANTIGRAVITY_STALE_MODEL_ONCE_FILE;
    if (staleFlagPath && configId === 'model' && !fs.existsSync(staleFlagPath)) {
        fs.writeFileSync(staleFlagPath, 'rejected-once');
        const error = new Error('Invalid params') as Error & { code?: number; data?: unknown };
        error.code = -32_602;
        error.data = { details: `Unknown model ID: ${value}` };
        throw error;
    }
}

export function openingAntigravityCommands() {
    if (process.env.FAKE_ANTIGRAVITY_OMIT_COMPACT_ALWAYS === '1')
        return FAKE_ANTIGRAVITY_COMMANDS.filter((command) => command.name !== 'compact');
    const omitFlagPath = process.env.FAKE_ANTIGRAVITY_OMIT_COMPACT_ONCE_FILE;
    if (omitFlagPath && !fs.existsSync(omitFlagPath)) {
        fs.writeFileSync(omitFlagPath, 'omitted-once');
        return FAKE_ANTIGRAVITY_COMMANDS.filter((command) => command.name !== 'compact');
    }
    return FAKE_ANTIGRAVITY_COMMANDS;
}

export function shouldReturnEmptyModelsOnce(): boolean {
    if (process.env.FAKE_ANTIGRAVITY_EMPTY_MODELS_ALWAYS === '1') return true;
    const stateDirectory = process.env.FAKE_ANTIGRAVITY_STATE_DIR;
    if (stateDirectory && fs.existsSync(path.join(stateDirectory, 'empty-models-always')))
        return true;
    const countFile = process.env.FAKE_ANTIGRAVITY_EMPTY_MODELS_COUNT_FILE;
    const targetCount = Number(process.env.FAKE_ANTIGRAVITY_EMPTY_MODELS_COUNT ?? '0');
    if (countFile && Number.isSafeInteger(targetCount) && targetCount > 0) {
        const seen = fs.existsSync(countFile)
            ? Number(fs.readFileSync(countFile, 'utf8').trim()) || 0
            : 0;
        if (seen >= targetCount) return false;
        fs.writeFileSync(countFile, String(seen + 1));
        return true;
    }
    const emptyFlagPath = process.env.FAKE_ANTIGRAVITY_EMPTY_MODELS_ONCE_FILE;
    if (!emptyFlagPath || fs.existsSync(emptyFlagPath)) return false;
    fs.writeFileSync(emptyFlagPath, 'empty-once');
    return true;
}
