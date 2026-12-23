import createMarkdownIt from 'markdown-it';

/**
 * One web link found in plain prose.
 */
export interface ProseWebLink {
    /**
     * Offset of the link in the scanned text.
     */
    index: number;
    /**
     * The link exactly as written.
     */
    text: string;
    /**
     * The normalized `http:` or `https:` URL to open.
     */
    url: string;
}

/**
 * The same linkify rules that turn a bare URL in an Agent's Markdown reply into a link, so a URL reads as a link in the
 * user's own message exactly when it would in the reply.
 */
const { linkify } = createMarkdownIt({ linkify: true });

/**
 * Matches `external.open`'s URL length cap so an oversized inline code span is never marked clickable.
 */
const MAX_WEB_LINK_LENGTH = 16_384;

/**
 * Finds the `http(s)://` URLs in plain prose such as a user's message. Bare domains (`example.com`) and email addresses
 * stay text, as they do in a reply.
 *
 * `linkify-it` does not treat a backtick as a delimiter, so a backtick-wrapped URL goes unmatched and a closing
 * backtick after a URL inside code (`curl https://example.com/a`) is swallowed into it. Replacing backticks with spaces
 * keeps every UTF-16 offset aligned with `text`.
 */
export function proseWebLinks(text: string): ProseWebLink[] {
    const matches = linkify.match(text.replaceAll('`', ' ')) ?? [];
    return matches.flatMap((match) =>
        /^https?:\/\//iu.test(match.url)
            ? [{ index: match.index, text: match.raw, url: match.url }]
            : [],
    );
}

/**
 * Reads an `http(s)://` URL when it is the entire trimmed content of an inline code span. Commands, multiple URLs, bare
 * domains, non-HTTP(S) schemes, embedded credentials, wildcard or placeholder hosts, and trailing prose punctuation
 * return `undefined`.
 */
export function webLinkTarget(value: string): string | undefined {
    const text = value.trim();
    if (
        text.length === 0 ||
        text.length > MAX_WEB_LINK_LENGTH ||
        !/^https?:\/\//iu.test(text) ||
        /[\s`]/u.test(text)
    )
        return undefined;
    const matches = linkify.match(text);
    const match = matches?.length === 1 ? matches[0] : undefined;
    if (match?.index !== 0 || match.lastIndex !== text.length || !/^https?:\/\//iu.test(match.url))
        return undefined;
    /**
     * Validate the authority without the DOM `URL` global so `tsconfig.build.json` stays lib-free of DOM types
     * (matching `document-paths.ts`). `linkify-it` has already checked the scheme, IPv6 brackets, and port range; the
     * host's `external.open` policy parses the URL again on open.
     */
    const authority = /^https?:\/\/([^/?#\\]+)/iu.exec(match.url)?.[1];
    if (!authority || authority.includes('@') || authority.includes('*')) return undefined;
    const host = authority.startsWith('[')
        ? authority.slice(0, authority.indexOf(']') + 1)
        : authority.split(':', 1)[0];
    if (!host || host.endsWith('.')) return undefined;
    return match.url;
}
