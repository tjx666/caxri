import type { AppLocale, TranslationParameters } from '@caxri/protocol';
import { interpolate, resolveAppLocale } from '@caxri/protocol';
import { notifyListeners } from '@caxri/utils';

import { commands as enCommands } from '../shared/i18n/en/commands';
import { desktop as enDesktop } from '../shared/i18n/en/desktop';
import { commands as zhCNCommands } from '../shared/i18n/zh-cn/commands';
import { desktop as zhCNDesktop } from '../shared/i18n/zh-cn/desktop';

const auxiliaryWindowLocale = {
    'en': {
        'desktop.window.caxriBotTitle': 'Caxri Bot — Caxri',
        'desktop.window.processExplorerTitle': 'Process Explorer — Caxri',
        'desktop.window.performanceMonitorTitle': 'Performance Monitor — Caxri',
        'desktop.window.crashLoopTitle': '{{window}} Closed After Repeated Crashes',
        'desktop.window.crashLoopBody':
            'Automatic reload stopped to keep Caxri responsive. Reopen the window to try again.',
    },
    'zh-CN': {
        'desktop.window.caxriBotTitle': 'Caxri Bot — Caxri',
        'desktop.window.processExplorerTitle': '进程资源管理器 — Caxri',
        'desktop.window.performanceMonitorTitle': '性能监视器 — Caxri',
        'desktop.window.crashLoopTitle': '{{window}} 因反复崩溃已关闭',
        'desktop.window.crashLoopBody':
            '已停止自动重新载入以保持 Caxri 流畅，重新打开窗口即可重试。',
    },
} as const satisfies Record<AppLocale, Record<string, string>>;

const dictionaries = {
    'en': { ...enCommands, ...enDesktop, ...auxiliaryWindowLocale.en },
    'zh-CN': { ...zhCNCommands, ...zhCNDesktop, ...auxiliaryWindowLocale['zh-CN'] },
} satisfies Record<AppLocale, Record<string, string>>;

/**
 * Keys Main can translate: its own native menu, window, and dialog copy plus the command titles it shares with the
 * Renderer.
 */
export type MainTranslationKey = keyof typeof dictionaries.en;

/**
 * The `workbench.language` setting and `app.getLocale()` as of the last menu refresh. Injected rather than read here so
 * the pure prompt builders that call {@link translateMain} stay importable in Vitest without an Electron `app`.
 */
const language: { preference: AppLocale | null; systemLanguages: readonly string[] } = {
    preference: null,
    systemLanguages: [],
};

const languageListeners = new Set<(locale: AppLocale) => void>();

/**
 * Subscribes to effective locale changes from {@link setMainLanguage} so open auxiliary windows can refresh their native
 * OS window titles.
 */
export function onMainLanguageChanged(listener: (locale: AppLocale) => void): () => void {
    languageListeners.add(listener);
    return () => {
        languageListeners.delete(listener);
    };
}

/**
 * Records the `workbench.language` setting. Main reads it with every native menu refresh, which `settings.changed`
 * triggers, so the menu bar rebuilds in the new language and later dialogs open in it.
 */
export function setMainLanguage(
    nextPreference: AppLocale | null,
    nextSystemLanguages: readonly string[],
): void {
    const previousLocale = mainLocale();
    language.preference = nextPreference;
    language.systemLanguages = nextSystemLanguages;
    const nextLocale = mainLocale();
    if (nextLocale !== previousLocale) {
        notifyListeners(languageListeners, nextLocale);
    }
}

export function mainLocale(): AppLocale {
    return resolveAppLocale(language.preference, language.systemLanguages);
}

/**
 * Resolves an explicit `workbench.language` preference against the recorded system languages without waiting for the
 * asynchronous menu refresh to call {@link setMainLanguage}.
 */
export function mainLocaleForPreference(preference: AppLocale | null): AppLocale {
    return resolveAppLocale(preference, language.systemLanguages);
}

/**
 * Translates native UI copy into an explicit locale.
 */
export function translateMainForLocale(
    key: MainTranslationKey,
    locale: AppLocale,
    parameters?: TranslationParameters,
): string {
    return interpolate(dictionaries[locale][key], parameters);
}

/**
 * Translates native UI copy into the locale the `workbench.language` setting selects, so the menu bar and native
 * dialogs speak the same language as the window they belong to.
 */
export function translateMain(key: MainTranslationKey, parameters?: TranslationParameters): string {
    return translateMainForLocale(key, mainLocale(), parameters);
}

/**
 * Looks up a command title that may come from an id without a translation (a command added to the catalog before its
 * translation), falling back to the catalog's English title.
 */
export function translateCommandTitle(commandId: string, englishTitle: string): string {
    const key = `commands.${commandId}`;
    const dictionary: Partial<Record<string, string>> = dictionaries[mainLocale()];
    return dictionary[key] ?? englishTitle;
}

/**
 * A completed turn's length as the banner prints it, in the language Main resolves for `workbench.language` (`1h 5m` in
 * English, `1 小时 5 分` in Simplified Chinese). Zero-valued trailing units are dropped.
 */
export function formatTurnDuration(durationMs: number): string {
    const totalSeconds = Math.max(1, Math.round(durationMs / 1_000));
    const hours = Math.floor(totalSeconds / 3_600);
    const minutes = Math.floor((totalSeconds % 3_600) / 60);
    if (hours > 0) {
        return minutes > 0
            ? translateMain('desktop.duration.hoursMinutes', { hours, minutes })
            : translateMain('desktop.duration.hours', { hours });
    }
    const seconds = totalSeconds % 60;
    if (minutes > 0) {
        return seconds > 0
            ? translateMain('desktop.duration.minutesSeconds', { minutes, seconds })
            : translateMain('desktop.duration.minutes', { minutes });
    }
    return translateMain('desktop.duration.seconds', { seconds });
}
