import type { AppLocale } from '@caxri/protocol';

const knownLocales = { 'en': true, 'zh-CN': true } satisfies Record<AppLocale, true>;

/**
 * The system's preferred languages as Chromium reports them. Electron derives `navigator.languages` from the macOS
 * language list, so this follows System Settings › Language & Region without a Main round trip.
 */
export function systemLanguages(): readonly string[] {
    // Node also defines `navigator`, reporting the host's locale, so a Vitest run on a Chinese-language machine would
    // otherwise render Chinese and diverge from CI. Outside a document the system language is treated as unknown.
    if (typeof document === 'undefined') return [];
    return navigator.languages;
}

/**
 * Reads the `workbench.language` locale Main resolved when opening an auxiliary window (the `caxri-locale` query
 * parameter). Those windows load no Workbench snapshot, so without this they would follow the system language even when
 * the Workbench speaks another. An absent or unknown value returns `undefined`, which keeps the system language.
 */
export function windowLocaleFromSearch(search: string): AppLocale | undefined {
    const value = new URLSearchParams(search).get('caxri-locale');
    return value !== null && Object.hasOwn(knownLocales, value) ? (value as AppLocale) : undefined;
}
