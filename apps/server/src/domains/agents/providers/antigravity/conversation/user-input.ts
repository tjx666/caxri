import type { WireField } from '../protobuf-wire';
import { decodeWireFields, wireMessage, wireString } from '../protobuf-wire';

/**
 * `CortexStepUserInput` fields verified against `agy` 1.4.11 and 1.6.x conversation databases:
 *
 * - `query` (1): legacy plain query string.
 * - `userResponse` (2): raw text submitted by the user in `agy` 1.6.x, including slash commands such as `/daily-report`
 *   and `/session-retro agy sessions`.
 * - `items` (3): repeated `TextOrScopeItem`, where field 1 is plain text and field 2 is a scope item (whose nested skill
 *   entry `2 -> 27 -> 1 -> 1` holds the skill name when no raw text was stored).
 */
const UserInput = { query: 1, userResponse: 2, items: 3 } as const;
const TextOrScopeItem = { text: 1, item: 2 } as const;
const ScopeItem = { skill: 27 } as const;
const SkillScopeItem = { info: 1 } as const;
const SkillInfo = { name: 1 } as const;

function skillScopeInvocations(input: readonly WireField[]): string[] {
    return input
        .filter((field) => field.number === UserInput.items && field.bytes)
        .flatMap((field) => {
            const item = wireMessage(decodeWireFields(field.bytes), TextOrScopeItem.item);
            const skill = item && wireMessage(item, ScopeItem.skill);
            const info = skill && wireMessage(skill, SkillScopeItem.info);
            const name = info ? wireString(info, SkillInfo.name).trim() : '';
            return name ? [`/${name}`] : [];
        });
}

/**
 * Extracts the visible user text from one decoded `CortexStepUserInput` protobuf message. Prefers `query` and
 * `userResponse` over `items[].text` so slash-command invocations retain their command name, and falls back to skill
 * scope items when a skill-only turn omitted raw text.
 */
export function antigravityUserInputText(input: readonly WireField[]): string {
    const query = wireString(input, UserInput.query);
    if (query.trim()) return query;
    const userResponse = wireString(input, UserInput.userResponse);
    if (userResponse.trim()) return userResponse;
    const itemText = input
        .filter((field) => field.number === UserInput.items && field.bytes)
        .map((field) => wireString(decodeWireFields(field.bytes), TextOrScopeItem.text))
        .filter(Boolean)
        .join('\n');
    if (itemText.trim()) return itemText;
    return skillScopeInvocations(input).join(' ');
}
