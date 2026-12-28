// Plain Enter sends; modified Enter keeps the textarea editable.
export function handleComposerKey(event: KeyboardEvent, send: () => void): void {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || event.altKey) return;

    if (event.ctrlKey || event.metaKey) {
        const draft = event.target;
        if (!(draft instanceof HTMLTextAreaElement)) return;

        event.preventDefault();
        draft.setRangeText('\n', draft.selectionStart, draft.selectionEnd, 'end');
        draft.dispatchEvent(new Event('input', { bubbles: true }));
        return;
    }

    if (event.shiftKey) return;

    event.preventDefault();
    if (!event.repeat) send();
}
