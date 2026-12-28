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
export function localizeStatic(root: Document | HTMLElement = document): void {
    const language = locale();
    if (root === document) document.documentElement.lang = language;
    if (language !== 'vi') return;

    const attributes = ['title', 'aria-label', 'placeholder', 'alt'];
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
