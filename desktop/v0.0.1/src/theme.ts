import { translate } from './i18n.js';

export const THEMES = ['light', 'dark', 'dracula'] as const;
export type Theme = typeof THEMES[number];

export const THEME_CHANGE = 'clawen:theme-change';
const THEME_KEY = 'clawen.ui.theme';

export function parseTheme(value: unknown): Theme {
    return value === 'dark' || value === 'dracula' ? value : 'light';
}

export function readTheme(): Theme {
    try {
        return parseTheme(localStorage.getItem(THEME_KEY));
    } catch {
        return 'light';
    }
}

export function themeLabel(mode: Theme): string {
    switch (mode) {
        case 'light': return translate('theme_light');
        case 'dark': return translate('theme_dark');
        case 'dracula': return 'Dracula';
    }
}

export function activeTheme(): Theme {
    return parseTheme(document.documentElement.dataset.theme);
}

export function applyTheme(mode: Theme): void {
    document.documentElement.dataset.theme = mode;
    document.body.classList.toggle('dark', mode !== 'light');
}

export function setTheme(mode: Theme): void {
    if (activeTheme() === mode) return;

    applyTheme(mode);
    try {
        localStorage.setItem(THEME_KEY, mode);
    } catch {
        // A storage-restricted preview can still switch themes this session.
    }
    window.dispatchEvent(new CustomEvent<Theme>(THEME_CHANGE, { detail: mode }));
}

export function nextTheme(mode: Theme): Theme {
    return THEMES[(THEMES.indexOf(mode) + 1) % THEMES.length];
}
