import { handleShortcut } from './shortcuts.js';

// Enter edits the draft; Ctrl/Command+Enter submits once, without disrupting IME.
export function handleComposerKey(event: KeyboardEvent, send: () => void): void {
    handleShortcut(event, 'sendMessage', send);
}
