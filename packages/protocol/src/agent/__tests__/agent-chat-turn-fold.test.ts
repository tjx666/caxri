import { describe, expect, it } from 'vitest';

import type { AgentChatItem } from '../agent-chat-contract';
import {
    agentChatFinalReplyId,
    agentChatFoldTiming,
    agentChatSteerReplyThoughtIds,
    foldAgentChatTurn,
} from '../agent-chat-turn-fold';

const user: AgentChatItem = { id: 'u1', type: 'userMessage', text: 'Fix it' };
const reasoning: AgentChatItem = { id: 'r1', type: 'reasoning', text: 'Looking', streaming: false };
const command: AgentChatItem = {
    id: 'c1',
    type: 'command',
    command: 'ls',
    output: '',
    status: 'completed',
};
const commentary: AgentChatItem = {
    id: 'a1',
    type: 'agentMessage',
    text: 'Checking the tests.',
    streaming: false,
};
const reply: AgentChatItem = { id: 'a2', type: 'agentMessage', text: 'Done.', streaming: false };
const retrying: AgentChatItem = { id: 'n1', type: 'notice', kind: 'retrying' };
const compacted: AgentChatItem = { id: 'n2', type: 'notice', kind: 'compacted' };

const shape = (parts: ReturnType<typeof foldAgentChatTurn>) =>
    parts.map((part) =>
        part.kind === 'kept'
            ? part.item.id
            : `fold(${part.items.map((item) => item.id).join(',')})`,
    );

describe('agentChatFinalReplyId', () => {
    it('names the last visible Agent message and skips an empty one', () => {
        const empty: AgentChatItem = {
            id: 'a3',
            type: 'agentMessage',
            text: ' ',
            streaming: false,
        };
        expect(agentChatFinalReplyId([user, commentary, reply, empty, command])).toBe('a2');
        expect(agentChatFinalReplyId([user, command])).toBeUndefined();
    });
});

describe('foldAgentChatTurn', () => {
    it('keeps the items a Client names in view and folds the rest at the first folded position', () => {
        const delegating: AgentChatItem = {
            ...command,
            id: 'c2',
            delegations: [{ delegationId: 'dispatch-1', sessionId: 's2' }],
        };
        const items = [user, command, delegating, { ...command, id: 'c3' }, reply];
        const isDelegationKept = (item: AgentChatItem) =>
            item.type === 'command' && item.delegations !== undefined;
        expect(shape(foldAgentChatTurn(items, 'a2', isDelegationKept))).toEqual([
            'u1',
            'fold(c1,c3)',
            'c2',
            'a2',
        ]);
        expect(shape(foldAgentChatTurn(items, 'a2'))).toEqual(['u1', 'fold(c1,c2,c3)', 'a2']);
    });

    it('keeps the thought that answered a steer in view when only tool calls followed it', () => {
        const steer: AgentChatItem = {
            id: 'u2',
            type: 'userMessage',
            text: 'Why?',
            delivery: 'steered',
        };
        const answer: AgentChatItem = { ...reasoning, id: 'r2', text: 'You are right' };
        const items = [user, command, steer, answer, { ...command, id: 'c2' }, reply];
        expect(shape(foldAgentChatTurn(items, 'a2'))).toEqual([
            'u1',
            'fold(c1)',
            'u2',
            'r2',
            'fold(c2)',
            'a2',
        ]);
        expect(shape(foldAgentChatTurn([user, reasoning, command, reply], 'a2'))).toEqual([
            'u1',
            'fold(r1,c1)',
            'a2',
        ]);
    });

    it('folds the opening steer thought once the steered segment gives a substantive reply or awaits the agent', () => {
        const steer: AgentChatItem = {
            id: 'u2',
            type: 'userMessage',
            text: 'Check overnight status',
            delivery: 'steered',
        };
        const awaitingSteer: AgentChatItem = { ...steer, id: 'u3', isAwaitingAgent: true };
        const answer: AgentChatItem = { ...reasoning, id: 'r2', text: 'Planning check' };
        const substantive: AgentChatItem = {
            id: 'a3',
            type: 'agentMessage',
            text: 'Overnight summary:\n\nEverything passed.',
            streaming: false,
        };
        expect([
            ...agentChatSteerReplyThoughtIds([user, steer, answer, command, substantive]),
        ]).toEqual([]);
        expect([...agentChatSteerReplyThoughtIds([user, steer, answer, command, reply])]).toEqual([
            'r2',
        ]);
        expect([...agentChatSteerReplyThoughtIds([user, awaitingSteer, answer, command])]).toEqual(
            [],
        );
        expect(shape(foldAgentChatTurn([user, steer, answer, command, substantive], 'a3'))).toEqual(
            ['u1', 'u2', 'fold(r2,c1)', 'a3'],
        );
    });

    it('keeps a substantive pass-end intermediate reply outside the fold and splits work around it', () => {
        const phaseReply: AgentChatItem = {
            id: 'a1',
            type: 'agentMessage',
            text: `Login expired overnight.\n\n${'Please approve the sign-in in your browser so I can finish collecting the overnight rollout metrics and publish the summary. '.repeat(2)}`,
            streaming: false,
        };
        const nextThought: AgentChatItem = { ...reasoning, id: 'r2', text: 'Login approved' };
        const finalReply: AgentChatItem = {
            id: 'a2',
            type: 'agentMessage',
            text: 'Report ready.\n\nAll checks passed.',
            streaming: false,
        };
        const parts = foldAgentChatTurn(
            [user, command, phaseReply, nextThought, { ...command, id: 'c2' }, finalReply],
            'a2',
        );
        expect(shape(parts)).toEqual(['u1', 'fold(c1)', 'a1', 'fold(r2,c2)', 'a2']);
    });

    it('keeps short multi-line pings, long single-line commentary, and non-steered pre-tool narration folded', () => {
        const shortMultiLine: AgentChatItem = {
            id: 'a1',
            type: 'agentMessage',
            text: 'Check 1 done.\nWaiting on CI.',
            streaming: false,
        };
        const longSingleLine: AgentChatItem = {
            id: 'a3',
            type: 'agentMessage',
            text: 'Checking the overnight logs and preparing the rollout summary. '.repeat(4),
            streaming: false,
        };
        const preToolList: AgentChatItem = {
            id: 'a4',
            type: 'agentMessage',
            text: `Loading the required skills before running checks:\n- skill-a (${'details '.repeat(20)})\n- skill-b`,
            streaming: false,
        };
        const finalReply: AgentChatItem = {
            id: 'a2',
            type: 'agentMessage',
            text: 'Done.\n\nAll clear.',
            streaming: false,
        };
        expect(
            shape(
                foldAgentChatTurn(
                    [
                        user,
                        command,
                        shortMultiLine,
                        { ...reasoning, id: 'r2' },
                        longSingleLine,
                        { ...reasoning, id: 'r3' },
                        preToolList,
                        { ...command, id: 'c2' },
                        finalReply,
                    ],
                    'a2',
                ),
            ),
        ).toEqual(['u1', 'fold(c1,a1,r2,a3,r3,a4,c2)', 'a2']);
    });

    it('keeps an in-depth steered reply outside the fold even when a tool call follows immediately', () => {
        const steer: AgentChatItem = {
            id: 'u2',
            type: 'userMessage',
            text: 'Is it live yet?',
            delivery: 'steered',
        };
        const directAnswer: AgentChatItem = {
            id: 'a3',
            type: 'agentMessage',
            text: `Not live yet.\n\n${'The release job stopped after the migration check failed on staging; I am patching the schema guard now and will redeploy once checks pass. '.repeat(4)}`,
            streaming: false,
        };
        const shortSteerPreamble: AgentChatItem = {
            id: 'a4',
            type: 'agentMessage',
            text: `Checking two things first:\n- staging logs (${'x'.repeat(160)})\n- rollout status`,
            streaming: false,
        };
        const finalReply: AgentChatItem = {
            id: 'a2',
            type: 'agentMessage',
            text: 'Deployed.\n\nStaging and prod are green.',
            streaming: false,
        };
        expect(
            shape(
                foldAgentChatTurn(
                    [user, command, steer, directAnswer, { ...command, id: 'c2' }, finalReply],
                    'a2',
                ),
            ),
        ).toEqual(['u1', 'fold(c1)', 'u2', 'a3', 'fold(c2)', 'a2']);
        expect(
            shape(
                foldAgentChatTurn(
                    [
                        user,
                        command,
                        steer,
                        shortSteerPreamble,
                        { ...command, id: 'c2' },
                        finalReply,
                    ],
                    'a2',
                ),
            ),
        ).toEqual(['u1', 'fold(c1)', 'u2', 'fold(a4,c2)', 'a2']);
    });

    it('folds work and commentary at the first folded position and keeps prompt, reply, and notices', () => {
        const items = [user, reasoning, retrying, commentary, command, compacted, reply];
        expect(shape(foldAgentChatTurn(items, 'a2'))).toEqual([
            'u1',
            'fold(r1,n1,a1,c1)',
            'n2',
            'a2',
        ]);
    });

    it('folds every reply when the turn has no final reply, as a stopped turn', () => {
        expect(shape(foldAgentChatTurn([user, commentary, command], undefined))).toEqual([
            'u1',
            'fold(a1,c1)',
        ]);
    });

    it('keeps everything when there is nothing to fold', () => {
        expect(shape(foldAgentChatTurn([user, reply], 'a2'))).toEqual(['u1', 'a2']);
    });

    it('splits the fold at each steered message so every steer keeps its own reply in view', () => {
        const steer: AgentChatItem = {
            id: 'u2',
            type: 'userMessage',
            text: 'Is it deployed?',
            delivery: 'steered',
        };
        const steerReply: AgentChatItem = {
            id: 'a3',
            type: 'agentMessage',
            text: 'Not yet.',
            streaming: false,
        };
        const wait: AgentChatItem = { ...command, id: 'c2' };
        const items = [user, reasoning, commentary, steer, steerReply, wait, reply];

        expect(shape(foldAgentChatTurn(items, 'a2'))).toEqual([
            'u1',
            'fold(r1)',
            'a1',
            'u2',
            'fold(a3,c2)',
            'a2',
        ]);
    });
    it('splits the fold at each compaction so its notice stays between the work before and after it', () => {
        const secondCompaction: AgentChatItem = { ...compacted, id: 'n3' };
        const items = [
            user,
            command,
            compacted,
            reasoning,
            commentary,
            { ...command, id: 'c2' },
            secondCompaction,
            { ...command, id: 'c3' },
            reply,
        ];

        expect(shape(foldAgentChatTurn(items, 'a2'))).toEqual([
            'u1',
            'fold(c1)',
            'n2',
            'fold(r1,a1,c2)',
            'n3',
            'fold(c3)',
            'a2',
        ]);
    });

    it('keeps no reply in view for a segment that ends at a compaction', () => {
        expect(shape(foldAgentChatTurn([user, commentary, compacted, reply], 'a2'))).toEqual([
            'u1',
            'fold(a1)',
            'n2',
            'a2',
        ]);
    });

    it('keeps the final reply in view when the turn compacts right after it', () => {
        expect(shape(foldAgentChatTurn([user, command, reply, compacted], 'a2'))).toEqual([
            'u1',
            'fold(c1)',
            'a2',
            'n2',
        ]);
    });
});

describe('isOpenByDefault', () => {
    const openFolds = (parts: ReturnType<typeof foldAgentChatTurn>) =>
        parts.flatMap((part) =>
            part.kind === 'fold'
                ? [{ index: part.segment.index, isOpen: part.isOpenByDefault }]
                : [],
        );
    const longReply: AgentChatItem = { ...reply, text: 'Done.\n\nThe tests pass.' };

    it('opens the closing fold of a turn that ended on a one-line reply or none', () => {
        expect(openFolds(foldAgentChatTurn([user, command, reply], 'a2'))).toEqual([
            { index: 0, isOpen: true },
        ]);
        expect(openFolds(foldAgentChatTurn([user, command], undefined))).toEqual([
            { index: 0, isOpen: true },
        ]);
        // Surrounding blank lines do not make a reply longer.
        const padded: AgentChatItem = { ...reply, text: '\nDone.\n' };
        expect(openFolds(foldAgentChatTurn([user, command, padded], 'a2'))).toEqual([
            { index: 0, isOpen: true },
        ]);
    });

    it('keeps the fold closed behind a reply of several lines', () => {
        expect(openFolds(foldAgentChatTurn([user, command, longReply], 'a2'))).toEqual([
            { index: 0, isOpen: undefined },
        ]);
    });

    it('keeps the fold closed behind a single paragraph longer than a brief reply', () => {
        const paragraph: AgentChatItem = { ...reply, text: 'Done. '.repeat(30) };
        expect(openFolds(foldAgentChatTurn([user, command, paragraph], 'a2'))).toEqual([
            { index: 0, isOpen: undefined },
        ]);
        const atLimit: AgentChatItem = { ...reply, text: 'x'.repeat(160) };
        expect(openFolds(foldAgentChatTurn([user, command, atLimit], 'a2'))).toEqual([
            { index: 0, isOpen: true },
        ]);
    });

    it('keeps an earlier answer of several lines in view before a one-line final reply, splitting work around it', () => {
        const answer: AgentChatItem = { ...commentary, text: 'Merged.\n\nThe issue is closed.' };
        const parts = foldAgentChatTurn(
            [user, command, answer, { ...command, id: 'c2' }, reply],
            'a2',
        );
        expect(shape(parts)).toEqual(['u1', 'fold(c1)', 'a1', 'fold(c2)', 'a2']);
        expect(openFolds(parts)).toEqual([
            { index: 0, isOpen: undefined },
            { index: 1, isOpen: undefined },
        ]);
        // A final reply of several lines is the answer itself, so the commentary before it folds.
        expect(shape(foldAgentChatTurn([user, command, answer, longReply], 'a2'))).toEqual([
            'u1',
            'fold(c1,a1)',
            'a2',
        ]);
    });

    it('opens only the closing fold of a steered turn', () => {
        const steer: AgentChatItem = {
            id: 'u2',
            type: 'userMessage',
            text: 'Also',
            delivery: 'steered',
        };
        const items = [user, command, commentary, steer, { ...command, id: 'c2' }, reply];
        expect(openFolds(foldAgentChatTurn(items, 'a2'))).toEqual([
            { index: 0, isOpen: undefined },
            { index: 1, isOpen: true },
        ]);
    });
});

describe('agentChatFoldTiming', () => {
    const turn = { startedAt: 1_000, durationMs: 9_000 };
    const steer: AgentChatItem = {
        id: 'u2',
        type: 'userMessage',
        text: 'Is it deployed?',
        delivery: 'steered',
        createdAt: 4_000,
    };
    const folds = (items: readonly AgentChatItem[]) =>
        foldAgentChatTurn(items, 'a2').flatMap((part) =>
            part.kind === 'fold' ? [agentChatFoldTiming(part.segment, turn)] : [],
        );

    it("keeps the turn's own timing when nobody steered it", () => {
        expect(folds([user, command, reply])).toEqual([
            { durationMs: 9_000, startedAt: 1_000, endedAt: 10_000 },
        ]);
    });

    it('times each steered segment from its steer to the next, bounded by the turn', () => {
        expect(folds([user, command, commentary, steer, { ...command, id: 'c2' }, reply])).toEqual([
            { durationMs: 3_000, startedAt: 1_000, endedAt: 4_000 },
            { durationMs: 6_000, startedAt: 4_000, endedAt: 10_000 },
        ]);
    });

    it('times each segment a compaction opens from its notice', () => {
        const timedCompaction: AgentChatItem = { ...compacted, createdAt: 6_000 };
        expect(folds([user, command, timedCompaction, { ...command, id: 'c2' }, reply])).toEqual([
            { durationMs: 5_000, startedAt: 1_000, endedAt: 6_000 },
            { durationMs: 4_000, startedAt: 6_000, endedAt: 10_000 },
        ]);
    });

    it('times each phase split by a kept intermediate reply using its timestamp', () => {
        const phaseReply: AgentChatItem = {
            id: 'a1',
            type: 'agentMessage',
            text: `Waiting on sign-in.\n\n${'Approve the browser prompt so I can resume collecting the overnight results and write the final report. '.repeat(2)}`,
            streaming: false,
            createdAt: 4_500,
        };
        const finalReply: AgentChatItem = {
            id: 'a2',
            type: 'agentMessage',
            text: 'All done.\n\nReport attached.',
            streaming: false,
        };
        expect(
            folds([user, command, phaseReply, reasoning, { ...command, id: 'c2' }, finalReply]),
        ).toEqual([
            { durationMs: 3_500, startedAt: 1_000, endedAt: 4_500 },
            { durationMs: 5_500, startedAt: 4_500, endedAt: 10_000 },
        ]);
    });

    it('leaves the duration unknown when a steer carries no arrival time', () => {
        const untimed: AgentChatItem = { ...steer };
        delete untimed.createdAt;
        expect(folds([user, command, untimed, { ...command, id: 'c2' }, reply])).toEqual([
            { startedAt: 1_000 },
            { endedAt: 10_000 },
        ]);
    });
});
