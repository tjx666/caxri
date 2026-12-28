import { isAndroidCheckId } from '../../../scripts/mobile-acceptance-check-id';

export interface AndroidSemanticNode {
    bounds: string;
    /**
     * A radio or checkbox's state; React Native maps `accessibilityState.checked` to it.
     */
    checked: boolean;
    checkId: string;
    className: string;
    clickable: boolean;
    enabled: boolean;
    selected: boolean;
}

export interface AndroidPoint {
    x: number;
    y: number;
}

export interface AndroidNodeTextExpectation {
    kind: 'equals' | 'includes';
    value: string;
}

export interface AndroidNodeObservation {
    exists: boolean;
    focused: boolean;
    textMatches?: boolean;
}

/**
 * UIAutomator single-quotes a value that contains a double quote, such as `text='Session "Untitled".'`.
 */
const attribute = (source: string, name: string): string | undefined => {
    const match = new RegExp(String.raw`\s${name}=(?:"([^"]*)"|'([^']*)')`, 'u').exec(source);
    return match?.[1] ?? match?.[2];
};

const decodeXmlAttribute = (value: string): string =>
    value.replaceAll(/&(?:#(?:x[\da-fA-F]+|\d+)|amp|apos|gt|lt|quot);/gu, (entity) => {
        const reference = entity.slice(1, -1);
        if (reference.startsWith('#')) {
            const isHexadecimal = reference.at(1)?.toLowerCase() === 'x';
            const codePoint = Number.parseInt(
                reference.slice(isHexadecimal ? 2 : 1),
                isHexadecimal ? 16 : 10,
            );
            return Number.isFinite(codePoint) && codePoint <= 0x10ffff
                ? String.fromCodePoint(codePoint)
                : entity;
        }
        return (
            (
                {
                    amp: '&',
                    apos: "'",
                    gt: '>',
                    lt: '<',
                    quot: '"',
                } as Record<string, string>
            )[reference] ?? entity
        );
    });

const checkIdFromResource = (resourceId: string, expectedPackage: string): string | undefined => {
    const separator = resourceId.indexOf(':id/');
    if (separator !== -1 && resourceId.slice(0, separator) !== expectedPackage) return;
    const raw = separator === -1 ? resourceId : resourceId.slice(separator + 4);
    if (!isAndroidCheckId(raw)) return;
    return raw;
};

/**
 * Projects a UIAutomator dump to a content-free receipt. The raw XML is intentionally never returned because it
 * includes visible text and accessibility descriptions.
 */
export const semanticNodesFromUiAutomator = (
    source: string,
    expectedPackage = 'com.caxri.mobile',
): AndroidSemanticNode[] => {
    const nodes = new Map<string, AndroidSemanticNode>();
    for (const match of source.matchAll(/<node\s[^>]*>/gu)) {
        const node = match[0];
        if (attribute(node, 'package') !== expectedPackage) continue;
        const resourceId = attribute(node, 'resource-id');
        if (!resourceId) continue;
        const checkId = checkIdFromResource(resourceId, expectedPackage);
        if (!checkId || nodes.has(checkId)) continue;
        nodes.set(checkId, {
            bounds: attribute(node, 'bounds') ?? '',
            checked: attribute(node, 'checked') === 'true',
            checkId,
            className: attribute(node, 'class') ?? 'unknown',
            clickable: attribute(node, 'clickable') === 'true',
            enabled: attribute(node, 'enabled') === 'true',
            selected: attribute(node, 'selected') === 'true',
        });
    }
    return nodes
        .values()
        .toArray()
        .toSorted((left, right) => left.checkId.localeCompare(right.checkId));
};

/**
 * Evaluates a single Caxri test ID inside the device dump. Only the structural and comparison booleans may leave this
 * boundary; the decoded text and raw XML remain local to this function.
 *
 * A list can repeat a test ID (two answered question groups each have `agent-chat-answered-answer-0`), and which copy
 * the dump lists first depends on scroll position. With an expected text, the first copy whose text matches wins, so an
 * older copy scrolled above the viewport cannot mask the one under test; without a match, the first copy reports.
 */
export const observeAndroidNodeFromUiAutomator = (
    source: string,
    checkId: string,
    expectedText?: AndroidNodeTextExpectation,
    expectedPackage = 'com.caxri.mobile',
): AndroidNodeObservation => {
    if (!isAndroidCheckId(checkId)) throw new Error('Android check ID is invalid');
    if (expectedText?.kind === 'includes' && expectedText.value.length === 0)
        throw new Error('Android includes text must not be empty');

    let firstObservation: AndroidNodeObservation | undefined;
    for (const match of source.matchAll(/<node\s[^>]*>/gu)) {
        const node = match[0];
        if (attribute(node, 'package') !== expectedPackage) continue;
        const resourceId = attribute(node, 'resource-id');
        if (!resourceId || checkIdFromResource(resourceId, expectedPackage) !== checkId) continue;

        const observation: AndroidNodeObservation = {
            exists: true,
            focused: attribute(node, 'focused') === 'true',
        };
        if (!expectedText) return observation;
        const text = decodeXmlAttribute(attribute(node, 'text') ?? '');
        observation.textMatches =
            expectedText.kind === 'equals'
                ? text === expectedText.value
                : text.includes(expectedText.value);
        if (observation.textMatches) return observation;
        firstObservation ??= observation;
    }

    return (
        firstObservation ?? {
            exists: false,
            focused: false,
            ...(expectedText && { textMatches: false }),
        }
    );
};

export const resumedPackageFromWindowDump = (source: string): string | undefined =>
    /(?:mCurrentFocus|mFocusedApp)[^\n]*\s([a-zA-Z][\w.]*)\/[\w.$]+/u.exec(source)?.[1];

/**
 * Closed failure messages for a `uiautomator dump` that wrote no file. The command exits 0 either way, so without these
 * the following `pull` failed as an unclassified ADB error.
 */
export const UI_AUTOMATOR_NOT_IDLE = 'The Caxri screen never became idle';
export const UI_AUTOMATOR_DUMP_MISSING = 'UIAutomator wrote no window dump';

/**
 * Maps the combined output of `uiautomator dump` to a closed failure message, or `undefined` when it reports a written
 * dump. Only these fixed messages leave this function; the device output itself stays private.
 *
 * The strings come from AOSP's `DumpCommand`, which prints `ERROR: could not get idle state.` when the screen never
 * settles within its 10 s wait and `UI hierchary dumped to:` (sic) after writing the file:
 * https://android.googlesource.com/platform/frameworks/testing/+/refs/heads/main/uiautomator/cmds/uiautomator/src/com/android/commands/uiautomator/DumpCommand.java
 * Any other output, such as its null-root error, is reported as a missing dump rather than guessed to be non-idle.
 */
export const uiAutomatorDumpFailure = (output: string): string | undefined => {
    if (/\bUI hier\w+ dumped to:/u.test(output)) return undefined;
    if (output.includes('could not get idle state')) return UI_AUTOMATOR_NOT_IDLE;
    return UI_AUTOMATOR_DUMP_MISSING;
};

export const centerOfAndroidBounds = (source: string): AndroidPoint => {
    const match = /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/u.exec(source);
    if (!match) throw new Error('Android bounds are invalid');
    const [left, top, right, bottom] = match.slice(1).map(Number) as [
        number,
        number,
        number,
        number,
    ];
    if (right <= left || bottom <= top) throw new Error('Android bounds are invalid');
    return {
        x: Math.floor((left + right) / 2),
        y: Math.floor((top + bottom) / 2),
    };
};
