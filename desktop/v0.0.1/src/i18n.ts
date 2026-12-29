import { translations, type TranslationKey } from './translations.js';

export type Locale = 'en' | 'vi';

export const LANGUAGE_KEY = 'clawen.ui.language.v1';

function readLocale(): Locale {
    try {
        return localStorage.getItem(LANGUAGE_KEY) === 'vi' ? 'vi' : 'en';
    } catch {
        return 'en';
    }
}

const activeLocale = readLocale();

export function locale(): Locale {
    return activeLocale;
}

export function t(english: string, vietnamese: string): string {
    return locale() === 'vi' ? vietnamese : english;
}

export function translateFor(language: Locale, key: TranslationKey, params: Readonly<Record<string, string | number | undefined>> = {}): string {
    const template = translations[key][language];
    return template.replace(/\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g, (match, name: string) =>
        Object.hasOwn(params, name) ? String(params[name] ?? '') : match);
}

export function translate(key: TranslationKey, params?: Readonly<Record<string, string | number | undefined>>): string {
    return translateFor(locale(), key, params);
}

export function formatLocale(): string {
    return locale() === 'vi' ? 'vi-VN' : 'en-US';
}

export function saveLocale(value: Locale): boolean {
    try {
        localStorage.setItem(LANGUAGE_KEY, value);
        return true;
    } catch {
        return false;
    }
}

// Only explicitly marked, developer-authored static labels are localized.
// Never walk arbitrary messages, file paths, chat drafts or agent names.
export function localizeStatic(root: Document | HTMLElement = document, language: Locale = locale()): void {
    if (root === document) document.documentElement.lang = language;
    const attributes = ['title', 'aria-label', 'placeholder', 'alt'];
    const keyedSelectors = ['[data-i18n]', ...attributes.map(attribute => '[data-i18n-' + attribute + ']')];
    const keyedNodes = [...root.querySelectorAll<HTMLElement>(keyedSelectors.join(','))];
    if (root instanceof HTMLElement && root.matches(keyedSelectors.join(','))) keyedNodes.unshift(root);

    for (const node of keyedNodes) {
        const textKey = node.getAttribute('data-i18n');
        if (textKey && Object.hasOwn(translations, textKey)) node.textContent = translateFor(language, textKey as TranslationKey);

        for (const attribute of attributes) {
            const key = node.getAttribute('data-i18n-' + attribute);
            if (key && Object.hasOwn(translations, key)) node.setAttribute(attribute, translateFor(language, key as TranslationKey));
        }
    }

    if (language !== 'vi') return;

    const selectors = ['[data-vi]', ...attributes.map(attribute => '[data-vi-' + attribute + ']')];
    const nodes = [...root.querySelectorAll<HTMLElement>(selectors.join(','))];
    if (root instanceof HTMLElement && root.matches(selectors.join(','))) nodes.unshift(root);

    for (const node of nodes) {
        const text = node.getAttribute('data-vi');
        if (text !== null) node.textContent = text;

        for (const attribute of attributes) {
            const value = node.getAttribute('data-vi-' + attribute);
            if (value !== null) node.setAttribute(attribute, value);
        }
    }
}

if (typeof document !== 'undefined') localizeStatic();
