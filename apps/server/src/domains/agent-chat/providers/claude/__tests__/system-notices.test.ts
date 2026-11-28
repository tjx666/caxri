import { applyAgentChatOperation, emptyAgentChatSnapshot } from '@caxri/protocol';
import { describe, expect, it } from 'vitest';

import type { AgentChatSessionHost } from '../../../chat-provider';
import {
    applyClaudeFeedback,
    onClaudeApiRetry,
    onClaudeStatus,
    readableClaudeError,
} from '../system-notices';

describe('readableClaudeError', () => {
    it("keeps an API failure's status and message instead of its raw JSON body", () => {
        expect(
            readableClaudeError(
                'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"},"request_id":"req_1"}',
            ),
        ).toBe('API Error: 529 Overloaded');
    });

    it.each([
        'API Error: The response stopped arriving. The response above may be incomplete.',
        'API Error: 500 {not json}',
        'API Error: 500 {"type":"error"}',
        "You've hit your 5-hour limit",
    ])('passes %s through unchanged', (text) => {
        expect(readableClaudeError(text)).toBe(text);
    });
});

function harness() {
    let snapshot = emptyAgentChatSnapshot('terminal-1');
    const host: Pick<AgentChatSessionHost, 'apply' | 'lifecycle' | 'read'> = {
        read: () => snapshot,
        apply: (operations) => {
            snapshot = operations.reduce(applyAgentChatOperation, snapshot);
        },
        lifecycle: () => {},
    };
    return host;
}

describe('Claude system output visibility', () => {
    it.each([
        { subtype: 'hook_started', hook_name: 'Example' },
        {
            subtype: 'hook_progress',
            stdout: 'Routine hook output.',
            stderr: 'Diagnostic.',
            output: '{}',
        },
        { subtype: 'hook_response', outcome: 'success', stdout: '{}', stderr: '', output: '{}' },
        {
            subtype: 'hook_response',
            outcome: 'success',
            stdout: JSON.stringify({
                hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' },
            }),
            output: '',
        },
        { subtype: 'hook_response', outcome: 'cancelled', stdout: 'Cancelled.', exit_code: 130 },
        { subtype: 'unknown_diagnostic', content: 'Provider diagnostic.' },
    ])('keeps $subtype diagnostics out of the conversation', (frame) => {
        const host = harness();
        applyClaudeFeedback(host, frame);
        expect(host.read().items).toEqual([]);
    });

    it('keeps readable failure details without control JSON', () => {
        const host = harness();
        applyClaudeFeedback(host, {
            subtype: 'hook_response',
            hook_name: 'Example',
            outcome: 'error',
            exit_code: 1,
            output: 'Raw merged diagnostic.',
            stdout: '{}',
            stderr: 'Raw error diagnostic.',
        });
        expect(host.read().items).toEqual([
            expect.objectContaining({
                type: 'notice',
                kind: 'error',
                heading: {
                    kind: 'hook',
                    outcome: 'failed',
                    hook: 'Example',
                    session: true,
                    exitCode: 1,
                },
                message: 'Raw error diagnostic.',
            }),
        ]);
    });

    it.each(['informational', 'model_refusal_fallback', 'model_refusal_no_fallback'])(
        'preserves explicit %s feedback',
        (subtype) => {
            const host = harness();
            applyClaudeFeedback(host, {
                subtype,
                content: 'Explicit feedback.',
                stdout: '{}',
            });
            expect(host.read().items).toEqual([
                expect.objectContaining({ type: 'notice', message: 'Explicit feedback.' }),
            ]);
        },
    );

    it('preserves explicit local command results as a reply', () => {
        const host = harness();
        applyClaudeFeedback(host, {
            subtype: 'local_command_output',
            content: 'Command result.',
        });
        expect(host.read().items).toEqual([
            expect.objectContaining({
                type: 'notice',
                kind: 'output',
                heading: { kind: 'command' },
                message: 'Command result.',
            }),
        ]);
    });

    it('preserves long explicit feedback without turning unrelated fields into content', () => {
        const host = harness();
        const content = 'Synthetic feedback. '.repeat(250);
        applyClaudeFeedback(host, {
            subtype: 'informational',
            content,
            output: 'Diagnostic.',
        });
        expect(
            host
                .read()
                .items.map((item) => (item.type === 'notice' ? item.message : ''))
                .join(''),
        ).toBe(content);
    });
});

describe('Claude API retries', () => {
    it.each([
        [{ error_status: null, error: 'unknown' }, 'connection'],
        [{ error_status: 429, error: 'rate_limit' }, 'rateLimit'],
        [{ error_status: 529, error: 'overloaded' }, 'overloaded'],
        [{ error_status: 500, error: 'server_error' }, 'server'],
        [{ error_status: 400, error: 'invalid_request' }, 'other'],
    ])('names the cause of %o as %s, with the attempt against the limit', (failure, cause) => {
        const host = harness();
        host.apply([{ op: 'state', state: { activeTurnId: 'turn-1' } }]);
        onClaudeApiRetry(host, { attempt: 2, max_retries: 10, ...failure });
        expect(host.read().items).toEqual([
            {
                id: 'turn-1:retry',
                turnId: 'turn-1',
                type: 'notice',
                kind: 'retrying',
                retry: { cause, attempt: 2, maxAttempts: 10 },
            },
        ]);
    });
});

describe('Claude retry notice resolution', () => {
    function retryHarness() {
        const host = harness();
        host.apply([{ op: 'state', state: { activeTurnId: 'turn-1' } }]);
        return host;
    }
    const retryOf = (host: ReturnType<typeof harness>) =>
        host.read().items.find((item) => item.type === 'notice' && item.kind === 'retrying');

    it('settles the retry once the turn streams a reply, and reopens it on a later retry', () => {
        const host = retryHarness();
        onClaudeApiRetry(host, { attempt: 2, max_retries: 5, error_status: null });
        expect(retryOf(host)).toMatchObject({ retry: { attempt: 2 } });
        expect(retryOf(host)).not.toHaveProperty('retry.resolved');

        host.apply([
            {
                op: 'upsertItem',
                item: {
                    id: 'a1',
                    turnId: 'turn-1',
                    type: 'agentMessage',
                    text: 'Hi',
                    streaming: true,
                },
            },
        ]);
        expect(retryOf(host)).toMatchObject({ retry: { attempt: 2, resolved: true } });

        onClaudeApiRetry(host, { attempt: 3, max_retries: 5, error_status: null });
        expect(retryOf(host)).toMatchObject({ retry: { attempt: 3 } });
        expect(retryOf(host)).not.toHaveProperty('retry.resolved');
    });

    it('does not settle on the user message, or on progress from another turn', () => {
        const host = retryHarness();
        onClaudeApiRetry(host, { attempt: 1, error_status: null });
        host.apply([
            {
                op: 'upsertItem',
                item: { id: 'u', turnId: 'turn-1', type: 'userMessage', text: 'x' },
            },
            {
                op: 'upsertItem',
                item: {
                    id: 'a0',
                    turnId: 'turn-0',
                    type: 'agentMessage',
                    text: 'old',
                    streaming: false,
                },
            },
        ]);
        expect(retryOf(host)).not.toHaveProperty('retry.resolved');
    });
});

describe('a failed compaction', () => {
    const error = 'Error during compaction: Example limit reached';
    const command = {
        type: 'assistant',
        uuid: 'command',
        local_command_run: { command: 'compact', args: '' },
        local_command_outcome: { kind: 'failed' },
        local_command_source: `<local-command-stderr>${error}</local-command-stderr>`,
    };
    const status = {
        subtype: 'status',
        status: null,
        compact_result: 'failed',
        compact_error: error,
    };

    function inTurn() {
        const host = harness();
        host.apply([{ op: 'state', state: { activeTurnId: 'turn' } }]);
        return host;
    }

    it.each([
        ['status first', true],
        ['command first', false],
    ])('shows the error once (%s)', (_order, isStatusFirst) => {
        const host = inTurn();
        host.apply([{ op: 'state', state: { operation: 'compacting' } }]);
        if (isStatusFirst) onClaudeStatus(host, status);
        applyClaudeFeedback(host, command);
        if (!isStatusFirst) onClaudeStatus(host, status);
        expect(host.read().items.filter((item) => item.type === 'notice')).toHaveLength(1);
        expect(host.read().operation).toBeUndefined();
    });

    it('still shows a later failure outside the turn', () => {
        const host = harness();
        onClaudeStatus(host, status);
        onClaudeStatus(host, { ...status, uuid: 'second' });
        expect(host.read().items).toHaveLength(2);
    });
});
