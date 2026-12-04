import type { AgentChatItem, AgentChatPatchOperation } from '@caxri/protocol';
import { describe, expect, it, vi } from 'vitest';

import { ChatOnePasswordRequests } from '../one-password-requests';

function command(
    id: string,
    text: string,
    status: 'running' | 'completed' | 'failed' = 'running',
): AgentChatPatchOperation {
    const item = {
        id,
        type: 'command',
        command: text,
        status,
        output: '',
    } as unknown as AgentChatItem;
    return { op: 'upsertItem', item };
}

describe('ChatOnePasswordRequests', () => {
    it('reports the running op command and announces only when it changes', () => {
        const publish = vi.fn();
        const requests = new ChatOnePasswordRequests(publish);

        requests.observe('chat', [command('ls', 'ls -la')], true);
        expect(requests.command('chat')).toBeUndefined();
        expect(publish).not.toHaveBeenCalled();

        requests.observe('chat', [command('read', 'op read op://Vault/Item/field')], true);
        expect(requests.command('chat')).toBe('op read op://Vault/Item/field');
        expect(publish).toHaveBeenCalledTimes(1);

        // A streamed update to the same running item is not news.
        requests.observe('chat', [command('read', 'op read op://Vault/Item/field')], true);
        requests.observe('chat', [{ op: 'appendText', itemId: 'reply', delta: 'x' }], true);
        expect(publish).toHaveBeenCalledTimes(1);

        requests.observe(
            'chat',
            [command('read', 'op read op://Vault/Item/field', 'completed')],
            true,
        );
        expect(requests.command('chat')).toBeUndefined();
        expect(publish).toHaveBeenCalledTimes(2);
    });

    it('names the newest of several running calls and falls back when it ends', () => {
        const requests = new ChatOnePasswordRequests(() => {});
        requests.observe(
            'chat',
            [command('first', 'op whoami'), command('second', 'op vault list')],
            true,
        );
        expect(requests.command('chat')).toBe('op vault list');
        requests.observe('chat', [command('second', 'op vault list', 'failed')], true);
        expect(requests.command('chat')).toBe('op whoami');
    });

    it('clears on a settled turn, a history reset, and a forgotten Chat', () => {
        const publish = vi.fn();
        const requests = new ChatOnePasswordRequests(publish);

        requests.observe('chat', [command('read', 'op whoami')], true);
        requests.observe('chat', [{ op: 'state', state: { status: 'ready' } }], false);
        expect(requests.command('chat')).toBeUndefined();

        requests.observe('chat', [command('read', 'op whoami')], true);
        requests.observe('chat', [{ op: 'reset' }], true);
        expect(requests.command('chat')).toBeUndefined();

        publish.mockClear();
        requests.forget('chat');
        expect(publish).not.toHaveBeenCalled();
        requests.observe('chat', [command('read', 'op whoami')], true);
        requests.forget('chat');
        expect(requests.command('chat')).toBeUndefined();
        expect(publish).toHaveBeenCalledTimes(2);
    });
});
