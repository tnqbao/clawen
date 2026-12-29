// Shared DOM primitives for native setup. Dynamic content is always text.
export function setupElement<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className = '',
    text = '',
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
}

export function setupButton(text: string, className = 'setup-secondary'): HTMLButtonElement {
    const button = setupElement('button', className, text);
    button.type = 'button';
    return button;
}
