import type { AgentChatTask } from '@caxri/protocol';
import { MAX_AGENT_CHAT_TASKS } from '@caxri/protocol';

import type { ChatTaskList } from '../../../tasks/task-list';
import type { FileStatStamp, FileTail, SwarmMember } from './brain-files';
import {
    antigravityTranscriptPath,
    emptyFileTail,
    isSafeAntigravityConversationId,
    listAntigravitySubagentIds,
    readAntigravitySubagentMetadata,
    seedFileTailAtEnd,
} from './brain-files';

/**
 * Bounded in-memory roster of tracked Antigravity subagents and Swarm workers, plus their retired cursors from before a
 * session resume.
 */

export interface TrackedChild {
    id: string;
    kind: 'subagent' | 'swarm';
    title: string;
    agentType: string;
    model?: string;
    status: AgentChatTask['status'];
    startedAt: number;
    tail: FileTail;
    stepCursor: number;
    totalTokens: number;
    toolUses: number;
    lastToolName?: string;
    summary?: string;
    repliedToParent: boolean;
    turnEnded: boolean;
    needsFinalDrain: boolean;
    metaStat?: FileStatStamp;
    /**
     * A Swarm worker currently asleep on the board (`wake_mode`), shown as completed until woken again.
     */
    isSwarmIdle: boolean;
}

export function subagentMetaLabel(meta: { role?: string; typeName?: string }): string | undefined {
    const role = meta.role?.trim();
    if (role) return role;
    const typeName = meta.typeName?.trim();
    return typeName && typeName.length > 0 ? typeName : undefined;
}

export function subagentMetaAgentType(meta: { typeName?: string }): string {
    const typeName = meta.typeName?.trim();
    return typeName && typeName.length > 0 ? typeName : 'subagent';
}

export interface RetiredChild {
    title: string;
    agentType: string;
    tail: FileTail;
}

export class AntigravityChildRoster {
    private readonly children = new Map<string, TrackedChild>();

    private readonly retired = new Map<string, RetiredChild>();

    constructor(
        private readonly list: ChatTaskList,
        private readonly now: () => number,
    ) {}

    get(id: string): TrackedChild | undefined {
        return this.children.get(id);
    }

    has(id: string): boolean {
        return this.children.has(id);
    }

    hasRetired(id: string): boolean {
        return this.retired.has(id);
    }

    values(): MapIterator<TrackedChild> {
        return this.children.values();
    }

    seedRetired(id: string, entry: RetiredChild): void {
        this.retired.set(id, entry);
    }

    /**
     * Reads pre-existing subagent metadata and seeks each child transcript to its current end on resume, returning the
     * retired entries for the caller to register once it confirms the tracker is still open.
     */
    async readResumedSubagents(
        brainDirectory: string,
        sessionId: string,
    ): Promise<Array<{ id: string } & RetiredChild>> {
        const existingIds = await listAntigravitySubagentIds(brainDirectory, sessionId);
        return Promise.all(
            existingIds.map(async (id) => {
                const tail = emptyFileTail();
                await seedFileTailAtEnd(antigravityTranscriptPath(brainDirectory, id), tail);
                const meta = await readAntigravitySubagentMetadata(brainDirectory, sessionId, id);
                const resolved = meta && meta !== 'unchanged' ? meta : undefined;
                return {
                    id,
                    title: (resolved && subagentMetaLabel(resolved)) ?? 'Subagent',
                    agentType: resolved ? subagentMetaAgentType(resolved) : 'subagent',
                    tail,
                };
            }),
        );
    }

    ensure(
        id: string,
        kind: 'subagent' | 'swarm',
        title: string,
        agentType: string,
        status: AgentChatTask['status'],
    ): TrackedChild | undefined {
        if (!isSafeAntigravityConversationId(id)) return undefined;
        const existing = this.children.get(id);
        if (existing) return existing;

        if (this.children.size >= MAX_AGENT_CHAT_TASKS) {
            const evictable = this.children
                .values()
                .find((entry) => entry.status !== 'running' && !entry.isSwarmIdle);
            if (!evictable) return undefined;
            this.children.delete(evictable.id);
        }

        const retired = this.retired.get(id);
        this.retired.delete(id);
        const created: TrackedChild = {
            id,
            kind,
            title,
            agentType,
            status,
            startedAt: this.now(),
            tail: retired?.tail ?? emptyFileTail(),
            stepCursor: 0,
            totalTokens: 0,
            toolUses: 0,
            repliedToParent: false,
            turnEnded: false,
            needsFinalDrain: false,
            isSwarmIdle: false,
        };
        this.children.set(id, created);
        return created;
    }

    reopen(id: string): TrackedChild | undefined {
        const existing = this.children.get(id);
        if (existing) return existing;
        const retired = this.retired.get(id);
        if (!retired) return undefined;
        return this.ensure(id, 'subagent', retired.title, retired.agentType, 'running');
    }

    markTerminal(child: TrackedChild, status: 'completed' | 'stopped'): void {
        child.status = status;
        child.needsFinalDrain = true;
        if (status === 'stopped') child.isSwarmIdle = false;
        this.publish(child);
    }

    applySwarmMember(
        member: SwarmMember,
        meta: 'unchanged' | { killed: boolean; stat: FileStatStamp } | undefined,
    ): void {
        const existing = this.children.get(member.id);
        let isKilled = member.state === 'stopped';
        if (meta && meta !== 'unchanged') {
            if (existing) existing.metaStat = meta.stat;
            if (meta.killed) isKilled = true;
        }
        const status: AgentChatTask['status'] = isKilled
            ? 'stopped'
            : member.state === 'running'
              ? 'running'
              : 'completed';
        const child =
            existing ?? this.ensure(member.id, 'swarm', `@${member.name}`, 'swarm', status);
        if (!child) return;
        child.kind = 'swarm';
        child.title = `@${member.name}`;
        child.agentType = 'swarm';
        if (member.model) child.model = member.model;
        child.isSwarmIdle = !isKilled && member.state === 'idle';

        if (status === 'running' && child.status !== 'running') {
            child.status = 'running';
            child.needsFinalDrain = false;
            this.publish(child);
        } else if (status !== 'running' && child.status === 'running') {
            this.markTerminal(child, status);
        } else {
            this.publish(child);
        }
    }

    publish(child: TrackedChild): void {
        const hasUsage = child.totalTokens > 0 || child.toolUses > 0;
        const durationMs = Math.max(0, this.now() - child.startedAt);
        this.list.upsert(child.id, {
            kind: 'agent',
            title: child.title,
            agentType: child.agentType,
            ...(child.model && { model: child.model }),
            status: child.status,
            isBackground: true,
            canStop: false,
            startedAt: child.startedAt,
            ...(child.lastToolName && { lastToolName: child.lastToolName }),
            ...(child.summary && { summary: child.summary }),
            ...(hasUsage && {
                usage: {
                    totalTokens: child.totalTokens,
                    toolUses: child.toolUses,
                    durationMs,
                },
            }),
        });
    }

    stopAll(): void {
        for (const child of this.children.values()) {
            if (child.status === 'running') child.status = 'stopped';
        }
        this.list.stopAll();
    }
}
