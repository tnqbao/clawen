import { translate } from './i18n.js';

export type ShortcutScope = 'chat' | 'composer' | 'workspace';

export interface KeyBinding {
    key: string;
    shift?: boolean;
    modifier?: 'primary' | 'none';
    scope: ShortcutScope;
    label: string;
    description: string;
}

export const SHORTCUTS = {
    closeChat: {
        key: 'w', scope: 'chat',
        label: translate('shortcuts_close_focused_chat'),
        description: translate('shortcuts_closes_the_tab_not_the_application_or'),
    },
    newChat: {
        key: 'n', scope: 'chat',
        label: translate('shortcuts_new_chat'),
        description: translate('shortcuts_create_a_chat_with_the_selected_agent'),
    },
    nextChat: {
        key: 'Tab', scope: 'chat',
        label: translate('shortcuts_next_chat_tab'),
        description: translate('shortcuts_move_to_the_next_tab_in_the'),
    },
    previousChat: {
        key: 'Tab', shift: true, scope: 'chat',
        label: translate('shortcuts_previous_chat_tab'),
        description: translate('shortcuts_move_to_the_previous_tab_in_the'),
    },
    sendMessage: {
        key: 'Enter', modifier: 'none', scope: 'composer',
        label: translate('shortcuts_send_message'),
        description: translate('shortcuts_shift_enter_inserts_a_new_line'),
    },
    settings: {
        key: ',', scope: 'workspace',
        label: translate('shortcuts_open_settings'),
        description: translate('shortcuts_show_application_settings'),
    },
    terminal: {
        key: '`', scope: 'workspace',
        label: translate('shortcuts_toggle_terminal'),
        description: translate('shortcuts_show_or_hide_the_local_terminal_from'),
    },
} as const satisfies Record<string, KeyBinding>;

export type ShortcutID = keyof typeof SHORTCUTS;

export function shortcutMatches(event: KeyboardEvent, binding: KeyBinding): boolean {
    if (event.isComposing || event.keyCode === 229 || event.altKey || event.getModifierState('AltGraph')) return false;
    const primaryPressed = event.ctrlKey || event.metaKey;
    if (primaryPressed !== (binding.modifier !== 'none') || event.shiftKey !== (binding.shift ?? false)) return false;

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
    return [...(binding.modifier === 'none' ? [] : ['Ctrl/⌘']), ...(binding.shift ? ['Shift'] : []), key].join('+');
}

export function workspaceShortcutBlocked(event: KeyboardEvent): boolean {
    const target = event.target;
    if (document.body.classList.contains('settings-active') || document.querySelector('dialog[open]')) return true;
    if (!(target instanceof Element)) return false;

    return !!target.closest('#terminalDock, [contenteditable=true], input, select, textarea:not([data-part=draft])');
}

export function dispatchShortcuts(
    event: KeyboardEvent,
    scope: ShortcutScope,
    actions: Partial<Record<ShortcutID, () => void>>,
): boolean {
    for (const id of Object.keys(actions) as ShortcutID[]) {
        const action = actions[id];
        if (!action || SHORTCUTS[id].scope !== scope) continue;
        if (handleShortcut(event, id, action)) return true;
    }

    return false;
}

export function shortcutsFor(scope: ShortcutScope): ShortcutID[] {
    return (Object.keys(SHORTCUTS) as ShortcutID[]).filter(id => SHORTCUTS[id].scope === scope);
}
