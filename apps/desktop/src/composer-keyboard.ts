import { handleShortcut } from './shortcuts.js';

// Plain Enter submits once; Shift+Enter edits the draft, without disrupting IME.
export function handleComposerKey(event: KeyboardEvent, send: () => void): void {
    handleShortcut(event, 'sendMessage', send);
}
