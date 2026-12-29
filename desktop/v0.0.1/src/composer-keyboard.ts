// Enter edits the draft. Ctrl/Command+Enter submits once, without disrupting IME.
export function handleComposerKey(event: KeyboardEvent, send: () => void): void {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || event.altKey || event.shiftKey) return;
    if (!event.ctrlKey && !event.metaKey) return;

    event.preventDefault();
    if (!event.repeat) send();
}
