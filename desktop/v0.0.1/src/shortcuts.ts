import { t } from './i18n.js';

export type ShortcutScope = 'chat' | 'composer' | 'workspace';

export interface KeyBinding {
    key: string;
    shift?: boolean;
    scope: ShortcutScope;
    label: string;
}

export const SHORTCUTS = {
    closeChat: { key: 'w', scope: 'chat', label: t('Close focused chat', 'Đóng hội thoại đang chọn') },
    sendMessage: { key: 'Enter', scope: 'composer', label: t('Send message', 'Gửi tin nhắn') },
} as const satisfies Record<string, KeyBinding>;

export type ShortcutID = keyof typeof SHORTCUTS;

export function shortcutMatches(event: KeyboardEvent, binding: KeyBinding): boolean {
    if (event.isComposing || event.keyCode === 229 || event.altKey || event.getModifierState('AltGraph')) return false;
    if (!(event.ctrlKey || event.metaKey) || event.shiftKey !== (binding.shift ?? false)) return false;

    return event.key.toLowerCase() === binding.key.toLowerCase();
}

export function handleShortcut(event: KeyboardEvent, id: ShortcutID, action: () => void): boolean {
    if (event.defaultPrevented || !shortcutMatches(event, SHORTCUTS[id])) return false;

    event.preventDefault();
    if (!event.repeat) action();
    return true;
}

export function shortcutLabel(id: ShortcutID): string {
    const binding: KeyBinding = SHORTCUTS[id];
    const key = binding.key.length === 1 ? binding.key.toUpperCase() : binding.key;
    return ['Ctrl/⌘', ...(binding.shift ? ['Shift'] : []), key].join('+');
}

export function workspaceShortcutBlocked(event: KeyboardEvent): boolean {
    const target = event.target;
    if (document.body.classList.contains('settings-active') || document.querySelector('dialog[open]')) return true;
    if (!(target instanceof Element)) return false;

    return !!target.closest('#terminalDock, [contenteditable=true], input, select, textarea:not([data-part=draft])');
}
