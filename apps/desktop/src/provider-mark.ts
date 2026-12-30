/** Bundled provider identifiers. Only known IDs can select local files. */
export function providerMark(id: string): HTMLElement {
    const mark = document.createElement('span');
    mark.className = 'provider-mark';
    mark.setAttribute('aria-hidden', 'true');

    if (id !== 'codex' && id !== 'claude') {
        mark.textContent = '>_';
        return mark;
    }

    const image = document.createElement('img');
    image.src = 'provider-icons/' + id + '.svg';
    image.alt = '';
    image.className = 'provider-icon ' + id + '-icon';
    mark.append(image);
    return mark;
}
