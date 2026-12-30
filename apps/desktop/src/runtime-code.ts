import { translate } from './i18n.js';

interface SyntaxHighlighter {
    getLanguage(language: string): unknown;
    highlight(text: string, options: {language: string; ignoreIllegals: boolean}): {value: string};
}

const MAX_HIGHLIGHT_LENGTH = 50_000;
const COMPACT_CODE_LINES = 12;
const COMPACT_CODE_LENGTH = 800;

function highlighter(): SyntaxHighlighter | undefined {
    return (window as Window & {hljs?: SyntaxHighlighter}).hljs;
}

// Highlight.js escapes input before emitting markup. Reconstruct only its token
// spans and text; never put renderer output or provider messages into innerHTML.
function copyTokens(source: Node, target: Node): boolean {
    for (const child of source.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
            target.appendChild(document.createTextNode(child.textContent || ''));
            continue;
        }

        if (!(child instanceof Element) || child.localName !== 'span') return false;

        const token = document.createElement('span');
        const classes = child.getAttribute('class') || '';
        if (!/^[\w -]+$/.test(classes)) return false;

        token.className = classes;
        if (!copyTokens(child, token)) return false;
        target.appendChild(token);
    }

    return true;
}

function highlightedText(text: string, language: string): DocumentFragment | undefined {
    const syntax = highlighter();
    if (!syntax || !language || text.length > MAX_HIGHLIGHT_LENGTH || !syntax.getLanguage(language)) return;

    try {
        const {value} = syntax.highlight(text, {language, ignoreIllegals: true});
        const parsed = new DOMParser().parseFromString('<body>' + value + '</body>', 'text/html');
        const tokens = document.createDocumentFragment();

        if (copyTokens(parsed.body, tokens) && tokens.textContent === text) return tokens;
    } catch {
        // Incomplete, unknown or oversized streamed code always remains readable.
    }
}

function legacyCopy(text: string): boolean {
    const input = document.createElement('textarea');
    const previous = document.activeElement;
    input.value = text;
    input.className = 'runtime-code-copy-source';
    input.setAttribute('aria-hidden', 'true');

    document.body.append(input);
    try {
        input.select();
        return document.execCommand('copy');
    } finally {
        input.remove();
        if (previous instanceof HTMLElement) previous.focus({preventScroll: true});
    }
}

export async function copyText(text: string): Promise<boolean> {
    try {
        if (navigator.clipboard) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch {
        // Native WebKit may not expose the async Clipboard API to local pages.
    }

    try {
        return legacyCopy(text);
    } catch {
        return false;
    }
}

export function codeBlock(language: string, lines: string[], compact?: { key: string; open: boolean }): HTMLElement {
    const container = document.createElement('div');
    container.className = 'runtime-code-block';
    const text = lines.join('\n');
    const header = document.createElement('div');
    header.className = 'runtime-code-heading';

    const label = document.createElement('span');
    label.className = 'runtime-code-language';
    const plainText = /^(text|plaintext|txt)$/i.test(language);
    container.classList.toggle('runtime-text-block', plainText);
    label.textContent = plainText ? translate('runtime_code_text') : language || translate('runtime_code_code');

    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'runtime-code-copy';
    const copyLabel = plainText ? translate('runtime_code_copy_text') : translate('runtime_code_copy_code');
    copy.textContent = copyLabel;
    copy.addEventListener('click', async () => {
        copy.disabled = true;
        copy.textContent = await copyText(text) ? translate('runtime_code_copied') : translate('runtime_code_copy_failed');
        window.setTimeout(() => {
            copy.disabled = false;
            copy.textContent = copyLabel;
        }, 1400);
    });

    header.append(label, copy);

    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.className = 'syntax-code';
    const tokens = plainText ? undefined : highlightedText(text, language.toLowerCase());
    if (tokens) code.append(tokens);
    else code.textContent = text;

    pre.append(code);
    container.append(header);
    if (compact && (lines.length > COMPACT_CODE_LINES || text.length > COMPACT_CODE_LENGTH)) {
        const details = document.createElement('details');
        details.className = 'runtime-code-disclosure';
        details.dataset.compactCode = compact.key;
        details.open = compact.open;
        const summary = document.createElement('summary');
        summary.textContent = translate('runtime_code_view_lines', { lines: lines.length });
        details.append(summary, pre);
        container.append(details);
    } else container.append(pre);

    return container;
}
