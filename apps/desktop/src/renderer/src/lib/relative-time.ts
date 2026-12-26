import type { AppLocale } from '@caxri/protocol';
import type { RelativeTimeStyle } from '@caxri/utils';
import { relativeTime } from '@caxri/utils';

/**
 * Chinese copy puts a space between a number and a Han character ("3 分钟前"), and every hand-written zh-CN string does.
 * `Intl.RelativeTimeFormat`'s zh-CN output omits that space, so it is inserted here to match the rest of the
 * interface.
 */
function spaceNumbersFromHan(text: string): string {
    return text.replaceAll(/(\d)(?=\p{Script=Han})|(\p{Script=Han})(?=\d)/gu, '$1$2 ');
}

/**
 * "3 minutes ago" in the interface language. Delegates formatting and formatter caching to `@caxri/utils`'
 * `relativeTime`, inserting a space between digits and Han characters for non-English locales.
 */
export function localizedRelativeTime(
    timestamp: number,
    now: number,
    style: RelativeTimeStyle,
    locale: AppLocale,
): string {
    const formatted = relativeTime(timestamp, now, style, locale);
    return locale === 'en' ? formatted : spaceNumbersFromHan(formatted);
}
