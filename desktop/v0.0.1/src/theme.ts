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

interface NativeThemeWindow extends Window {
    go?: { main?: { Preview?: { SetWindowTheme(mode: Theme): Promise<void> } } };
}

let requestedNativeTheme: Theme | undefined;
let nativeThemeQueue = Promise.resolve();

// Only the workspace owns the native frame. Serialize binding requests so
// a rapid sequence of toggles cannot leave the decoration on an older theme.
export function syncNativeWindowTheme(mode: Theme): void {
    const preview = (window as NativeThemeWindow).go?.main?.Preview;
    if (typeof preview?.SetWindowTheme !== 'function' || requestedNativeTheme === mode) return;

    requestedNativeTheme = mode;
    nativeThemeQueue = nativeThemeQueue.then(() => preview.SetWindowTheme(mode)).catch(() => {
        if (requestedNativeTheme === mode) requestedNativeTheme = undefined;
    });
}

export function nextTheme(mode: Theme): Theme {
    return THEMES[(THEMES.indexOf(mode) + 1) % THEMES.length];
}
