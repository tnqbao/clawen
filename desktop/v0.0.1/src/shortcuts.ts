import { t } from './i18n.js';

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
        label: t('Close focused chat', 'Đóng hội thoại đang chọn'),
        description: t('Closes the tab, not the application or stored conversation.', 'Đóng tab, không đóng ứng dụng hay xóa hội thoại đã lưu.'),
    },
    newChat: {
        key: 'n', scope: 'chat',
        label: t('New chat', 'Hội thoại mới'),
        description: t('Create a chat with the selected agent.', 'Tạo hội thoại với agent đang chọn.'),
    },
    nextChat: {
        key: 'Tab', scope: 'chat',
        label: t('Next chat tab', 'Tab hội thoại tiếp theo'),
        description: t('Move to the next tab in the focused pane.', 'Chuyển sang tab tiếp theo trong khung đang chọn.'),
    },
    previousChat: {
        key: 'Tab', shift: true, scope: 'chat',
        label: t('Previous chat tab', 'Tab hội thoại trước'),
        description: t('Move to the previous tab in the focused pane.', 'Chuyển về tab trước trong khung đang chọn.'),
    },
    sendMessage: {
        key: 'Enter', modifier: 'none', scope: 'composer',
        label: t('Send message', 'Gửi tin nhắn'),
        description: t('Shift+Enter inserts a new line.', 'Shift+Enter để xuống dòng.'),
    },
    settings: {
        key: ',', scope: 'workspace',
        label: t('Open settings', 'Mở cài đặt'),
        description: t('Show application settings.', 'Mở trang cài đặt ứng dụng.'),
    },
    terminal: {
        key: '`', scope: 'workspace',
        label: t('Toggle terminal', 'Ẩn / hiện terminal'),
        description: t('Show or hide the local terminal from the workspace.', 'Ẩn hoặc hiện terminal cục bộ từ workspace.'),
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
