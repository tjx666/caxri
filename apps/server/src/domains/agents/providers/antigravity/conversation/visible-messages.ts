import type { TranscriptConversationMessage } from '../../../transcript-conversation';
import { stripInjectedTranscriptContent } from '../../../visible-transcript-message';
import { withAntigravityDatabase } from '../conversation-database';
import type { WireField } from '../protobuf-wire';
import { decodeWireFields, wireMessage, wireString } from '../protobuf-wire';

const STEP_TYPE_USER_INPUT = 14;
const STEP_TYPE_PLANNER_RESPONSE = 15;
const Step = { userInput: 19, plannerResponse: 20 } as const;
const UserInput = { query: 1, items: 3 } as const;
const TextOrScopeItem = { text: 1 } as const;
const PlannerResponse = { response: 1, modifiedResponse: 8 } as const;
const DEFAULT_MAX_SCANNED_STEPS = 4_000;

export interface AntigravityVisibleMessages {
    messages: TranscriptConversationMessage[];
    /**
     * True when older visible messages exist before the retained tail window.
     */
    isTruncated: boolean;
}

export interface AntigravityVisibleMessageLimits {
    maxMessages: number;
    maxRetainedChars: number;
    maxScannedSteps?: number;
}

function userText(input: readonly WireField[]): string {
    const query = wireString(input, UserInput.query);
    if (query.trim()) return query;
    return input
        .filter((field) => field.number === UserInput.items && field.bytes)
        .map((field) => wireString(decodeWireFields(field.bytes), TextOrScopeItem.text))
        .filter(Boolean)
        .join('\n');
}

function plannerText(response: readonly WireField[]): string {
    const modified = wireString(response, PlannerResponse.modifiedResponse);
    return modified.trim() ? modified : wireString(response, PlannerResponse.response);
}

function decodeStepMessage(
    stepType: number,
    payload: Uint8Array,
): TranscriptConversationMessage | undefined {
    const fields = decodeWireFields(payload);
    if (stepType === STEP_TYPE_USER_INPUT) {
        const input = wireMessage(fields, Step.userInput);
        const text = input ? stripInjectedTranscriptContent(userText(input)).trim() : '';
        return text ? { role: 'user', text } : undefined;
    }
    const response = wireMessage(fields, Step.plannerResponse);
    const text = response ? stripInjectedTranscriptContent(plannerText(response)).trim() : '';
    return text ? { role: 'assistant', text } : undefined;
}

/**
 * Streams visible user and Agent messages from the tail of one Antigravity conversation database under strict message,
 * character, and step budgets. Unlike `readAntigravityConversation`, this never materializes every step in memory via
 * `.all()` and strips harness-injected instruction envelopes before returning. Callers must keep returned text out of
 * diagnostics.
 */
export function readAntigravityVisibleMessages(
    path: string,
    limits: AntigravityVisibleMessageLimits,
): AntigravityVisibleMessages | undefined {
    const maxScannedSteps = limits.maxScannedSteps ?? DEFAULT_MAX_SCANNED_STEPS;
    return withAntigravityDatabase('conversation', path, (database) => {
        const statement = database.prepare(
            `SELECT step_type, step_payload AS payload
            FROM steps
            WHERE step_type IN (${STEP_TYPE_USER_INPUT}, ${STEP_TYPE_PLANNER_RESPONSE})
            ORDER BY idx DESC`,
        );
        const reversed: TranscriptConversationMessage[] = [];
        let retainedChars = 0;
        let scannedSteps = 0;
        let isTruncated = false;
        for (const row of statement.iterate() as Iterable<{
            step_type: number;
            payload: unknown;
        }>) {
            if (scannedSteps >= maxScannedSteps) {
                isTruncated = true;
                break;
            }
            scannedSteps += 1;
            if (!(row.payload instanceof Uint8Array)) continue;
            const message = decodeStepMessage(row.step_type, row.payload);
            if (!message) continue;
            const isOverCount = reversed.length >= limits.maxMessages;
            const isOverChars =
                reversed.length > 0 &&
                retainedChars + message.text.length > limits.maxRetainedChars;
            if (isOverCount || isOverChars) {
                isTruncated = true;
                break;
            }
            reversed.push(message);
            retainedChars += message.text.length;
        }
        return { messages: reversed.toReversed(), isTruncated };
    });
}
